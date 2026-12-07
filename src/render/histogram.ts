import { COLOR_FNS } from "./shaders";

/** Bins of a histogram: one per 8-bit level. */
export const HISTOGRAM_BINS = 256;
/** At most this many samples per axis: a strided sample is plenty for a histogram. */
const MAX_GRID = 1024;

/**
 * Counts the pixels of a texture by luminance: Rec. 709 weights on the sRGB-encoded
 * colour, rounded to 0–255 (the scale of Levels and Threshold). Fully transparent
 * pixels aren't counted. Each workgroup counts into shared memory, then adds its
 * counts to the global bins, so few threads contend on the same global counter.
 */
const HISTOGRAM_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>, ${HISTOGRAM_BINS}>;
@group(0) @binding(2) var<uniform> grid: vec4u; // sample grid w, h; texture w, h
${COLOR_FNS}
var<workgroup> local: array<atomic<u32>, ${HISTOGRAM_BINS}>;

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32) {
  atomicStore(&local[li], 0u);
  workgroupBarrier();
  if (id.x < grid.x && id.y < grid.y) {
    let p = vec2u((vec2f(id.xy) + 0.5) * vec2f(grid.zw) / vec2f(grid.xy));
    let c = textureLoad(src, min(p, grid.zw - 1u), 0);
    if (c.a > 0.0) {
      let s = clamp(to_srgb(max(c.rgb, vec3f(0.0))), vec3f(0.0), vec3f(1.0));
      let y = dot(s, vec3f(0.2126, 0.7152, 0.0722));
      atomicAdd(&local[u32(round(y * 255.0))], 1u);
    }
  }
  workgroupBarrier();
  let n = atomicLoad(&local[li]);
  if (n > 0u) { atomicAdd(&bins[li], n); }
}
`;

/** The GPU side of `Renderer.histogram`. */
export class Histograms {
  private readonly pipeline: GPUComputePipeline;

  constructor(
    private readonly device: GPUDevice,
    compute: (label: string, code: string) => GPUComputePipeline,
  ) {
    this.pipeline = compute("histogram", HISTOGRAM_SHADER);
  }

  /**
   * Encode counting `view` (level 0, width × height, linear or sRGB-format) into
   * `encoder`. After the encoder is submitted, `read()` resolves with the bins.
   */
  encode(encoder: GPUCommandEncoder, view: GPUTextureView, width: number, height: number) {
    const gw = Math.min(width, MAX_GRID);
    const gh = Math.min(height, MAX_GRID);
    const size = HISTOGRAM_BINS * 4;
    const bins = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readback = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const params = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(params, 0, new Uint32Array([gw, gh, width, height]));
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: { buffer: bins } },
          { binding: 2, resource: { buffer: params } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(gw / 16), Math.ceil(gh / 16));
    pass.end();
    encoder.copyBufferToBuffer(bins, 0, readback, 0, size);
    return {
      read: async (): Promise<Uint32Array> => {
        await readback.mapAsync(GPUMapMode.READ);
        const out = new Uint32Array(readback.getMappedRange().slice(0));
        readback.unmap();
        [bins, readback, params].forEach((b) => b.destroy());
        return out;
      },
    };
  }
}
