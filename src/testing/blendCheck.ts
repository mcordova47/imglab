import type { RGBAImage } from "../render/Renderer";
import { compositeRef, type RGB } from "./blendReference";

/** The same tolerance as the golden comparison (GOLDEN_TOLERANCE in lib.rs), in 8-bit steps. */
const TOLERANCE = 2;
/** Half an 8-bit step: how far the GPU's float round trip may move an input. */
const NUDGE = 0.5 / 255;

export interface BlendCheckResult {
  /** Pixels (channels) farther than TOLERANCE from the reference. */
  failures: number;
  maxDiff: number;
  /**
   * Channels that only match once the inputs are nudged by up to half a step:
   * near a threshold (Hard Mix, Color Dodge at white…) or where a mode divides by
   * a small value (Color Burn/Dodge, Divide, Hue of a near-grey layer), the GPU's
   * float round trip of the 8-bit inputs moves the result by more than a step.
   */
  edges: number;
  firstFailure?: string;
}

/**
 * Compare a GPU blend result (the layer `layer` blended with `mode` over the
 * backdrop `backdrop`, both 8-bit sRGB, the same size, layer placed 1:1) with the
 * CPU reference, pixel by pixel.
 */
export function checkBlend(mode: string, backdrop: RGBAImage, layer: ImageData, gpu: RGBAImage): BlendCheckResult {
  const result: BlendCheckResult = { failures: 0, maxDiff: 0, edges: 0 };
  const { width, height } = gpu;
  const to8 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  for (let i = 0; i < width * height * 4; i += 4) {
    const b: RGB = [backdrop.data[i] / 255, backdrop.data[i + 1] / 255, backdrop.data[i + 2] / 255];
    const s: RGB = [layer.data[i] / 255, layer.data[i + 1] / 255, layer.data[i + 2] / 255];
    const ab = backdrop.data[i + 3] / 255;
    const as = layer.data[i + 3] / 255;
    const want = compositeRef(mode, b, ab, s, as).rgb;
    for (let c = 0; c < 3; c++) {
      const got = gpu.data[i + c];
      const diff = Math.abs(to8(want[c]) - got);
      if (diff <= TOLERANCE) {
        result.maxDiff = Math.max(result.maxDiff, diff);
        continue;
      }
      if (nudgedMatch(mode, b, ab, s, as, c, got)) {
        result.edges++;
        continue;
      }
      result.failures++;
      result.maxDiff = Math.max(result.maxDiff, diff);
      if (!result.firstFailure) {
        const p = i / 4;
        result.firstFailure =
          `(${p % width}, ${Math.floor(p / width)}) channel ${c}: backdrop ${fmt(b)} layer ${fmt(s)} ` +
          `→ GPU ${got}, CPU ${to8(want[c])}`;
      }
    }
  }
  return result;

  /**
   * True if `got` is within the range the reference gives when each input channel
   * moves by up to half a step (every combination of -, 0, + per channel).
   */
  function nudgedMatch(m: string, b: RGB, ab: number, s: RGB, as: number, c: number, got: number): boolean {
    let lo = 255;
    let hi = 0;
    const steps = [-NUDGE, 0, NUDGE];
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    for (let k = 0; k < 729; k++) {
      const d = [0, 1, 2, 3, 4, 5].map((j) => steps[Math.floor(k / 3 ** j) % 3]);
      const nb: RGB = [clamp(b[0] + d[0]), clamp(b[1] + d[1]), clamp(b[2] + d[2])];
      const ns: RGB = [clamp(s[0] + d[3]), clamp(s[1] + d[4]), clamp(s[2] + d[5])];
      const v = to8(compositeRef(m, nb, ab, ns, as).rgb[c]);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    return got >= lo - TOLERANCE && got <= hi + TOLERANCE;
  }
}

const fmt = (c: RGB) => `(${c.map((v) => Math.round(v * 255)).join(",")})`;
