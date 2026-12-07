import { compose, IDENTITY, identityOutput, type Affine, type OutputTransform } from "../doc/geometry";
import { invert, layerToCanvas, maskFrame, stretch } from "../doc/transform";
import {
  findLayer,
  pixelSourceId,
  type Effect,
  type GroupLayer,
  type ImageLayer,
  type Layer,
  type LayerMask,
  type OpInstance,
  type PaintLayer,
  type PlacedLayer,
  type Transform,
} from "../doc/layers";
import { findEffect } from "../effects/registry";
import { placementOf, type AlphaFill, type EffectDef, type GradientFill, type Placement, type ShapeSpec } from "../effects/types";
import { getOp, opRegistry } from "../ops/registry";
import { bakeLut, IDENTITY_CURVES, LUT_SIZE, type CurvesValue } from "../ops/spline";
import { isCurveParam, MAX_PARAMS, opPasses, packParams, paramEquals } from "../ops/types";
import { blendModeIndex } from "./blendModes";
import { DistanceFields } from "./distanceField";
import { Histograms } from "./histogram";
import type { FillRegion } from "../doc/paint";
import { PaintRasterizer } from "./paint";
import {
  COMPOSITE_SHADER,
  DISPLAY_SHADER,
  EFFECT_SHADER,
  IMPORT_SHADER,
  MIP_SHADER,
  OUTPUT_SHADER,
  opShader,
} from "./shaders";

/**
 * What part of the output (the cropped, rotated canvas) is on screen.
 * `zoom` is CSS pixels per output pixel.
 */
export interface View {
  zoom: number;
  /** Output coordinate shown at the centre of the canvas. */
  cx: number;
  cy: number;
}

export interface RGBAImage {
  data: Uint8Array;
  width: number;
  height: number;
}

/** What the renderer draws: the canvas size and the layer tree. */
export interface Scene {
  canvas: { width: number; height: number } | null;
  root: GroupLayer;
}

const WORK_FORMAT: GPUTextureFormat = "rgba16float";
const BACKGROUND = [0.11, 0.11, 0.12, 1];
/** Above this many device pixels per image pixel, show crisp pixels instead of smoothing. */
const NEAREST_ABOVE_SCALE = 3;

/** At most this many taps per axis per exported pixel; beyond it, read a smaller mip. */
const MAX_TAPS = 8;

/**
 * How to box-filter when shrinking by `factor` (source pixels per output pixel):
 * enough taps per axis to touch every source pixel in the footprint, from mip 0
 * unless that would need more than MAX_TAPS.
 */
export function downsampleTaps(factor: number, maxLevel: number): { taps: number; level: number } {
  if (factor <= 1 + 1e-6) return { taps: 1, level: 0 };
  let level = 0;
  while (factor / 2 ** level > MAX_TAPS && level < maxLevel) level++;
  return { taps: Math.min(MAX_TAPS, Math.ceil(factor / 2 ** level - 1e-6)), level };
}

/** A curve param baked into a lookup texture (see `curve()` in shaders.ts). */
interface Lut {
  texture: GPUTexture;
  view: GPUTextureView;
  value: CurvesValue;
}

/** A float texture with views of each mip level. */
interface WorkTexture {
  texture: GPUTexture;
  level0: GPUTextureView;
  levels: GPUTextureView[];
  all: GPUTextureView;
}

/** Uploaded pixels: 8-bit, read through an sRGB view (so sampling yields linear light), with mips. */
interface Source {
  texture: GPUTexture;
  /** rgba8unorm view of level 0, for the import pass into the float pipeline. */
  raw: GPUTextureView;
  /** rgba8unorm-srgb view of all levels, for sampling. */
  srgb: GPUTextureView;
  width: number;
  height: number;
}

/** Something a parent can composite: a texture view plus its size. */
interface Rendered {
  view: GPUTextureView;
  width: number;
  height: number;
  /** All mip levels present (for display/export of the root). */
  levels: number;
}

/** A layer mask ready for compositing (see COMPOSITE_SHADER): its drawn ops, if any. */
interface MaskInput {
  /** The ops drawn over the starting state; null when it has no ops yet. */
  view: GPUTextureView | null;
  /** The starting state: 1 reveals, 0 hides. */
  base: number;
  inverted: boolean;
}

/** A paint layer's adjustments, run over its painted pixels (only when it has some). */
interface PaintAdjustCache {
  paint: readonly unknown[];
  ops: readonly OpInstance[];
  epoch: number;
  showOriginal: boolean;
  result: WorkTexture;
}

interface LayerCache {
  ops: readonly OpInstance[];
  sourceId: string;
  epoch: number;
  showOriginal: boolean;
  result: WorkTexture | null;
  rendered: Rendered;
}

/** An enabled effect, resolved: its definition and its pipeline inputs. */
interface ActiveEffect {
  effect: Effect;
  def: EffectDef;
  fill: AlphaFill;
  placement: Placement;
  /** Which shape it reads (effects with equal shapes share one). */
  shapeKey: string;
}

/** What a layer's effects add when its parent composites it. */
interface EffectsResult {
  /** Drawn into the parent before the layer, bottom first. */
  behind: { active: ActiveEffect; shape: GPUTextureView }[];
  /** The layer's pixels with its inside effects, in canvas space; replaces the layer's own pixels. */
  content: Rendered | null;
  /** Drawn into the parent right after the layer, bottom first. */
  above: { active: ActiveEffect; shape: GPUTextureView }[];
  /** The layer's bounds on the canvas, for gradient fills. */
  bounds: Bounds;
}

/** A rectangle in canvas px. */
interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A layer's effect shapes and inside-effects content, cached like layer results. */
interface EffectsCache {
  /** The layer result, placement and mask the shapes were made from. */
  rendered: Rendered;
  transform: Transform | null;
  mask: LayerMask | null;
  epoch: number;
  shapes: Map<string, WorkTexture>;
  /** The signed distance field "distance" shapes are cut from (see distanceField.ts). */
  field: GPUTexture | null;
  effects: readonly Effect[];
  content: WorkTexture | null;
  result: EffectsResult;
}

interface GroupCache {
  node: GroupLayer;
  epoch: number;
  showOriginal: boolean;
  result: WorkTexture | null;
  rendered: Rendered;
}

/**
 * Upright 1:1 text is drawn on whole canvas pixels (copied, not resampled), so it
 * stays crisp even if a move or an edit left its transform between pixels.
 */
function onPixelGrid(t: Transform, w: number, h: number): Transform {
  if (t.scaleX !== 1 || t.scaleY !== 1 || t.rotation % 360 !== 0) return t;
  return { ...t, x: Math.round(t.x - w / 2) + w / 2, y: Math.round(t.y - h / 2) + h / 2 };
}

/** True for a placement that maps layer pixels 1:1 onto whole canvas pixels. */
function isExact(t: Transform, w: number, h: number): boolean {
  const ox = t.x - w / 2;
  const oy = t.y - h / 2;
  return t.scaleX === 1 && t.scaleY === 1 && t.rotation % 360 === 0 && Number.isInteger(ox) && Number.isInteger(oy);
}

/** The placement of something already in canvas space (a group's result). */
const CANVAS_SPACE = (canvas: { width: number; height: number }): Transform => ({
  x: canvas.width / 2,
  y: canvas.height / 2,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
});

/**
 * True if two versions of a layer differ only in what its parent applies when
 * compositing it: its effects and its mask.
 */
function sameExceptOutside(a: Layer, b: Layer): boolean {
  if (a === b) return false;
  const outside = (k: string) => k === "effects" || k === "mask";
  const ka = Object.keys(a) as (keyof Layer)[];
  const kb = Object.keys(b) as (keyof Layer)[];
  return kb.every((k) => outside(k) || a[k] === b[k]) && ka.every((k) => outside(k) || k in b);
}

const isAffine = (p: Transform | Affine): p is Affine => Array.isArray(p);

/** Layer kinds drawn in canvas space (no transform). */
const inCanvasSpace = (layer: Layer) => layer.kind === "group" || layer.kind === "paint";

/** The mask that applies when compositing `layer`, or null (none, or switched off). */
const activeMask = (layer: Layer): LayerMask | null => (layer.mask?.enabled ? layer.mask : null);

/** Effects with equal shape specs share one shape texture. */
const shapeKey = (spec: ShapeSpec) =>
  spec.kind === "blur" ? `blur:${spec.sigma}` : `${spec.kind}:${spec.inner}:${spec.outer}`;

/** "#rrggbb" → sRGB 0..1. */
function hexToSrgb(hex: string): [number, number, number] {
  const n = /^#?[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.replace("#", ""), 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** "#rrggbb" (sRGB) → linear RGB. */
function hexToLinear(hex: string): [number, number, number] {
  const lin = (s: number) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = hexToSrgb(hex);
  return [lin(r), lin(g), lin(b)];
}

/**
 * The effect shader's gradient uniforms (see EFFECT_SHADER): kind, pad, from,
 * to, centre, axis. Zeros (kind 0) for a flat colour.
 */
function gradientUniforms(g: GradientFill | undefined, b: Bounds): number[] {
  if (!g) return new Array(14).fill(0);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const scale = Math.max(0.01, g.scale);
  let axis: [number, number];
  if (g.style === "radial") {
    axis = [1 / Math.max(1, (Math.hypot(w, h) / 2) * scale), 0];
  } else {
    // Counter-clockwise from the right; canvas y points down.
    const r = (g.angle * Math.PI) / 180;
    const dx = Math.cos(r);
    const dy = -Math.sin(r);
    const length = Math.max(1, (Math.abs(w * dx) + Math.abs(h * dy)) * scale);
    axis = [dx / length, dy / length];
  }
  const s = g.stops;
  return [
    g.style === "radial" ? 2 : 1,
    0,
    ...hexToSrgb(s.from),
    Math.min(1, Math.max(0, s.fromOpacity)),
    ...hexToSrgb(s.to),
    Math.min(1, Math.max(0, s.toOpacity)),
    (b.x0 + b.x1) / 2,
    (b.y0 + b.y1) / 2,
    ...axis,
  ];
}

/** Canvas pixel → layer pixel. */
export function canvasToLayer(t: Transform, w: number, h: number): Affine {
  const r = (-t.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // p_layer = S⁻¹ · R(−θ) · (p − centre) + (w/2, h/2)
  const a = cos / t.scaleX;
  const b = sin / t.scaleY;
  const c = -sin / t.scaleX;
  const d = cos / t.scaleY;
  const e = -(a * t.x + c * t.y) + w / 2;
  const f = -(b * t.x + d * t.y) + h / 2;
  return [a, b, c, d, e, f];
}

/**
 * The only code that talks to the GPU. Holds uploaded pixels (sources), evaluates
 * the layer tree into a linear float canvas, and draws it into the window through
 * the output transform (crop, rotation, straighten). Export applies the same
 * transform.
 *
 * Evaluation: an image layer's ops run on its source at the source's size; a group
 * composites its visible children (opacity, blend mode, placement) and then runs
 * its own ops. Results are cached by node identity — the document is immutable, so
 * an unchanged node is reused, and dragging one layer's slider only redoes that
 * layer and the groups above it. A single photo that exactly fills the canvas
 * with nothing on top is shown directly, without compositing.
 *
 * Work is coalesced to one evaluation per animation frame, and a new evaluation
 * isn't queued until the previous one finishes, so dragging a slider on a huge
 * image can't pile up GPU work.
 */
export class Renderer {
  readonly adapterInfo: string;

  private sources = new Map<string, Source>();
  /** Bumped when pixels behind an existing source id change, to drop caches. */
  private epoch = 0;
  private scene: Scene = { canvas: null, root: { kind: "group", id: "root", name: "", visible: true, opacity: 1, blend: "normal", ops: [], effects: [], children: [] } };
  private result: Rendered | null = null;
  private layerCache = new Map<string, LayerCache>();
  private groupCache = new Map<string, GroupCache>();
  private effectsCache = new Map<string, EffectsCache>();
  private paintAdjustCache = new Map<string, PaintAdjustCache>();
  private view: View = { zoom: 1, cx: 0, cy: 0 };
  private output: OutputTransform = identityOutput(1, 1);
  private showOriginal = false;

  private chainDirty = false;
  private displayDirty = true;
  private chainBusy = false;
  private frameRequested = false;

  private readonly opLayout: GPUBindGroupLayout;
  /** One pipeline per pass of each op. */
  private readonly opPipelines = new Map<string, GPUComputePipeline[]>();
  /** Scratch textures by size, two per size: ping-pong for op chains and compositing. */
  private scratch = new Map<string, [GPUTexture, GPUTexture]>();
  private usedScratch = new Set<string>();
  private views = new WeakMap<GPUTexture, GPUTextureView>();
  /** Op passes dispatched by the latest evaluation (for the self-test). */
  lastOpPasses = 0;
  /** Layers composited by the latest evaluation (for the self-test). */
  lastComposites = 0;
  /** Passes spent on layer effects by the latest evaluation: shapes, blurs and fills (for tests). */
  lastEffectPasses = 0;
  /** Passes spent drawing paint ops (paint layers and masks) by the latest evaluation (for tests). */
  get lastPaintPasses(): number {
    return this.paint.passes;
  }
  /** Paint targets redrawn from scratch by the latest evaluation (for tests). */
  get lastPaintRebuilds(): number {
    return this.paint.rebuilds;
  }
  /** Canvas-size textures held for paint layers and masks (for tests). */
  get paintTextures(): number {
    return this.paint.textureCount + this.paintAdjustCache.size;
  }
  private readonly importPipeline: GPUComputePipeline;
  private readonly outputPipeline: GPUComputePipeline;
  private readonly compositePipeline: GPUComputePipeline;
  private readonly effectPipeline: GPUComputePipeline;
  private readonly distance: DistanceFields;
  private readonly paint: PaintRasterizer;
  private readonly histograms: Histograms;
  /** Bound in place of a mask's texture when the layer has none. */
  private readonly noMask: GPUTextureView;
  private readonly mipPipeline: GPURenderPipeline;
  private readonly srgbMipPipeline: GPURenderPipeline;
  private readonly displayPipeline: GPURenderPipeline;
  private readonly paramBuffers = new Map<string, GPUBuffer>();
  private readonly emptyParams: GPUBuffer;
  private readonly identityLut: GPUTextureView;
  private readonly curveLuts = new Map<string, Lut>();
  private readonly viewBuffer: GPUBuffer;
  private readonly linearSampler: GPUSampler;
  private readonly crispSampler: GPUSampler;
  /** Uniform buffers of the previous evaluation's composites, destroyed once it's done. */
  private pendingBuffers: GPUBuffer[] = [];

  static async create(canvas: HTMLCanvasElement): Promise<Renderer> {
    if (!navigator.gpu) throw new Error("WebGPU is not available in this window.");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("No WebGPU adapter found.");
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
        maxBufferSize: adapter.limits.maxBufferSize,
      },
    });
    const context = canvas.getContext("webgpu");
    if (!context) throw new Error("Could not create a WebGPU canvas context.");
    const info = adapter.info;
    return new Renderer(device, context, `${info.vendor} ${info.architecture}`.trim());
  }

  private constructor(
    readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    adapterInfo: string,
  ) {
    this.adapterInfo = adapterInfo || "unknown GPU";
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "opaque" });

    this.opLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: "write-only", format: WORK_FORMAT },
        },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
      ],
    });
    const opPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.opLayout] });
    const compute = (label: string, code: string, layout: GPUPipelineLayout | "auto") =>
      device.createComputePipeline({
        label,
        layout,
        compute: { module: this.shaderModule(label, code), entryPoint: "main" },
      });

    for (const def of opRegistry.values()) {
      this.opPipelines.set(
        def.id,
        opPasses(def).map((pass, i) =>
          compute(`op:${def.id}:${i}`, opShader(def, pass.wgsl), opPipelineLayout),
        ),
      );
    }
    this.importPipeline = compute("import", IMPORT_SHADER, opPipelineLayout);
    this.outputPipeline = compute("output", OUTPUT_SHADER, "auto");
    this.compositePipeline = compute("composite", COMPOSITE_SHADER, "auto");
    this.effectPipeline = compute("effect", EFFECT_SHADER, "auto");
    this.distance = new DistanceFields(device, (label, code) => compute(label, code, "auto"));
    this.histograms = new Histograms(device, (label, code) => compute(label, code, "auto"));
    this.paint = new PaintRasterizer(
      device,
      {
        canvas: () => this.scene.canvas!,
        scratch: () => this.scratchPair(this.scene.canvas!.width, this.scene.canvas!.height),
        viewOf: (t) => this.viewOf(t),
        createTarget: (label) => {
          const { width, height } = this.scene.canvas!;
          const t = this.createWorkTexture(width, height, label, false);
          return { texture: t.texture, view: t.level0 };
        },
        composite: (encoder, sourceId, t, frame, opacity, below, dst) => {
          const s = this.sources.get(sourceId);
          if (!s) return false;
          const rendered = { view: s.srgb, width: s.width, height: s.height, levels: s.texture.mipLevelCount };
          const place = frame ? compose(layerToCanvas(t, s.width, s.height), frame) : t;
          this.compositePass(encoder, place, opacity, "normal", rendered, below, dst);
          return true;
        },
        pending: (buffer) => this.pendingBuffers.push(buffer),
      },
      (label, code) => this.shaderModule(label, code),
    );
    this.noMask = device
      .createTexture({ label: "no mask", size: [1, 1], format: WORK_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING })
      .createView();

    const render = (label: string, code: string, targetFormat: GPUTextureFormat) => {
      const module = this.shaderModule(label, code);
      return device.createRenderPipeline({
        label,
        layout: "auto",
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format: targetFormat }] },
      });
    };
    this.mipPipeline = render("mip", MIP_SHADER, WORK_FORMAT);
    this.srgbMipPipeline = render("mip srgb", MIP_SHADER, "rgba8unorm-srgb");
    this.displayPipeline = render("display", DISPLAY_SHADER, format);

    const uniform = (size: number) =>
      device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.emptyParams = uniform(MAX_PARAMS * 4);
    this.identityLut = this.createLut(IDENTITY_CURVES).view;
    this.viewBuffer = uniform(20 * 4);
    this.linearSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: "linear",
    });
    this.crispSampler = device.createSampler({
      magFilter: "nearest",
      minFilter: "linear",
      mipmapFilter: "linear",
    });
  }

  private shaderModule(label: string, code: string): GPUShaderModule {
    const module = this.device.createShaderModule({ label, code });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) {
        if (m.type === "error") console.error(`[${label}] WGSL ${m.lineNum}:${m.linePos} ${m.message}`);
      }
    });
    return module;
  }

  // ── Inputs ────────────────────────────────────────────────────────────────

  /** Canvas size, once there's a canvas. */
  get imageSize(): { width: number; height: number } | null {
    return this.scene.canvas;
  }

  /** Size of what's displayed and exported: the canvas after the output transform. */
  get outputSize(): { width: number; height: number } | null {
    return this.scene.canvas ? { width: this.output.width, height: this.output.height } : null;
  }

  hasSource(id: string): boolean {
    return this.sources.has(id);
  }

  /** Upload pixels under `id`. Replacing an existing id's pixels invalidates cached results. */
  addSource(id: string, bitmap: ImageBitmap | ImageData) {
    const { width, height } = bitmap;
    const max = this.device.limits.maxTextureDimension2D;
    if (width > max || height > max) {
      throw new Error(`Image is ${width}×${height}; this GPU supports up to ${max}px per side.`);
    }
    const old = this.sources.get(id);
    if (old) {
      old.texture.destroy();
      this.epoch++;
    }
    const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const texture = this.device.createTexture({
      label: `source ${id}`,
      size: [width, height],
      format: "rgba8unorm",
      viewFormats: ["rgba8unorm-srgb"],
      mipLevelCount,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (bitmap instanceof ImageData) {
      this.device.queue.writeTexture({ texture }, bitmap.data, { bytesPerRow: width * 4 }, [width, height]);
    } else {
      this.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [width, height]);
    }
    // sRGB-aware mips: each level is filtered in linear light from the one above.
    const levels = Array.from({ length: mipLevelCount }, (_, i) =>
      texture.createView({ format: "rgba8unorm-srgb", baseMipLevel: i, mipLevelCount: 1 }),
    );
    const encoder = this.device.createCommandEncoder();
    this.encodeMips(encoder, levels, this.srgbMipPipeline);
    this.device.queue.submit([encoder.finish()]);
    this.sources.set(id, {
      texture,
      raw: texture.createView({ baseMipLevel: 0, mipLevelCount: 1 }),
      srgb: texture.createView({ format: "rgba8unorm-srgb" }),
      width,
      height,
    });
    this.chainDirty = true;
    this.schedule();
  }

  /**
   * A source's pixels as uploaded: sRGB 8-bit RGBA, straight alpha. For work on
   * the decoded pixels of a source without a file (a subject cutout, say).
   */
  async readSource(id: string): Promise<RGBAImage> {
    const s = this.sources.get(id);
    if (!s) throw new Error(`No source ${id}.`);
    const { width, height } = s;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = this.device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = this.device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: s.texture }, { buffer, bytesPerRow }, [width, height]);
    this.device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buffer.getMappedRange());
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) data.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
    buffer.unmap();
    buffer.destroy();
    return { data, width, height };
  }

  /**
   * Free one source (e.g. a text raster no layer uses any more), and forget layer
   * results made from it, so re-adding the same id later can't reuse a stale view.
   */
  removeSource(id: string) {
    const s = this.sources.get(id);
    if (!s) return;
    s.texture.destroy();
    this.sources.delete(id);
    for (const [layerId, c] of this.layerCache) {
      if (c.sourceId !== id) continue;
      c.result?.texture.destroy();
      this.layerCache.delete(layerId);
    }
    this.chainDirty = true;
    this.schedule();
  }

  /** Forget every source and cached result (e.g. before opening a new document). */
  clearSources() {
    for (const s of this.sources.values()) s.texture.destroy();
    this.sources.clear();
    this.dropCaches(new Set());
    this.epoch++;
    this.result = null;
  }

  setScene(scene: Scene) {
    if (scene.root === this.scene.root && scene.canvas === this.scene.canvas) return;
    const resized =
      scene.canvas?.width !== this.scene.canvas?.width || scene.canvas?.height !== this.scene.canvas?.height;
    this.scene = scene;
    if (resized) {
      this.output = scene.canvas ? identityOutput(scene.canvas.width, scene.canvas.height) : identityOutput(1, 1);
      this.dropCaches(new Set());
    }
    this.chainDirty = true;
    this.schedule();
  }

  /** Crop/rotation applied after compositing, for both display and export. */
  setOutput(output: OutputTransform) {
    this.output = output;
    this.displayDirty = true;
    this.schedule();
  }

  get showingOriginal(): boolean {
    return this.showOriginal;
  }

  /** While on, every op is skipped on screen and the unadjusted image is shown. Export ignores it. */
  setShowOriginal(on: boolean) {
    if (on === this.showOriginal) return;
    this.showOriginal = on;
    this.chainDirty = true;
    this.schedule();
  }

  setView(view: View) {
    this.view = view;
    this.displayDirty = true;
    this.schedule();
  }

  /** Call after changing the canvas's pixel size. */
  canvasResized() {
    this.displayDirty = true;
    this.schedule();
  }

  // ── Frame loop ────────────────────────────────────────────────────────────

  private schedule() {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame(() => this.frame());
  }

  private frame() {
    this.frameRequested = false;
    const encoder = this.device.createCommandEncoder();
    let ranChain = false;
    if (this.chainDirty && !this.chainBusy && this.scene.canvas) {
      this.encodeScene(encoder);
      ranChain = true;
    }
    let watched: { read: () => Promise<Uint8Array> } | null = null;
    const watch = this.displayWatch;
    if (this.displayDirty || ranChain) {
      this.encodeDisplay(encoder);
      this.displayDirty = false;
      if (watch && this.result && this.scene.canvas) watched = this.encodeRead(encoder, this.result.view, watch.rect);
    }
    this.device.queue.submit([encoder.finish()]);
    if (watched && watch) {
      const seq = this.displaySeq++;
      this.watchReads.push(watched.read().then((data) => watch.onRead(data, seq)));
    }
    if (ranChain) {
      this.chainBusy = true;
      this.device.queue.onSubmittedWorkDone().then(() => {
        this.chainBusy = false;
        if (this.chainDirty) this.schedule();
      });
    }
  }

  private displayWatch: { rect: { x: number; y: number; width: number; height: number }; onRead: (data: Uint8Array, seq: number) => void } | null = null;
  private displaySeq = 0;
  private watchReads: Promise<void>[] = [];

  /**
   * For tests: after every display pass, read `rect` (canvas pixels, 1:1, sRGB
   * 8-bit RGBA) of the texture that pass drew from, as it was when the pass ran,
   * and hand it to `onRead` with the pass's sequence number. What the window
   * showed, frame by frame. Null stops, resolving once every read so far has
   * been handed over.
   */
  async watchDisplay(
    rect: { x: number; y: number; width: number; height: number } | null,
    onRead: (data: Uint8Array, seq: number) => void = () => {},
  ): Promise<void> {
    this.displayWatch = rect && { rect, onRead };
    if (rect) return;
    const reads = this.watchReads;
    this.watchReads = [];
    await Promise.all(reads);
  }

  /** Evaluate the scene now and resolve when the GPU has finished. Returns elapsed ms. */
  async flush(): Promise<number> {
    const t0 = performance.now();
    const encoder = this.device.createCommandEncoder();
    if (this.scene.canvas) this.encodeScene(encoder);
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    this.displayDirty = true;
    this.schedule();
    return performance.now() - t0;
  }

  // ── Textures ──────────────────────────────────────────────────────────────

  private createWorkTexture(width: number, height: number, label: string, mips: boolean): WorkTexture {
    const mipLevelCount = mips ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
    const texture = this.device.createTexture({
      label,
      size: [width, height],
      format: WORK_FORMAT,
      mipLevelCount,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST,
    });
    const levels = Array.from({ length: mipLevelCount }, (_, i) =>
      texture.createView({ baseMipLevel: i, mipLevelCount: 1 }),
    );
    return { texture, level0: levels[0], levels, all: texture.createView() };
  }

  private viewOf(t: GPUTexture): GPUTextureView {
    let v = this.views.get(t);
    if (!v) this.views.set(t, (v = t.createView()));
    return v;
  }

  /** Two scratch textures of this size, kept until an evaluation stops using the size. */
  private scratchPair(width: number, height: number): [GPUTexture, GPUTexture] {
    const key = `${width}x${height}`;
    this.usedScratch.add(key);
    let pair = this.scratch.get(key);
    if (!pair) {
      const make = (label: string) =>
        this.device.createTexture({
          label: `scratch ${key} ${label}`,
          size: [width, height],
          format: WORK_FORMAT,
          usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.STORAGE_BINDING |
            GPUTextureUsage.RENDER_ATTACHMENT |
            GPUTextureUsage.COPY_SRC,
        });
      pair = [make("A"), make("B")];
      this.scratch.set(key, pair);
    }
    return pair;
  }

  private releaseUnusedScratch() {
    for (const [key, pair] of this.scratch) {
      if (this.usedScratch.has(key)) continue;
      pair.forEach((t) => t.destroy());
      this.scratch.delete(key);
    }
    this.usedScratch.clear();
    this.distance.release();
  }

  /** Destroy cached results for layers not in `keep` (GPU work in flight finishes first). */
  private dropCaches(keep: Set<string>) {
    for (const [id, c] of this.layerCache) {
      if (keep.has(id)) continue;
      c.result?.texture.destroy();
      this.layerCache.delete(id);
    }
    for (const [id, c] of this.groupCache) {
      if (keep.has(id)) continue;
      c.result?.texture.destroy();
      this.groupCache.delete(id);
    }
    for (const id of this.effectsCache.keys()) if (!keep.has(id)) this.dropEffects(id);
    for (const [id, c] of this.paintAdjustCache) {
      if (keep.has(id)) continue;
      c.result.texture.destroy();
      this.paintAdjustCache.delete(id);
    }
    this.paint.dropExcept(keep);
  }

  private dropEffects(layerId: string) {
    const c = this.effectsCache.get(layerId);
    if (!c) return;
    c.shapes.forEach((t) => t.texture.destroy());
    c.field?.destroy();
    c.content?.texture.destroy();
    this.effectsCache.delete(layerId);
  }

  private paramBuffer(op: OpInstance): GPUBuffer {
    let buffer = this.paramBuffers.get(op.uid);
    if (!buffer) {
      buffer = this.device.createBuffer({
        size: MAX_PARAMS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.paramBuffers.set(op.uid, buffer);
    }
    this.device.queue.writeBuffer(buffer, 0, packParams(getOp(op.opId), op.params));
    return buffer;
  }

  private createLut(curves: CurvesValue): Lut {
    const texture = this.device.createTexture({
      label: "curve lut",
      size: [LUT_SIZE, 1],
      format: "rgba32float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const lut = { texture, view: texture.createView(), value: curves };
    this.writeLut(lut, curves);
    return lut;
  }

  private writeLut(lut: Lut, curves: CurvesValue) {
    const data = bakeLut(curves);
    this.device.queue.writeTexture({ texture: lut.texture }, data, { bytesPerRow: LUT_SIZE * 16 }, [LUT_SIZE, 1]);
    lut.value = curves;
  }

  /** The op's curve lookup table; re-baked only when its curve value changes. */
  private curveLut(op: OpInstance): GPUTextureView {
    const param = getOp(op.opId).params.find(isCurveParam);
    if (!param) return this.identityLut;
    const value = (op.params[param.key] as CurvesValue | undefined) ?? param.default;
    let lut = this.curveLuts.get(op.uid);
    if (!lut) this.curveLuts.set(op.uid, (lut = this.createLut(value)));
    else if (lut.value !== value) this.writeLut(lut, value);
    return lut.view;
  }

  // ── Evaluation ────────────────────────────────────────────────────────────

  private dispatch(
    encoder: GPUCommandEncoder,
    pipeline: GPUComputePipeline,
    src: GPUTextureView,
    params: GPUBuffer,
    dst: GPUTextureView,
    width: number,
    height: number,
    lut: GPUTextureView = this.identityLut,
  ) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.opLayout,
        entries: [
          { binding: 0, resource: src },
          { binding: 1, resource: { buffer: params } },
          { binding: 2, resource: dst },
          { binding: 3, resource: lut },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
  }

  /** Ops that change pixels (enabled, not all at defaults), unless showing the original. */
  private activeOps(ops: readonly OpInstance[]): OpInstance[] {
    if (this.showOriginal) return [];
    return ops.filter((op) => {
      if (!op.enabled || !this.opPipelines.has(op.opId)) return false;
      // Ops at their defaults leave the image unchanged (a rule of the op contract).
      return !getOp(op.opId).params.every((p) => paramEquals(op.params[p.key] ?? p.default, p.default));
    });
  }

  /**
   * Run `ops` over `input` (width × height) and leave the result in `target`
   * (same size, level 0). Intermediate passes ping-pong through scratch textures.
   */
  private encodeOps(
    encoder: GPUCommandEncoder,
    ops: OpInstance[],
    input: GPUTextureView,
    target: WorkTexture,
    width: number,
    height: number,
  ) {
    const [a, b] = this.scratchPair(width, height);
    const full: [GPUTextureView, GPUTextureView] = [this.viewOf(a), this.viewOf(b)];
    let cur = input;
    for (const op of ops) {
      const def = getOp(op.opId);
      const pipelines = this.opPipelines.get(op.opId)!;
      const params = this.paramBuffer(op);
      const lut = this.curveLut(op);
      const passes = opPasses(def);
      // Each pass reads the previous one's output. Full-size passes alternate between
      // the two full-size scratch textures; scaled passes use a pair of their size.
      const active = passes.flatMap((pass, i) => (pass.skip?.(op.params) ? [] : [i]));
      active.forEach((i, n) => {
        const pass = passes[i];
        const last = n === active.length - 1;
        const scale = last ? 1 : Math.max(1, Math.round(pass.scale?.(op.params) ?? 1));
        let output: GPUTextureView;
        let w = width;
        let h = height;
        if (scale === 1) {
          output = cur === full[0] ? full[1] : full[0];
        } else {
          w = Math.ceil(width / scale);
          h = Math.ceil(height / scale);
          const [sa, sb] = this.scratchPair(w, h).map((t) => this.viewOf(t));
          output = cur === sa ? sb : sa;
        }
        this.dispatch(encoder, pipelines[i], cur, params, output, w, h, lut);
        this.lastOpPasses++;
        cur = output;
      });
    }
    encoder.copyTextureToTexture(
      { texture: cur === full[0] ? a : b },
      { texture: target.texture },
      [width, height],
    );
  }

  private encodeMips(encoder: GPUCommandEncoder, levels: GPUTextureView[], pipeline: GPURenderPipeline) {
    for (let i = 1; i < levels.length; i++) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: levels[i], loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: levels[i - 1] },
            { binding: 1, resource: this.linearSampler },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
    }
  }

  /** An image or text layer: its pixels (source or text raster), with its ops applied (cached). */
  private renderImage(encoder: GPUCommandEncoder, layer: PlacedLayer): Rendered | null {
    const sourceId = pixelSourceId(layer);
    const source = this.sources.get(sourceId);
    if (!source) return null;
    const ops = this.activeOps(layer.ops);
    const cached = this.layerCache.get(layer.id);
    if (
      cached &&
      cached.ops === layer.ops &&
      cached.sourceId === sourceId &&
      cached.epoch === this.epoch &&
      cached.showOriginal === this.showOriginal
    ) {
      return cached.rendered;
    }
    const { width, height } = source;
    let result = cached?.result ?? null;
    let rendered: Rendered;
    if (!ops.length) {
      result?.texture.destroy();
      result = null;
      rendered = { view: source.srgb, width, height, levels: source.texture.mipLevelCount };
    } else {
      if (!result || result.texture.width !== width || result.texture.height !== height) {
        result?.texture.destroy();
        result = this.createWorkTexture(width, height, `layer ${layer.id}`, true);
      }
      const [a] = this.scratchPair(width, height);
      // Import the 8-bit source into linear float, then run the ops.
      const importTarget = this.viewOf(a);
      this.dispatch(encoder, this.importPipeline, source.raw, this.emptyParams, importTarget, width, height);
      this.encodeOps(encoder, ops, importTarget, result, width, height);
      this.encodeMips(encoder, result.levels, this.mipPipeline);
      rendered = { view: result.all, width, height, levels: result.levels.length };
    }
    this.layerCache.set(layer.id, {
      ops: layer.ops,
      sourceId,
      epoch: this.epoch,
      showOriginal: this.showOriginal,
      result,
      rendered,
    });
    return rendered;
  }

  /** A child as a parent sees it, or null if it draws nothing. */
  private renderLayer(encoder: GPUCommandEncoder, layer: Layer, isRoot = false): Rendered | null {
    if (layer.kind === "group") return this.renderGroup(encoder, layer, isRoot);
    if (layer.kind === "paint") return this.renderPaint(encoder, layer);
    return this.renderImage(encoder, layer);
  }

  /**
   * A paint layer: its ops drawn into a canvas-size texture (see paint.ts, which
   * redraws only what changed), then its adjustments, if any. Null while empty.
   */
  private renderPaint(encoder: GPUCommandEncoder, layer: PaintLayer): Rendered | null {
    const view = this.paint.render(encoder, `paint:${layer.id}`, layer.paint, this.epoch);
    const ops = view ? this.activeOps(layer.ops) : [];
    const cached = this.paintAdjustCache.get(layer.id);
    if (!view || !ops.length) {
      cached?.result.texture.destroy();
      this.paintAdjustCache.delete(layer.id);
    }
    if (!view) return null;
    const { width, height } = this.scene.canvas!;
    if (!ops.length) return { view, width, height, levels: 1 };
    if (
      cached &&
      cached.paint === layer.paint &&
      cached.ops === layer.ops &&
      cached.epoch === this.epoch &&
      cached.showOriginal === this.showOriginal
    ) {
      return { view: cached.result.level0, width, height, levels: 1 };
    }
    const result = cached?.result ?? this.createWorkTexture(width, height, `paint adjusted ${layer.id}`, false);
    this.encodeOps(encoder, ops, view, result, width, height);
    this.paintAdjustCache.set(layer.id, {
      paint: layer.paint,
      ops: layer.ops,
      epoch: this.epoch,
      showOriginal: this.showOriginal,
      result,
    });
    return { view: result.level0, width, height, levels: 1 };
  }

  /**
   * A layer's mask, drawn in canvas pixels (cached like paint layers, under
   * "mask:<id>"), or null if it has none or it's switched off. A mask with no ops
   * costs no texture. An image or text layer's mask is in the layer's own space
   * (linked), so it's drawn through the layer's placement and redrawn when that changes.
   */
  private renderMask(encoder: GPUCommandEncoder, layer: Layer): MaskInput | null {
    const key = `mask:${layer.id}`;
    if (!layer.mask || layer.id === this.scene.root.id) {
      this.paint.drop(key);
      return null;
    }
    const mask = activeMask(layer);
    if (!mask) return null; // kept, so switching it back on is instant
    const view = this.paint.render(encoder, key, mask.ops, this.epoch, maskFrame(layer) ?? IDENTITY);
    return { view, base: mask.base === "hide" ? 0 : 1, inverted: !!mask.inverted };
  }

  /** A child image layer that exactly fills the canvas, 1:1, fully opaque in effect. */
  private isPassThrough(group: GroupLayer, canvas: { width: number; height: number }): ImageLayer | null {
    const visible = group.children.filter((c) => c.visible && c.opacity > 0);
    if (visible.length !== 1 || this.activeOps(group.ops).length) return null;
    const only = visible[0];
    if (only.kind !== "image" || only.opacity !== 1 || only.blend !== "normal") return null;
    if (this.activeEffects(only).length || activeMask(only)) return null;
    const { width, height } = only.source;
    const t = only.transform;
    const fills = width === canvas.width && height === canvas.height && t.x === width / 2 && t.y === height / 2;
    return fills && isExact(t, width, height) ? only : null;
  }

  /** A group: its visible children composited, then its ops (cached by node identity). */
  private renderGroup(encoder: GPUCommandEncoder, group: GroupLayer, isRoot: boolean): Rendered | null {
    const canvas = this.scene.canvas!;
    const cached = this.groupCache.get(group.id);
    if (cached && cached.node === group && cached.epoch === this.epoch && cached.showOriginal === this.showOriginal) {
      return cached.rendered;
    }
    // A group's own effects and mask don't change its result (its parent applies
    // them), so dragging a group's shadow or painting its mask doesn't recomposite it.
    if (
      cached &&
      cached.epoch === this.epoch &&
      cached.showOriginal === this.showOriginal &&
      sameExceptOutside(cached.node, group)
    ) {
      cached.node = group;
      return cached.rendered;
    }

    // Fast path: a single photo filling the canvas needs no compositing at all.
    const passThrough = this.isPassThrough(group, canvas);
    if (passThrough) {
      const rendered = this.renderImage(encoder, passThrough);
      if (rendered) {
        cached?.result?.texture.destroy();
        this.groupCache.set(group.id, {
          node: group,
          epoch: this.epoch,
          showOriginal: this.showOriginal,
          result: null,
          rendered,
        });
        return rendered;
      }
    }

    // Render children first (recursively) so the scratch textures are free for compositing.
    // Their masks and effects too: paint, shapes and blurs also use the scratch textures.
    const children = group.children
      .filter((c) => c.visible && c.opacity > 0)
      .map((c) => ({ layer: c, rendered: this.renderLayer(encoder, c) }))
      .filter((c): c is { layer: Layer; rendered: Rendered } => !!c.rendered)
      .map((c) => ({ ...c, mask: this.renderMask(encoder, c.layer) }))
      .map((c) => ({ ...c, effects: this.renderEffects(encoder, c.layer, c.rendered, c.mask) }));

    const { width, height } = canvas;
    let result = cached?.result ?? null;
    if (!result || result.texture.width !== width || result.texture.height !== height) {
      result?.texture.destroy();
      result = this.createWorkTexture(width, height, `group ${group.id}`, isRoot);
    }

    // Composite bottom to top, ping-ponging between scratch textures (starting transparent).
    const [a, b] = this.scratchPair(width, height);
    const clear = encoder.beginRenderPass({
      colorAttachments: [{ view: this.viewOf(a), loadOp: "clear", clearValue: [0, 0, 0, 0], storeOp: "store" }],
    });
    clear.end();
    let below = a;
    const next = () => {
      const src = below;
      below = below === a ? b : a;
      return [this.viewOf(src), this.viewOf(below)] as const;
    };
    children.forEach(({ layer, rendered, mask, effects }) => {
      // Behind effects (drop shadow, outer glow) go in first, each with its own blend mode.
      for (const { active, shape } of effects?.behind ?? []) {
        const [src, dst] = next();
        this.encodeEffect(encoder, active, layer.opacity, false, src, shape, dst, effects!.bounds);
      }
      const [src, dst] = next();
      if (effects?.content) {
        // Already in canvas space and masked, with the inside effects applied.
        this.compositePass(encoder, CANVAS_SPACE(canvas), layer.opacity, layer.blend, effects.content, src, dst);
        this.lastComposites++;
      } else {
        this.encodeComposite(encoder, layer, rendered, src, dst, mask);
      }
      // Above effects (an outline over the layer's pixels), each with its own blend mode.
      for (const { active, shape } of effects?.above ?? []) {
        const [src, dst] = next();
        this.encodeEffect(encoder, active, layer.opacity, false, src, shape, dst, effects!.bounds);
      }
    });

    const ops = this.activeOps(group.ops);
    if (ops.length) {
      this.encodeOps(encoder, ops, this.viewOf(below), result, width, height);
    } else {
      encoder.copyTextureToTexture({ texture: below }, { texture: result.texture }, [width, height]);
    }
    if (isRoot) this.encodeMips(encoder, result.levels, this.mipPipeline);

    const rendered = { view: isRoot ? result.all : result.level0, width, height, levels: result.levels.length };
    this.groupCache.set(group.id, { node: group, epoch: this.epoch, showOriginal: this.showOriginal, result, rendered });
    return rendered;
  }

  private encodeComposite(
    encoder: GPUCommandEncoder,
    layer: Layer,
    rendered: Rendered,
    below: GPUTextureView,
    dst: GPUTextureView,
    mask: MaskInput | null,
  ) {
    this.compositePass(encoder, this.placement(layer, rendered), layer.opacity, layer.blend, rendered, below, dst, mask);
    this.lastComposites++;
  }

  /** Where a layer's pixels go on the canvas: groups and paint are already in canvas space. */
  private placement(layer: Layer, rendered: Rendered): Transform {
    if (layer.kind === "group" || layer.kind === "paint") return CANVAS_SPACE(this.scene.canvas!);
    return layer.kind === "text" ? onPixelGrid(layer.transform, rendered.width, rendered.height) : layer.transform;
  }

  /**
   * Composite `rendered`, placed by `place` (a transform, or any affine from its
   * pixels to the canvas) and masked by `mask` (canvas space), over `below` into `dst`.
   */
  private compositePass(
    encoder: GPUCommandEncoder,
    place: Transform | Affine,
    opacity: number,
    blend: string,
    rendered: Rendered,
    below: GPUTextureView,
    dst: GPUTextureView,
    mask: MaskInput | null = null,
  ) {
    const canvas = this.scene.canvas!;
    let m: Affine, exact: boolean, edge: number;
    if (isAffine(place)) {
      m = invert(place);
      const [a, b, c, d, e, f] = place;
      exact = a === 1 && b === 0 && c === 0 && d === 1 && Number.isInteger(e) && Number.isInteger(f);
      edge = stretch(place).min;
    } else {
      m = canvasToLayer(place, rendered.width, rendered.height);
      exact = isExact(place, rendered.width, rendered.height);
      edge = Math.min(Math.abs(place.scaleX), Math.abs(place.scaleY));
    }
    // Minifying: read the mip level that matches the shrink.
    const lod = Math.min(Math.max(0, Math.log2(1 / edge)), rendered.levels - 1);
    // Each composite in one submission needs its own uniform buffer.
    const buffer = this.device.createBuffer({ size: 16 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(
      buffer,
      0,
      new Float32Array([
        ...m,
        rendered.width,
        rendered.height,
        opacity,
        blendModeIndex(blend),
        lod,
        exact ? 1 : 0,
        edge,
        mask ? (mask.view ? 2 : 1) : 0,
        mask?.base ?? 1,
        mask?.inverted ? 1 : 0,
      ]),
    );
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.compositePipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.compositePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: below },
          { binding: 1, resource: rendered.view },
          { binding: 2, resource: this.linearSampler },
          { binding: 3, resource: dst },
          { binding: 4, resource: { buffer } },
          { binding: 5, resource: mask?.view ?? this.noMask },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(canvas.width / 8), Math.ceil(canvas.height / 8));
    pass.end();
    this.pendingBuffers.push(buffer);
  }

  // ── Layer effects (see src/effects/types.ts) ─────────────────────────────

  /** The layer's effects that draw something, in stacking order. None for the whole image. */
  private activeEffects(layer: Layer): ActiveEffect[] {
    if (!layer.effects?.length || layer.id === this.scene.root.id) return [];
    const out: ActiveEffect[] = [];
    for (const effect of layer.effects) {
      const def = findEffect(effect.kind);
      if (!def || !effect.enabled || effect.opacity <= 0) continue;
      const fill = def.fill(effect.params);
      out.push({ effect, def, fill, placement: placementOf(def, effect.params), shapeKey: shapeKey(fill.shape) });
    }
    return out.sort((x, y) => x.def.order - y.def.order);
  }

  /**
   * A layer's effects, ready for its parent to composite: the shapes they read
   * (cached by the layer's result and placement, and by shape, so changing a
   * shadow's colour or distance doesn't blur again) and, with inside effects,
   * the layer's pixels with those applied. Null when it has none, so layers
   * without effects cost nothing extra.
   */
  private renderEffects(
    encoder: GPUCommandEncoder,
    layer: Layer,
    rendered: Rendered,
    mask: MaskInput | null,
  ): EffectsResult | null {
    const active = this.activeEffects(layer);
    if (!active.length) {
      this.dropEffects(layer.id);
      return null;
    }
    const transform = "transform" in layer ? layer.transform : null;
    const maskKey = mask ? activeMask(layer) : null;
    const prev = this.effectsCache.get(layer.id);
    const sameShape =
      !!prev &&
      prev.rendered === rendered &&
      prev.transform === transform &&
      prev.mask === maskKey &&
      prev.epoch === this.epoch;
    if (prev && sameShape && prev.effects === layer.effects) return prev.result;

    const before = this.lastOpPasses;
    const { width, height } = this.scene.canvas!;
    if (prev && !sameShape) {
      prev.shapes.forEach((t) => t.texture.destroy());
      prev.field?.destroy();
    }
    const cache: EffectsCache = {
      rendered,
      transform,
      mask: maskKey,
      epoch: this.epoch,
      shapes: prev && sameShape ? prev.shapes : new Map(),
      field: prev && sameShape ? prev.field : null,
      effects: layer.effects,
      content: prev?.content ?? null,
      result: { behind: [], content: null, above: [], bounds: { x0: 0, y0: 0, x1: 0, y1: 0 } },
    };
    this.effectsCache.set(layer.id, cache);

    // Shapes: make the missing ones, forget the unused ones.
    const keys = [...new Set(active.map((e) => e.shapeKey))];
    for (const [key, t] of cache.shapes) {
      if (keys.includes(key)) continue;
      t.texture.destroy();
      cache.shapes.delete(key);
    }
    if (cache.field && !active.some((e) => e.fill.shape.kind === "distance")) {
      cache.field.destroy();
      cache.field = null;
    }
    keys.forEach((key, slot) => {
      if (cache.shapes.has(key)) return;
      const target = this.createWorkTexture(width, height, `effect shape ${layer.id} ${key}`, false);
      this.encodeShape(encoder, layer, rendered, mask, active.find((e) => e.shapeKey === key)!.fill.shape, target, slot);
      cache.shapes.set(key, target);
    });
    const shapeOf = (e: ActiveEffect) => cache.shapes.get(e.shapeKey)!.level0;
    const bounds = this.layerBounds(layer);

    // Inside effects: the placed layer, then each effect over it, ping-ponging.
    const inside = active.filter((e) => e.placement === "inside");
    let content: Rendered | null = null;
    if (inside.length) {
      const [a, b] = this.scratchPair(width, height);
      // A placed (or masked) layer lands in scratch A; otherwise it's read from its own result.
      const placed = this.placeLayer(encoder, layer, rendered, mask);
      let cur: GPUTexture | null = placed.inScratch ? a : null;
      let curView = placed.view;
      for (const e of inside) {
        const out = cur === a ? b : a;
        this.encodeEffect(encoder, e, 1, true, curView, shapeOf(e), this.viewOf(out), bounds);
        cur = out;
        curView = this.viewOf(out);
      }
      cache.content ??= this.createWorkTexture(width, height, `effect content ${layer.id}`, false);
      encoder.copyTextureToTexture({ texture: cur! }, { texture: cache.content.texture }, [width, height]);
      content = { view: cache.content.level0, width, height, levels: 1 };
    } else if (cache.content) {
      cache.content.texture.destroy();
      cache.content = null;
    }

    const placed = (p: Placement) => active.filter((e) => e.placement === p).map((e) => ({ active: e, shape: shapeOf(e) }));
    cache.result = { behind: placed("behind"), content, above: placed("above"), bounds };
    // The blur passes counted as op passes; they belong to the effects.
    this.lastEffectPasses += this.lastOpPasses - before;
    this.lastOpPasses = before;
    return cache.result;
  }

  /**
   * Where a layer sits on the canvas, for gradient fills: the bounding box of an
   * image or text layer's placed rectangle (rotated and scaled), and for a group,
   * its visible children's together (the canvas if it has none). Geometric, not
   * alpha bounds: a text layer's raster has a little padding around the glyphs.
   */
  private layerBounds(layer: Layer): Bounds {
    const out: Bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const visit = (l: Layer) => {
      if (l.kind === "group") {
        for (const c of l.children) if (c.visible && c.opacity > 0) visit(c);
        return;
      }
      if (l.kind === "paint") {
        const { width, height } = this.scene.canvas!;
        Object.assign(out, { x0: Math.min(out.x0, 0), y0: Math.min(out.y0, 0), x1: Math.max(out.x1, width), y1: Math.max(out.y1, height) });
        return;
      }
      const source = this.sources.get(pixelSourceId(l));
      if (!source) return;
      const { width: w, height: h } = source;
      const t = l.kind === "text" ? onPixelGrid(l.transform, w, h) : l.transform;
      const r = (t.rotation * Math.PI) / 180;
      const cos = Math.abs(Math.cos(r));
      const sin = Math.abs(Math.sin(r));
      const sx = Math.abs(t.scaleX) * w;
      const sy = Math.abs(t.scaleY) * h;
      const hx = (cos * sx + sin * sy) / 2;
      const hy = (sin * sx + cos * sy) / 2;
      out.x0 = Math.min(out.x0, t.x - hx);
      out.y0 = Math.min(out.y0, t.y - hy);
      out.x1 = Math.max(out.x1, t.x + hx);
      out.y1 = Math.max(out.y1, t.y + hy);
    };
    visit(layer);
    if (out.x0 >= out.x1 || out.y0 >= out.y1) {
      const { width, height } = this.scene.canvas!;
      return { x0: 0, y0: 0, x1: width, y1: height };
    }
    return out;
  }

  /**
   * The layer's pixels on a canvas-size texture, through its placement and mask,
   * at full opacity: its shape in canvas space. An unmasked group's or paint
   * layer's result already is one. Otherwise uses the canvas-size scratch
   * textures (the result is in the first).
   */
  private placeLayer(
    encoder: GPUCommandEncoder,
    layer: Layer,
    rendered: Rendered,
    mask: MaskInput | null,
  ): { view: GPUTextureView; inScratch: boolean } {
    if (inCanvasSpace(layer) && !mask) return { view: rendered.view, inScratch: false };
    const { width, height } = this.scene.canvas!;
    const [a, b] = this.scratchPair(width, height);
    const clear = encoder.beginRenderPass({
      colorAttachments: [{ view: this.viewOf(b), loadOp: "clear", clearValue: [0, 0, 0, 0], storeOp: "store" }],
    });
    clear.end();
    this.compositePass(encoder, this.placement(layer, rendered), 1, "normal", rendered, this.viewOf(b), this.viewOf(a), mask);
    this.lastOpPasses++; // moved to lastEffectPasses by renderEffects
    return { view: this.viewOf(a), inScratch: true };
  }

  /**
   * Make one shape into `target` (canvas size). "blur": the placed layer,
   * Gaussian-blurred by the Blur adjustment's own multi-pass downsampling blur.
   * "distance": a band of the layer's signed distance field (made once per layer
   * shape and kept in its effects cache; see distanceField.ts). A new shape kind
   * adds a `ShapeSpec` variant and a case here.
   */
  private encodeShape(
    encoder: GPUCommandEncoder,
    layer: Layer,
    rendered: Rendered,
    mask: MaskInput | null,
    spec: ShapeSpec,
    target: WorkTexture,
    slot: number,
  ) {
    const { width, height } = this.scene.canvas!;
    switch (spec.kind) {
      case "blur": {
        const placed = this.placeLayer(encoder, layer, rendered, mask).view;
        // Each shape in one submission needs its own param buffer, which is keyed by op uid.
        const blur: OpInstance = {
          uid: `fx:${layer.id}:${slot}`,
          opId: "blur",
          enabled: true,
          params: { radius: spec.sigma },
        };
        this.encodeOps(encoder, [blur], placed, target, width, height);
        break;
      }
      case "distance": {
        const cache = this.effectsCache.get(layer.id)!;
        if (!cache.field) {
          const placed = this.placeLayer(encoder, layer, rendered, mask).view;
          const { field, passes } = this.distance.encodeField(encoder, placed, width, height);
          cache.field = field;
          this.lastOpPasses += passes; // moved to lastEffectPasses by renderEffects
        }
        this.pendingBuffers.push(this.distance.encodeBand(encoder, cache.field, spec.inner, spec.outer, target.level0));
        this.lastOpPasses++;
        break;
      }
    }
  }

  /** One effect fill pass (see EFFECT_SHADER). `opacity` multiplies the effect's own. */
  private encodeEffect(
    encoder: GPUCommandEncoder,
    e: ActiveEffect,
    opacity: number,
    inside: boolean,
    below: GPUTextureView,
    shape: GPUTextureView,
    dst: GPUTextureView,
    bounds: Bounds,
  ) {
    const { width, height } = this.scene.canvas!;
    const buffer = this.device.createBuffer({ size: 24 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const { fill, effect } = e;
    this.device.queue.writeBuffer(
      buffer,
      0,
      new Float32Array([
        ...hexToLinear(fill.color),
        effect.opacity * opacity,
        fill.offset.x,
        fill.offset.y,
        Math.min(1, Math.max(0, fill.spread)),
        fill.invert ? 1 : 0,
        blendModeIndex(effect.blend),
        inside ? 1 : 0,
        ...gradientUniforms(fill.gradient, bounds),
      ]),
    );
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.effectPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.effectPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: below },
          { binding: 1, resource: shape },
          { binding: 2, resource: dst },
          { binding: 3, resource: { buffer } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    this.lastEffectPasses++;
    this.pendingBuffers.push(buffer);
  }

  private encodeScene(encoder: GPUCommandEncoder) {
    this.lastOpPasses = 0;
    this.lastComposites = 0;
    this.lastEffectPasses = 0;
    this.paint.resetCounters();
    // Uniform buffers from the previous evaluation are no longer in use once it's submitted.
    const done = this.pendingBuffers;
    this.pendingBuffers = [];
    this.device.queue.onSubmittedWorkDone().then(() => done.forEach((b) => b.destroy()));

    this.result = this.renderLayer(encoder, this.scene.root, true);
    // Forget results for layers no longer in the tree.
    const keep = new Set<string>();
    const visit = (l: Layer) => {
      keep.add(l.id);
      if (l.kind === "group") l.children.forEach(visit);
    };
    visit(this.scene.root);
    this.dropCaches(keep);
    this.releaseUnusedScratch();
    this.chainDirty = false;
  }

  // ── Display ───────────────────────────────────────────────────────────────

  private encodeDisplay(encoder: GPUCommandEncoder) {
    const target = this.context.getCurrentTexture();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: target.createView(),
          loadOp: "clear",
          clearValue: BACKGROUND,
          storeOp: "store",
        },
      ],
    });
    const canvas = this.scene.canvas;
    if (this.result && canvas) {
      const scale = this.view.zoom * window.devicePixelRatio;
      const { width, height, toSource, clip } = this.output;
      this.device.queue.writeBuffer(
        this.viewBuffer,
        0,
        new Float32Array([
          target.width,
          target.height,
          width,
          height,
          this.view.cx,
          this.view.cy,
          scale,
          clip ? 1 : 0,
          ...BACKGROUND,
          ...toSource,
          canvas.width,
          canvas.height,
        ]),
      );
      pass.setPipeline(this.displayPipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: this.displayPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.result.view },
            { binding: 1, resource: scale >= NEAREST_ABOVE_SCALE ? this.crispSampler : this.linearSampler },
            { binding: 2, resource: { buffer: this.viewBuffer } },
          ],
        }),
      );
      pass.draw(3);
    }
    pass.end();
  }

  // ── Export ────────────────────────────────────────────────────────────────

  /**
   * Render the current document through the output transform as sRGB 8-bit RGBA
   * (straight alpha), optionally resized to `size` (box-filtered when shrinking).
   */
  async exportRGBA(size?: { width: number; height: number }): Promise<RGBAImage> {
    if (!this.scene.canvas) throw new Error("No image to export.");
    const width = size?.width ?? this.output.width;
    const height = size?.height ?? this.output.height;
    // Resizing scales the output grid: one new pixel covers sx × sy output pixels.
    const sx = this.output.width / width;
    const sy = this.output.height / height;
    const [a, b, c, d, e, f] = this.output.toSource;
    const toSource = [a * sx, b * sx, c * sy, d * sy, e, f];
    const encoder = this.device.createCommandEncoder();
    // Export is always the edited image, even while the original is being shown.
    const showOriginal = this.showOriginal;
    this.showOriginal = false;
    if (showOriginal || this.chainDirty || !this.result) this.encodeScene(encoder);
    this.showOriginal = showOriginal;
    const result = this.result;
    if (!result) throw new Error("Nothing to export.");
    const params = this.device.createBuffer({
      size: 8 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const { taps, level } = downsampleTaps(
      Math.max(Math.hypot(toSource[0], toSource[1]), Math.hypot(toSource[2], toSource[3])),
      result.levels - 1,
    );
    this.device.queue.writeBuffer(params, 0, new Float32Array([...toSource, taps, level]));

    const out = this.device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.outputPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.outputPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: result.view },
          { binding: 1, resource: out.createView() },
          { binding: 2, resource: { buffer: params } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();

    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = this.device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyTextureToBuffer({ texture: out }, { buffer, bytesPerRow }, [width, height]);
    this.device.queue.submit([encoder.finish()]);
    if (showOriginal) {
      this.chainDirty = true; // put the original back on screen
      this.schedule();
    }

    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buffer.getMappedRange());
    const data = new Uint8Array(width * height * 4);
    if (bytesPerRow === width * 4) {
      data.set(mapped);
    } else {
      for (let y = 0; y < height; y++) {
        data.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
      }
    }
    buffer.unmap();
    buffer.destroy();
    params.destroy();
    out.destroy();
    return { data, width, height };
  }

  // ── Copy (src/app/clipboard.ts) ──────────────────────────────────────────

  /**
   * Canvas pixels in `rect` (whole canvas pixels) as sRGB 8-bit RGBA with straight
   * alpha: the composited image (`layers` null), or `layers` composited on their
   * own over transparency, as the canvas draws them. With `region`, alpha is
   * multiplied by the region's antialiased coverage, drawn by the same shader as
   * selection fills. The GPU work is submitted before this first awaits, so the
   * document can change right after the call (a cut) without affecting it.
   */
  async readCanvas(
    layers: readonly Layer[] | null,
    rect: { x: number; y: number; width: number; height: number },
    region: FillRegion | null = null,
  ): Promise<RGBAImage> {
    if (!this.scene.canvas) throw new Error("No image to copy from.");
    const counters = [this.lastOpPasses, this.lastComposites, this.lastEffectPasses] as const;
    const encoder = this.device.createCommandEncoder();
    // Always the edited image, even while the original is shown (as export).
    const showOriginal = this.showOriginal;
    this.showOriginal = false;
    if (showOriginal || this.chainDirty || !this.result) this.encodeScene(encoder);
    const probe: GroupLayer | null = layers && {
      kind: "group",
      id: "clipboard:probe",
      name: "",
      visible: true,
      opacity: 1,
      blend: "normal",
      ops: [],
      effects: [],
      children: layers,
    };
    const source = probe ? this.renderGroup(encoder, probe, false) : this.result;
    const coverageKey = "clipboard:coverage";
    const coverage = region && this.paint.render(encoder, coverageKey, [{ type: "fill", id: coverageKey, mode: "paint", color: "#ffffff", opacity: 1, region }], this.epoch);
    this.showOriginal = showOriginal;
    [this.lastOpPasses, this.lastComposites, this.lastEffectPasses] = counters;
    if (showOriginal) this.chainDirty = true;

    const reads = [source?.view ?? null, coverage].map((view) => view && this.encodeRead(encoder, view, rect));
    this.device.queue.submit([encoder.finish()]);
    if (probe) {
      this.groupCache.get(probe.id)?.result?.texture.destroy();
      this.groupCache.delete(probe.id);
    }
    this.paint.drop(coverageKey);
    this.schedule();

    const [pixels, cover] = await Promise.all(reads.map((r) => r?.read() ?? Promise.resolve(null)));
    const data = pixels ?? new Uint8Array(rect.width * rect.height * 4); // nothing drawn: transparent
    if (region) {
      for (let i = 3; i < data.length; i += 4) data[i] = cover ? Math.round((data[i] * cover[i]) / 255) : 0;
    }
    return { data, width: rect.width, height: rect.height };
  }

  /** Encode a 1:1 read of `rect` from a canvas-space texture; `read` maps it once submitted. */
  private encodeRead(encoder: GPUCommandEncoder, view: GPUTextureView, rect: { x: number; y: number; width: number; height: number }) {
    const { width, height } = rect;
    const params = this.device.createBuffer({ size: 8 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // The output shader at 1:1: one tap at each pixel centre copies it exactly.
    this.device.queue.writeBuffer(params, 0, new Float32Array([1, 0, 0, 1, rect.x, rect.y, 1, 0]));
    const out = this.device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.outputPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.outputPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: out.createView() },
          { binding: 2, resource: { buffer: params } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = this.device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    encoder.copyTextureToBuffer({ texture: out }, { buffer, bytesPerRow }, [width, height]);
    return {
      read: async () => {
        await buffer.mapAsync(GPUMapMode.READ);
        const mapped = new Uint8Array(buffer.getMappedRange());
        const data = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) data.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
        buffer.unmap();
        buffer.destroy();
        params.destroy();
        out.destroy();
        return data;
      },
    };
  }

  // ── Colour sampling (eyedropper) ─────────────────────────────────────────

  /**
   * The output transform last set: what the canvas shows, mapping output → canvas
   * pixels (see OutputTransform.toSource).
   */
  get outputTransform(): OutputTransform {
    return this.output;
  }

  /**
   * The composited colour at canvas pixel (x, y), as sRGB 8-bit RGBA with straight
   * alpha: what the canvas shows there (before the crop clips it). With `radius`,
   * the average over a (2·radius+1)² square, in linear light weighted by alpha,
   * clipped to the canvas. Null outside the canvas.
   *
   * Cheap: one compute pass into a tiny texture, one small copy and map.
   */
  async readPixel(x: number, y: number, radius = 0): Promise<[number, number, number, number] | null> {
    const canvas = this.scene.canvas;
    if (!canvas) return null;
    radius = Math.min(31, Math.max(0, Math.floor(radius))); // at most 63×63, so one row fits in 256 bytes
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return null;
    const x0 = Math.max(0, px - radius);
    const y0 = Math.max(0, py - radius);
    const width = Math.min(canvas.width - 1, px + radius) - x0 + 1;
    const height = Math.min(canvas.height - 1, py + radius) - y0 + 1;

    const encoder = this.device.createCommandEncoder();
    if (this.chainDirty || !this.result) this.encodeScene(encoder);
    const result = this.result;
    if (!result) return null;
    // The output shader at 1:1: one tap at each pixel centre copies it exactly.
    const params = this.device.createBuffer({ size: 8 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(params, 0, new Float32Array([1, 0, 0, 1, x0, y0, 1, 0]));
    const out = this.device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.outputPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.outputPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: result.view },
          { binding: 1, resource: out.createView() },
          { binding: 2, resource: { buffer: params } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    const bytesPerRow = 256;
    const buffer = this.device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyTextureToBuffer({ texture: out }, { buffer, bytesPerRow }, [width, height]);
    this.device.queue.submit([encoder.finish()]);

    await buffer.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(buffer.getMappedRange()).slice();
    buffer.unmap();
    buffer.destroy();
    params.destroy();
    out.destroy();
    if (width === 1 && height === 1) return [bytes[0], bytes[1], bytes[2], bytes[3]];

    const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const toSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
    const sum = [0, 0, 0];
    let alpha = 0;
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const o = j * bytesPerRow + i * 4;
        const a = bytes[o + 3] / 255;
        for (let c = 0; c < 3; c++) sum[c] += toLinear(bytes[o + c] / 255) * a;
        alpha += a;
      }
    }
    const n = width * height;
    const rgb = sum.map((v) => (alpha > 0 ? Math.round(toSrgb(v / alpha) * 255) : 0));
    return [rgb[0], rgb[1], rgb[2], Math.round((alpha / n) * 255)];
  }

  // ── Histogram (levels) ───────────────────────────────────────────────────

  /**
   * A 256-bin luminance histogram (see histogram.ts) of what the op `opUid` of layer
   * `layerId` receives: the layer's pixels (for a group, its composited children)
   * with the layer's earlier ops applied. Null if there's no such layer or op, or
   * nothing to count yet.
   *
   * On demand, not part of a frame: it evaluates a stand-in for the layer (its
   * children come from the cache) and counts a strided sample of at most 1024²
   * pixels, then drops the stand-in's textures.
   */
  async histogram(layerId: string, opUid: string): Promise<Uint32Array | null> {
    const layer = this.scene.canvas ? findLayer(this.scene.root, layerId) : null;
    const index = layer?.ops.findIndex((op) => op.uid === opUid) ?? -1;
    if (!layer || index < 0) return null;
    const probe = { ...layer, id: `histogram:${layer.id}`, ops: layer.ops.slice(0, index) } as Layer;
    // The stand-in's passes aren't the scene's: keep the counters the tests read.
    const counters = [this.lastOpPasses, this.lastComposites, this.lastEffectPasses] as const;
    const encoder = this.device.createCommandEncoder();
    const rendered = this.renderLayer(encoder, probe);
    const counting = rendered && this.histograms.encode(encoder, rendered.view, rendered.width, rendered.height);
    [this.lastOpPasses, this.lastComposites, this.lastEffectPasses] = counters;
    this.device.queue.submit([encoder.finish()]);
    const bins = counting ? await counting.read() : null;
    for (const cache of [this.layerCache, this.groupCache]) {
      cache.get(probe.id)?.result?.texture.destroy();
      cache.delete(probe.id);
    }
    this.paintAdjustCache.get(probe.id)?.result.texture.destroy();
    this.paintAdjustCache.delete(probe.id);
    this.paint.drop(`paint:${probe.id}`);
    return bins;
  }
}
