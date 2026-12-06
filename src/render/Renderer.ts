import type { OpInstance } from "../doc/document";
import { identityOutput, type OutputTransform } from "../doc/geometry";
import { getOp, opRegistry } from "../ops/registry";
import { MAX_PARAMS } from "../ops/types";
import { DISPLAY_SHADER, IMPORT_SHADER, MIP_SHADER, OUTPUT_SHADER, opShader } from "./shaders";

/**
 * What part of the output (the cropped, rotated image) is on screen.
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

interface WorkTexture {
  texture: GPUTexture;
  level0: GPUTextureView;
  levels: GPUTextureView[];
  all: GPUTextureView;
}

/**
 * The only code that talks to the GPU. Holds the source pixels, evaluates the op
 * stack into a linear float working texture at full source size, and draws it into
 * the canvas through the output transform (crop, rotation, straighten). Export
 * applies the same transform.
 *
 * Work is coalesced to one evaluation per animation frame, and a new evaluation
 * isn't queued until the previous one finishes, so dragging a slider on a huge
 * image can't pile up GPU work.
 */
export class Renderer {
  readonly adapterInfo: string;

  private source: GPUTexture | null = null;
  private work: [WorkTexture, WorkTexture] | null = null;
  private result: WorkTexture | null = null;
  private ops: readonly OpInstance[] = [];
  private view: View = { zoom: 1, cx: 0, cy: 0 };
  private output: OutputTransform = identityOutput(1, 1);

  private chainDirty = false;
  private displayDirty = true;
  private chainBusy = false;
  private frameRequested = false;

  private readonly opLayout: GPUBindGroupLayout;
  private readonly opPipelines = new Map<string, GPUComputePipeline>();
  private readonly importPipeline: GPUComputePipeline;
  private readonly outputPipeline: GPUComputePipeline;
  private readonly mipPipeline: GPURenderPipeline;
  private readonly displayPipeline: GPURenderPipeline;
  private readonly paramBuffers = new Map<string, GPUBuffer>();
  private readonly emptyParams: GPUBuffer;
  private readonly viewBuffer: GPUBuffer;
  private readonly linearSampler: GPUSampler;
  private readonly crispSampler: GPUSampler;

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
      this.opPipelines.set(def.id, compute(`op:${def.id}`, opShader(def), opPipelineLayout));
    }
    this.importPipeline = compute("import", IMPORT_SHADER, opPipelineLayout);
    this.outputPipeline = compute("output", OUTPUT_SHADER, "auto");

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
    this.displayPipeline = render("display", DISPLAY_SHADER, format);

    const uniform = (size: number) =>
      device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.emptyParams = uniform(MAX_PARAMS * 4);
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

  get imageSize(): { width: number; height: number } | null {
    return this.source ? { width: this.source.width, height: this.source.height } : null;
  }

  /** Size of what's displayed and exported: the source after the output transform. */
  get outputSize(): { width: number; height: number } | null {
    return this.source ? { width: this.output.width, height: this.output.height } : null;
  }

  setImage(bitmap: ImageBitmap) {
    const { width, height } = bitmap;
    const max = this.device.limits.maxTextureDimension2D;
    if (width > max || height > max) {
      throw new Error(`Image is ${width}×${height}; this GPU supports up to ${max}px per side.`);
    }
    this.source?.destroy();
    this.work?.forEach((w) => w.texture.destroy());

    this.source = this.device.createTexture({
      label: "source",
      size: [width, height],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: this.source }, [
      width,
      height,
    ]);
    this.work = [this.createWorkTexture(width, height, "A"), this.createWorkTexture(width, height, "B")];
    this.result = null;
    this.output = identityOutput(width, height);
    this.chainDirty = true;
    this.schedule();
  }

  /** Crop/rotation applied after the op chain, for both display and export. */
  setOutput(output: OutputTransform) {
    this.output = output;
    this.displayDirty = true;
    this.schedule();
  }

  setOps(ops: readonly OpInstance[]) {
    if (ops === this.ops) return;
    this.ops = ops;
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
    if (this.chainDirty && !this.chainBusy && this.source) {
      this.encodeChain(encoder);
      ranChain = true;
    }
    if (this.displayDirty || ranChain) {
      this.encodeDisplay(encoder);
      this.displayDirty = false;
    }
    this.device.queue.submit([encoder.finish()]);
    if (ranChain) {
      this.chainBusy = true;
      this.device.queue.onSubmittedWorkDone().then(() => {
        this.chainBusy = false;
        if (this.chainDirty) this.schedule();
      });
    }
  }

  /** Evaluate the op stack now and resolve when the GPU has finished. Returns elapsed ms. */
  async flush(): Promise<number> {
    const t0 = performance.now();
    const encoder = this.device.createCommandEncoder();
    if (this.source) this.encodeChain(encoder);
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    this.displayDirty = true;
    this.schedule();
    return performance.now() - t0;
  }

  // ── GPU passes ────────────────────────────────────────────────────────────

  private createWorkTexture(width: number, height: number, label: string): WorkTexture {
    const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const texture = this.device.createTexture({
      label: `work ${label}`,
      size: [width, height],
      format: WORK_FORMAT,
      mipLevelCount,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC,
    });
    const levels = Array.from({ length: mipLevelCount }, (_, i) =>
      texture.createView({ baseMipLevel: i, mipLevelCount: 1 }),
    );
    return { texture, level0: levels[0], levels, all: texture.createView() };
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
    const values = new Float32Array(MAX_PARAMS);
    getOp(op.opId).params.forEach((p, i) => (values[i] = op.params[p.key] ?? p.default));
    this.device.queue.writeBuffer(buffer, 0, values);
    return buffer;
  }

  private dispatch(
    encoder: GPUCommandEncoder,
    pipeline: GPUComputePipeline,
    src: GPUTextureView,
    params: GPUBuffer,
    dst: GPUTextureView,
    width: number,
    height: number,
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
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
  }

  private encodeChain(encoder: GPUCommandEncoder) {
    if (!this.source || !this.work) return;
    const { width, height } = this.source;
    let [cur, next] = this.work;
    this.dispatch(
      encoder,
      this.importPipeline,
      this.source.createView(),
      this.emptyParams,
      cur.level0,
      width,
      height,
    );
    for (const op of this.ops) {
      if (!op.enabled) continue;
      const pipeline = this.opPipelines.get(op.opId);
      if (!pipeline) continue;
      this.dispatch(encoder, pipeline, cur.level0, this.paramBuffer(op), next.level0, width, height);
      [cur, next] = [next, cur];
    }
    this.generateMips(encoder, cur);
    this.result = cur;
    this.chainDirty = false;
  }

  private generateMips(encoder: GPUCommandEncoder, work: WorkTexture) {
    for (let i = 1; i < work.levels.length; i++) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: work.levels[i], loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(this.mipPipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: this.mipPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: work.levels[i - 1] },
            { binding: 1, resource: this.linearSampler },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
    }
  }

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
    if (this.result && this.source) {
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
          this.source.width,
          this.source.height,
        ]),
      );
      pass.setPipeline(this.displayPipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: this.displayPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.result.all },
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
   * Render the current document through the output transform as sRGB 8-bit RGBA,
   * optionally resized to `size` (box-filtered when shrinking).
   */
  async exportRGBA(size?: { width: number; height: number }): Promise<RGBAImage> {
    if (!this.source) throw new Error("No image to export.");
    const width = size?.width ?? this.output.width;
    const height = size?.height ?? this.output.height;
    // Resizing scales the output grid: one new pixel covers sx × sy output pixels.
    const sx = this.output.width / width;
    const sy = this.output.height / height;
    const [a, b, c, d, e, f] = this.output.toSource;
    const toSource = [a * sx, b * sx, c * sy, d * sy, e, f];
    const encoder = this.device.createCommandEncoder();
    if (this.chainDirty || !this.result) this.encodeChain(encoder);
    const result = this.result!;
    const params = this.device.createBuffer({
      size: 8 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const { taps, level } = downsampleTaps(
      Math.max(Math.hypot(toSource[0], toSource[1]), Math.hypot(toSource[2], toSource[3])),
      result.levels.length - 1,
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
          { binding: 0, resource: result.all },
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
}
