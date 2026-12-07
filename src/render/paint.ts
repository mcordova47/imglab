import { compose, IDENTITY, type Affine } from "../doc/geometry";
import type { Transform } from "../doc/layers";
import { invert, invertible, stretch } from "../doc/transform";
import { paintOpBounds, strokeStamps, type FillRegion, type PaintOp, type StrokeOp } from "../doc/paint";
import { encodeRegion } from "../doc/region";
import { blendModeIndex } from "./blendModes";
import { COLOR_FNS, COMPOSITE_FN, FULLSCREEN_VS } from "./shaders";

/**
 * Turns a list of paint ops (src/doc/paint.ts) into a canvas-size texture: a
 * paint layer's pixels, or a mask's grey levels (the composite shader reads them;
 * see COMPOSITE_SHADER). Linear RGBA with straight alpha, like every working
 * texture.
 *
 * Each op is drawn as coverage into a scratch texture (stamps for a stroke, a
 * region for a fill), then applied to the target at the op's colour and opacity:
 * source-over in sRGB-encoded space (as layers composite), or destination-out to
 * erase. Because the coverage is built first and applied once, stamps overlapping
 * within one stroke never build up past the stroke's opacity. A raster op
 * composites its source, placed, over the target.
 *
 * A list may be in another space than the canvas (a linked mask is in its layer's
 * own space; see src/doc/paint.ts): `render` takes the `frame` that maps it to
 * canvas pixels, and each op is drawn through it (and through its own `space`),
 * at canvas resolution, so a mask scaled up stays crisp. Stamps and regions map
 * their coordinates in the shaders; a raster op's placement is composed with it.
 *
 * Caching, for interactive painting: each target keeps `base` (every op but the
 * last) and `result` (base plus the last). While a stroke is dragged, the last op
 * changes on every pointer move, so an update is a copy of base plus that one
 * stroke. Appending an op first draws the previous last op into base. Undoing
 * the last op leaves base exactly right (a copy). Any other change (an earlier
 * op edited or removed) redraws everything from an empty base.
 */

interface Target {
  texture: GPUTexture;
  view: GPUTextureView;
}

interface Cache {
  /** What `result` shows. */
  ops: readonly PaintOp[];
  /** The ops drawn into `base` (a prefix of `ops`, or all of them after an undo). */
  baseOps: readonly PaintOp[];
  epoch: number;
  /** The list's space → canvas the textures were drawn with. */
  frame: Affine;
  base: Target | null;
  result: Target;
}

/** What the rasterizer needs from the renderer. */
export interface PaintHost {
  canvas(): { width: number; height: number };
  /** The renderer's two canvas-size scratch textures. */
  scratch(): [GPUTexture, GPUTexture];
  viewOf(t: GPUTexture): GPUTextureView;
  /** A canvas-size working texture (TEXTURE_BINDING, STORAGE, RENDER_ATTACHMENT, COPY_SRC/DST). */
  createTarget(label: string): Target;
  /**
   * Composite `sourceId` placed by `t` (then mapped by `frame`, unless null) at
   * `opacity` over `below` into `dst` (canvas size). False if the source isn't loaded.
   */
  composite(
    encoder: GPUCommandEncoder,
    sourceId: string,
    t: Transform,
    frame: Affine | null,
    opacity: number,
    below: GPUTextureView,
    dst: GPUTextureView,
  ): boolean;
  /** A uniform/vertex buffer to destroy once this evaluation's GPU work is done. */
  pending(buffer: GPUBuffer): void;
}

/**
 * Round stamps, in the op's own coordinates: `fwd` maps them to canvas pixels
 * (`fwd_t` its translation) and `inv` back, so a stamp on a turned or squashed
 * layer's mask turns and squashes with it. `pad` is a canvas pixel in op units.
 */
const STAMP_SHADER = /* wgsl */ `
struct S { canvas: vec2f, radius: f32, inner: f32, fwd: vec4f, fwd_t: vec2f, pad: f32, inv: vec4f, inv_t: vec2f };
@group(0) @binding(0) var<uniform> s: S;
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) centre: vec2f };
@vertex
fn vs(@builtin(vertex_index) i: u32, @location(0) centre: vec2f) -> V {
  let corners = array(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let l = centre + corners[i] * (s.radius + s.pad);
  let p = s.fwd.xy * l.x + s.fwd.zw * l.y + s.fwd_t;
  var out: V;
  out.pos = vec4f(p.x / s.canvas.x * 2.0 - 1.0, 1.0 - p.y / s.canvas.y * 2.0, 0.0, 1.0);
  out.centre = centre;
  return out;
}
@fragment
fn fs(v: V) -> @location(0) vec4f {
  let q = s.inv.xy * v.pos.x + s.inv.zw * v.pos.y + s.inv_t;
  let d = length(q - v.centre) / s.radius;
  let c = 1.0 - smoothstep(s.inner, 1.0, d);
  return vec4f(c);
}
`;

/**
 * Coverage of a fill region (see FillRegion), as laid out by `encodeRegion`
 * (src/doc/region.ts): steps that add, subtract or invert shapes in order, each
 * shape antialiased over about a pixel. Polygons use the nonzero rule and the
 * distance to their nearest edge. `regionCoverage` there is the same maths on the CPU.
 *
 * The region is in the op's own coordinates: `m.inv` maps canvas pixels to them
 * (a linked mask's layer may be moved, turned or scaled), and `m.k` is how many
 * canvas pixels one of their units spans, so edges stay about a canvas pixel soft.
 */
const REGION_SHADER = /* wgsl */ `
@group(0) @binding(0) var<storage, read> d: array<f32>;
struct M { inv: vec4f, inv_t: vec2f, k: f32 };
@group(0) @binding(1) var<uniform> m: M;
${FULLSCREEN_VS}
fn pt(i: u32) -> vec2f { return vec2f(d[i], d[i + 1u]); }
fn polygon(p: vec2f, first: u32, n: u32) -> f32 {
  var d2 = 1e30;
  var near_left = false;
  var winding = 0;
  for (var i = 0u; i < n; i++) {
    let a = pt(first + 2u * i);
    let e = pt(first + 2u * ((i + 1u) % n)) - a;
    let w = p - a;
    let t = clamp(dot(w, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
    let v = w - e * t;
    let cross = e.x * w.y - e.y * w.x;
    if (dot(v, v) < d2) {
      d2 = dot(v, v);
      near_left = cross > 0.0;
    }
    if (a.y <= p.y) {
      if (a.y + e.y > p.y && cross > 0.0) { winding++; }
    } else if (a.y + e.y <= p.y && cross < 0.0) { winding--; }
  }
  // An edge with the inside on both sides (a lasso crossing itself) is no edge.
  let across = winding + select(1, -1, near_left);
  if (winding != 0 && across != 0) { return 1.0; }
  let dist = sqrt(d2);
  return clamp(0.5 + select(-dist, dist, winding != 0) * m.k, 0.0, 1.0);
}
fn shape(p: vec2f, o: u32) -> f32 {
  let kind = d[o + 1u];
  let xy = vec2f(d[o + 2u], d[o + 3u]);
  let wh = vec2f(d[o + 4u], d[o + 5u]);
  if (kind > 2.5) { return polygon(p, u32(d[o + 6u]), u32(d[o + 7u])); }
  if (kind > 1.5) {
    let half = max(wh * 0.5, vec2f(1e-3));
    let q = (p - xy - half) / half;
    return clamp(0.5 - (length(q) - 1.0) * min(half.x, half.y) * m.k, 0.0, 1.0);
  }
  if (kind > 0.5) {
    let a = clamp(min(p - xy, xy + wh - p) * m.k + 0.5, vec2f(0.0), vec2f(1.0));
    return a.x * a.y;
  }
  return 1.0;
}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = m.inv.xy * pos.x + m.inv.zw * pos.y + m.inv_t;
  var c = 0.0;
  let steps = u32(d[0]);
  for (var i = 0u; i < steps; i++) {
    let o = 4u + i * 8u;
    let op = d[o];
    if (op > 1.5) {
      c = 1.0 - c;
    } else {
      let s = shape(p, o);
      c = select(c + s - c * s, c * (1.0 - s), op > 0.5);
    }
  }
  return vec4f(c);
}
`;

/**
 * Applies coverage (scratch .a) to the target within a rectangle: paint is
 * source-over of colour at coverage × opacity (sRGB-encoded, straight alpha, like
 * Normal layer compositing); erase scales alpha by 1 − coverage × opacity.
 * Uniform: color (linear rgb, opacity), origin.xy, extent.xy, erase.
 */
const APPLY_SHADER = /* wgsl */ `
struct A { color: vec4f, origin: vec2f, extent: vec2f, erase: f32, normal: f32 };
@group(0) @binding(0) var target_tex: texture_2d<f32>;
@group(0) @binding(1) var coverage: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> a: A;
${COLOR_FNS}
${COMPOSITE_FN}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(vec2f(id.xy) >= a.extent)) { return; }
  let px = vec2i(id.xy) + vec2i(a.origin);
  let b = textureLoad(target_tex, px, 0);
  let k = clamp(textureLoad(coverage, px, 0).a, 0.0, 1.0) * a.color.a;
  if (a.erase > 0.5) {
    textureStore(dst, px, vec4f(b.rgb, b.a * (1.0 - k)));
  } else {
    textureStore(dst, px, composite(b, vec4f(a.color.rgb, k), i32(a.normal)));
  }
}
`;

/** "#rrggbb" (sRGB) → linear RGB. */
function hexToLinear(hex: string): [number, number, number] {
  const n = /^#?[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.replace("#", ""), 16) : 0;
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)];
}

export class PaintRasterizer {
  private caches = new Map<string, Cache>();
  private readonly stampPipeline: GPURenderPipeline;
  private readonly regionPipeline: GPURenderPipeline;
  /** Writes zero coverage: clears just an op's box of the scratch texture. */
  private readonly zeroPipeline: GPURenderPipeline;
  private readonly applyPipeline: GPUComputePipeline;
  /** Passes (clears, stamps, regions, applies, copies) spent by the latest evaluation. */
  passes = 0;
  /** Targets redrawn from an empty base by the latest evaluation. */
  rebuilds = 0;
  private missingSource = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly host: PaintHost,
    module: (label: string, code: string) => GPUShaderModule,
  ) {
    const coverageBlend: GPUBlendState = {
      color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    };
    const stamp = module("paint stamp", STAMP_SHADER);
    this.stampPipeline = device.createRenderPipeline({
      label: "paint stamp",
      layout: "auto",
      vertex: {
        module: stamp,
        entryPoint: "vs",
        buffers: [{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }],
      },
      fragment: { module: stamp, entryPoint: "fs", targets: [{ format: "rgba16float", blend: coverageBlend }] },
    });
    const region = module("paint region", REGION_SHADER);
    this.regionPipeline = device.createRenderPipeline({
      label: "paint region",
      layout: "auto",
      vertex: { module: region, entryPoint: "vs" },
      fragment: { module: region, entryPoint: "fs", targets: [{ format: "rgba16float" }] },
    });
    const zero = module("paint zero", `${FULLSCREEN_VS}
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.0); }`);
    this.zeroPipeline = device.createRenderPipeline({
      label: "paint zero",
      layout: "auto",
      vertex: { module: zero, entryPoint: "vs" },
      fragment: { module: zero, entryPoint: "fs", targets: [{ format: "rgba16float" }] },
    });
    this.applyPipeline = device.createComputePipeline({
      label: "paint apply",
      layout: "auto",
      compute: { module: module("paint apply", APPLY_SHADER), entryPoint: "main" },
    });
  }

  /** Start of an evaluation. */
  resetCounters() {
    this.passes = 0;
    this.rebuilds = 0;
  }

  /** Canvas-size textures held, for tests (each is a full canvas of rgba16float). */
  get textureCount(): number {
    let n = 0;
    for (const c of this.caches.values()) n += 1 + (c.base ? 1 : 0);
    return n;
  }

  /**
   * `ops` drawn into the target cached under `key`, redrawing as little as
   * possible (see the class comment). Null for an empty list: nothing to draw,
   * and no texture held. `epoch` changes when source pixels change (raster ops).
   */
  render(
    encoder: GPUCommandEncoder,
    key: string,
    ops: readonly PaintOp[],
    epoch: number,
    frame: Affine = IDENTITY,
  ): GPUTextureView | null {
    if (!ops.length) {
      this.drop(key);
      return null;
    }
    let c = this.caches.get(key);
    const sameFrame = !!c && c.frame.every((v, i) => v === frame[i]);
    if (c && c.ops === ops && c.epoch === epoch && sameFrame) return c.result.view;
    if (!c) {
      c = { ops: [], baseOps: [], epoch, frame, base: null, result: this.host.createTarget(`paint ${key}`) };
      this.caches.set(key, c);
    }
    const n = ops.length;
    let k = c.baseOps.length;
    // A new frame (the layer moved) redraws everything through it.
    const prefixOk = c.epoch === epoch && sameFrame && k <= n && c.baseOps.every((op, i) => op === ops[i]);
    if (!prefixOk) {
      k = 0;
      c.baseOps = [];
      this.rebuilds++;
    }
    c.epoch = epoch;
    c.frame = frame;
    if (k === n) {
      // An undo of the last op: base is exactly the list.
      this.copy(encoder, c.base!, c.result);
    } else {
      // Bring base up to every op but the last, then draw the last over a copy of it.
      if (k < n - 1) {
        c.base ??= this.host.createTarget(`paint base ${key}`);
        if (k === 0) this.clear(encoder, c.base);
        for (let i = k; i < n - 1; i++) this.drawOp(encoder, ops[i], c.base, frame);
        c.baseOps = ops.slice(0, n - 1);
      }
      if (n === 1) {
        this.clear(encoder, c.result);
        if (c.base) {
          c.base.texture.destroy();
          c.base = null;
          c.baseOps = [];
        }
      } else {
        this.copy(encoder, c.base!, c.result);
      }
      this.drawOp(encoder, ops[n - 1], c.result, frame);
    }
    c.ops = ops;
    // A raster op's pixels weren't loaded yet: redraw from scratch next time.
    if (this.missingSource) c.epoch = -1;
    this.missingSource = false;
    return c.result.view;
  }

  /** Forget a target (its layer or mask is gone, or has no ops). */
  drop(key: string) {
    const c = this.caches.get(key);
    if (!c) return;
    c.base?.texture.destroy();
    c.result.texture.destroy();
    this.caches.delete(key);
  }

  /** Forget every target of a layer not in `keep` (layer ids; keys are "<kind>:<layer id>"). */
  dropExcept(keep: ReadonlySet<string>) {
    for (const key of [...this.caches.keys()]) if (!keep.has(key.slice(key.indexOf(":") + 1))) this.drop(key);
  }

  private clear(encoder: GPUCommandEncoder, t: Target) {
    encoder
      .beginRenderPass({ colorAttachments: [{ view: t.view, loadOp: "clear", clearValue: [0, 0, 0, 0], storeOp: "store" }] })
      .end();
    this.passes++;
  }

  private copy(encoder: GPUCommandEncoder, from: Target, to: Target) {
    const { width, height } = this.host.canvas();
    encoder.copyTextureToTexture({ texture: from.texture }, { texture: to.texture }, [width, height]);
    this.passes++;
  }

  /** Draw one op onto `t`, its list's space mapped to the canvas by `frame`. A new op type adds a case here. */
  private drawOp(encoder: GPUCommandEncoder, op: PaintOp, t: Target, frame: Affine) {
    const canvas = this.host.canvas();
    // The op's own coordinates → canvas pixels. Collapsed (a layer scaled to nothing): nothing to draw.
    const m = op.space ? compose(op.space, frame) : frame;
    if (!invertible(m)) return;
    switch (op.type) {
      case "stroke":
      case "fill": {
        const box = paintOpBounds(op, canvas, frame);
        if (!box || op.opacity <= 0) return;
        const [coverage] = this.host.scratch();
        if (op.type === "stroke") this.encodeStamps(encoder, op, coverage, box, m);
        else this.encodeRegion(encoder, op.region, coverage, box, m);
        this.encodeApply(encoder, op.color, op.opacity, op.mode === "erase", t, box);
        return;
      }
      case "raster": {
        const [, out] = this.host.scratch();
        const placed = m.every((v, i) => v === IDENTITY[i]) ? null : m;
        if (!this.host.composite(encoder, op.source.id, op.transform, placed, op.opacity, t.view, this.host.viewOf(out))) {
          this.missingSource = true;
          return;
        }
        encoder.copyTextureToTexture({ texture: out }, { texture: t.texture }, [canvas.width, canvas.height]);
        this.passes += 2;
        return;
      }
    }
  }

  /**
   * The stroke's stamps as coverage, into `target` within `box` (cleared first; the
   * apply reads only there, so clearing the whole canvas per op isn't needed: that
   * matters when a moved layer's mask redraws every stroke), mapped to the canvas by `m`.
   */
  private encodeStamps(
    encoder: GPUCommandEncoder,
    op: StrokeOp,
    target: GPUTexture,
    box: { x: number; y: number; width: number; height: number },
    m: Affine,
  ) {
    const canvas = this.host.canvas();
    const stamps = strokeStamps(op);
    // One canvas pixel in the op's units (along its least stretched direction).
    const px = 1 / stretch(m).min;
    const radius = Math.max(0.5 * px, op.size / 2);
    // At least a pixel of falloff, so even a hard brush has an antialiased edge.
    const inner = Math.max(0, Math.min(op.hardness, 1 - px / radius));
    const inv = invert(m);
    const uniform = this.buffer(
      GPUBufferUsage.UNIFORM,
      new Float32Array([canvas.width, canvas.height, radius, inner, ...m, px, 0, ...inv, 0, 0]),
    );
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.host.viewOf(target), loadOp: "load", storeOp: "store" }],
    });
    pass.setScissorRect(box.x, box.y, box.width, box.height);
    pass.setPipeline(this.zeroPipeline);
    pass.draw(3);
    if (stamps.length) {
      const vertices = this.buffer(GPUBufferUsage.VERTEX, stamps);
      pass.setPipeline(this.stampPipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: this.stampPipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: uniform } }],
        }),
      );
      pass.setVertexBuffer(0, vertices);
      pass.draw(6, stamps.length / 2);
    }
    pass.end();
    this.passes++;
  }

  /**
   * The region's coverage into `target`, computed (every pixel written) only within
   * `box` (what the apply reads), its coordinates mapped to the canvas by `m`.
   */
  private encodeRegion(
    encoder: GPUCommandEncoder,
    region: FillRegion,
    target: GPUTexture,
    box: { x: number; y: number; width: number; height: number },
    m: Affine,
  ) {
    const data = this.buffer(GPUBufferUsage.STORAGE, encodeRegion(region));
    const mapping = this.buffer(GPUBufferUsage.UNIFORM, new Float32Array([...invert(m), stretch(m).min, 0]));
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.host.viewOf(target), loadOp: "load", storeOp: "store" }],
    });
    pass.setPipeline(this.regionPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.regionPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: data } },
          { binding: 1, resource: { buffer: mapping } },
        ],
      }),
    );
    pass.setScissorRect(box.x, box.y, box.width, box.height);
    pass.draw(3);
    pass.end();
    this.passes++;
  }

  /** Coverage (scratch A) onto `t` within `box`, through scratch B, then copied back. */
  private encodeApply(
    encoder: GPUCommandEncoder,
    color: string,
    opacity: number,
    erase: boolean,
    t: Target,
    box: { x: number; y: number; width: number; height: number },
  ) {
    const [coverage, out] = this.host.scratch();
    const uniform = this.buffer(
      GPUBufferUsage.UNIFORM,
      new Float32Array([...hexToLinear(color), Math.min(1, opacity), box.x, box.y, box.width, box.height, erase ? 1 : 0, blendModeIndex("normal"), 0, 0]),
    );
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.applyPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.applyPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: t.view },
          { binding: 1, resource: this.host.viewOf(coverage) },
          { binding: 2, resource: this.host.viewOf(out) },
          { binding: 3, resource: { buffer: uniform } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(box.width / 8), Math.ceil(box.height / 8));
    pass.end();
    const origin = { x: box.x, y: box.y };
    encoder.copyTextureToTexture({ texture: out, origin }, { texture: t.texture, origin }, [box.width, box.height]);
    this.passes += 2;
  }

  private buffer(usage: number, data: Float32Array<ArrayBuffer>): GPUBuffer {
    const buffer = this.device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, data);
    this.host.pending(buffer);
    return buffer;
  }
}
