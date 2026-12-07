/**
 * The "distance" effect shape (see src/effects/types.ts): a band at a signed
 * distance from a layer's edge, for outlines. Made in four steps on the GPU, at
 * canvas resolution, from the placed layer (its alpha in canvas space):
 *
 *   1. SEED: pixels the alpha 0.5 contour passes by (a 4-neighbour is on the
 *      other side) store the nearest point of the edge, to sub-pixel precision:
 *      the pixel centre moved along the alpha gradient by `edgeDistance`, which
 *      reads the antialiased alpha as the area a straight edge covers
 *      (Gustavson & Strand's anti-aliased Euclidean distance transform). Others
 *      store "none".
 *   2. JUMP FLOOD: each pass, every pixel looks at the seeds stored `step` px
 *      away in 8 directions (and its own) and keeps the nearest. Steps halve from
 *      DISTANCE_REACH down to 1, then 2 and 1 again to fix JFA's rare misses.
 *      Seeds are point positions (rg32float), so the distance is to the
 *      sub-pixel edge, not to a pixel centre.
 *   3. RESOLVE: the signed distance to the nearest seed (negative where alpha ≥
 *      0.5), in an r32float field. It doesn't depend on the outline's width, so
 *      it's cached per layer shape.
 *   4. BAND: coverage of the band inner ≤ d ≤ outer, box-filtered over 1 px
 *      (`bandCoverage`), into the shape texture's alpha: the only step a width
 *      change redoes.
 *
 * Distances are exact up to about 2 × DISTANCE_REACH px; past that a pixel may
 * see no seed and read as far away, which no band reaches (the outline's width is
 * at most 100 px).
 *
 * The TypeScript functions mirror the WGSL so the math is unit-tested.
 */

/** The first jump-flood step (px). Bands up to this far from the edge are exact. */
export const DISTANCE_REACH = 128;

/** Far away: no seed within reach. */
export const FAR = 1e4;

/** The jump-flood steps for a canvas whose longer side is `size` px. */
export function jumpSteps(size: number): number[] {
  let step = 1;
  while (step * 2 < Math.min(size, DISTANCE_REACH * 2)) step *= 2;
  const steps: number[] = [];
  for (let s = step; s >= 1; s /= 2) steps.push(s);
  return steps.length > 1 ? [...steps, 2, 1] : [...steps, 1];
}

/**
 * Distance (px) from a pixel's centre to a straight edge through the pixel,
 * given its coverage `a` (0..1) and the alpha gradient `g`; positive when the
 * centre is outside (a < 0.5). An axis-aligned edge gives 0.5 − a; a diagonal one
 * accounts for the triangle it cuts off.
 */
export function edgeDistance(gx: number, gy: number, alpha: number): number {
  const a = Math.min(1, Math.max(0, alpha));
  if (gx === 0 || gy === 0) return 0.5 - a;
  const len = Math.hypot(gx, gy);
  let x = Math.abs(gx) / len;
  let y = Math.abs(gy) / len;
  if (x < y) [x, y] = [y, x];
  const a1 = (0.5 * y) / x;
  if (a < a1) return 0.5 * (x + y) - Math.sqrt(2 * x * y * a);
  if (a < 1 - a1) return (0.5 - a) * x;
  return -0.5 * (x + y) + Math.sqrt(2 * x * y * (1 - a));
}

/** How much of a 1 px wide pixel at signed distance `d` lies in [inner, outer] (0..1). */
export function bandCoverage(d: number, inner: number, outer: number): number {
  return Math.min(1, Math.max(0, Math.min(d + 0.5, outer) - Math.max(d - 0.5, inner)));
}

/** Seeds: the placed layer (alpha) → nearest edge point or "none" (rg32float). */
export const SEED_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rg32float, write>;
fn alpha(p: vec2i) -> f32 {
  let m = vec2i(textureDimensions(src)) - 1;
  return clamp(textureLoad(src, clamp(p, vec2i(0), m), 0).a, 0.0, 1.0);
}
fn edge_distance(g0: vec2f, a: f32) -> f32 {
  if (g0.x == 0.0 || g0.y == 0.0) { return 0.5 - a; }
  var g = normalize(abs(g0));
  if (g.x < g.y) { g = g.yx; }
  let a1 = 0.5 * g.y / g.x;
  if (a < a1) { return 0.5 * (g.x + g.y) - sqrt(2.0 * g.x * g.y * a); }
  if (a < 1.0 - a1) { return (0.5 - a) * g.x; }
  return -0.5 * (g.x + g.y) + sqrt(2.0 * g.x * g.y * (1.0 - a));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(dst)))) { return; }
  let a = alpha(px);
  let inside = a >= 0.5;
  let edge =
    (alpha(px + vec2i(1, 0)) >= 0.5) != inside ||
    (alpha(px - vec2i(1, 0)) >= 0.5) != inside ||
    (alpha(px + vec2i(0, 1)) >= 0.5) != inside ||
    (alpha(px - vec2i(0, 1)) >= 0.5) != inside;
  if (!edge) { textureStore(dst, px, vec4f(-1e9, -1e9, 0.0, 0.0)); return; }
  // Sobel gradient, pointing into the shape (towards higher alpha).
  let nw = alpha(px + vec2i(-1, -1));
  let n = alpha(px + vec2i(0, -1));
  let ne = alpha(px + vec2i(1, -1));
  let w = alpha(px + vec2i(-1, 0));
  let e = alpha(px + vec2i(1, 0));
  let sw = alpha(px + vec2i(-1, 1));
  let s = alpha(px + vec2i(0, 1));
  let se = alpha(px + vec2i(1, 1));
  let g = vec2f((ne + 2.0 * e + se) - (nw + 2.0 * w + sw), (sw + 2.0 * s + se) - (nw + 2.0 * n + ne));
  let len = length(g);
  let dir = select(vec2f(0.0), g / len, len > 1e-6);
  let df = clamp(edge_distance(g, a), -1.0, 1.0);
  textureStore(dst, px, vec4f(vec2f(px) + 0.5 + dir * df, 0.0, 0.0));
}
`;

/** One jump-flood pass: keep the nearest of the seeds `step` px away. */
export const JUMP_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rg32float, write>;
@group(0) @binding(2) var<uniform> jump: vec4i;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  let size = vec2i(textureDimensions(dst));
  if (any(px >= size)) { return; }
  let p = vec2f(px) + 0.5;
  var best = textureLoad(src, px, 0).xy;
  var bd = dot(best - p, best - p);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) { continue; }
      let q = px + vec2i(dx, dy) * jump.x;
      if (any(q < vec2i(0)) || any(q >= size)) { continue; }
      let s = textureLoad(src, q, 0).xy;
      let d = dot(s - p, s - p);
      if (d < bd) { bd = d; best = s; }
    }
  }
  textureStore(dst, px, vec4f(best, 0.0, 0.0));
}
`;

/** Seeds + the placed layer → signed distance (r32float, negative inside). */
export const RESOLVE_SHADER = /* wgsl */ `
@group(0) @binding(0) var seeds: texture_2d<f32>;
@group(0) @binding(1) var shape: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(dst)))) { return; }
  let s = textureLoad(seeds, px, 0).xy;
  let d = select(min(length(s - (vec2f(px) + 0.5)), ${FAR.toFixed(1)}), ${FAR.toFixed(1)}, s.x < -1e8);
  let inside = textureLoad(shape, px, 0).a >= 0.5;
  textureStore(dst, px, vec4f(select(d, -d, inside), 0.0, 0.0, 0.0));
}
`;

/** Signed distance → coverage of the band [inner, outer], 1 px box filter, in every channel. */
export const BAND_SHADER = /* wgsl */ `
@group(0) @binding(0) var field: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> band: vec4f;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2i(id.xy);
  if (any(px >= vec2i(textureDimensions(dst)))) { return; }
  let d = textureLoad(field, px, 0).r;
  let c = clamp(min(d + 0.5, band.y) - max(d - 0.5, band.x), 0.0, 1.0);
  textureStore(dst, px, vec4f(c));
}
`;

/**
 * Encodes the steps above. Holds its pipelines and the jump flood's two
 * rg32float ping-pong textures (kept while evaluations use them).
 */
export class DistanceFields {
  private readonly seed: GPUComputePipeline;
  private readonly jump: GPUComputePipeline;
  private readonly resolve: GPUComputePipeline;
  private readonly band: GPUComputePipeline;
  private readonly stepBuffers = new Map<number, GPUBuffer>();
  private pair: [GPUTexture, GPUTexture] | null = null;
  private used = false;

  constructor(
    private readonly device: GPUDevice,
    compute: (label: string, code: string) => GPUComputePipeline,
  ) {
    this.seed = compute("distance seed", SEED_SHADER);
    this.jump = compute("distance jump", JUMP_SHADER);
    this.resolve = compute("distance resolve", RESOLVE_SHADER);
    this.band = compute("distance band", BAND_SHADER);
  }

  /**
   * The signed distance field of `shape` (a canvas-size texture whose alpha is the
   * layer's shape) as a new r32float texture the caller owns, and the passes used.
   */
  encodeField(
    encoder: GPUCommandEncoder,
    shape: GPUTextureView,
    width: number,
    height: number,
  ): { field: GPUTexture; passes: number } {
    const [a, b] = this.jumpPair(width, height);
    let passes = 0;
    const run = (pipeline: GPUComputePipeline, resources: GPUBindingResource[]) => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: resources.map((resource, binding) => ({ binding, resource })),
        }),
      );
      pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
      pass.end();
      passes++;
    };
    run(this.seed, [shape, a.createView()]);
    let src = a;
    let dst = b;
    for (const step of jumpSteps(Math.max(width, height))) {
      run(this.jump, [src.createView(), dst.createView(), { buffer: this.stepBuffer(step) }]);
      [src, dst] = [dst, src];
    }
    const field = this.device.createTexture({
      label: "distance field",
      size: [width, height],
      format: "r32float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    run(this.resolve, [src.createView(), shape, field.createView()]);
    return { field, passes };
  }

  /**
   * The band [inner, outer] of `field` as coverage into `target` (rgba16float,
   * the field's size). Returns its uniform buffer, to destroy once submitted.
   */
  encodeBand(encoder: GPUCommandEncoder, field: GPUTexture, inner: number, outer: number, target: GPUTextureView): GPUBuffer {
    const buffer = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, new Float32Array([inner, outer, 0, 0]));
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.band);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.band.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: field.createView() },
          { binding: 1, resource: target },
          { binding: 2, resource: { buffer } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(field.width / 8), Math.ceil(field.height / 8));
    pass.end();
    return buffer;
  }

  /** End of an evaluation: free the ping-pong textures if it didn't use them. */
  release() {
    if (!this.used) {
      this.pair?.forEach((t) => t.destroy());
      this.pair = null;
    }
    this.used = false;
  }

  private jumpPair(width: number, height: number): [GPUTexture, GPUTexture] {
    this.used = true;
    if (this.pair && (this.pair[0].width !== width || this.pair[0].height !== height)) {
      // A canvas resize. The old pair may be in this evaluation's commands, which
      // aren't submitted yet, so leave it to the garbage collector.
      this.pair = null;
    }
    const make = (label: string) =>
      this.device.createTexture({
        label: `jump flood ${label}`,
        size: [width, height],
        format: "rg32float",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
      });
    return (this.pair ??= [make("A"), make("B")]);
  }

  private stepBuffer(step: number): GPUBuffer {
    let buffer = this.stepBuffers.get(step);
    if (!buffer) {
      buffer = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buffer, 0, new Int32Array([step, 0, 0, 0]));
      this.stepBuffers.set(step, buffer);
    }
    return buffer;
  }
}
