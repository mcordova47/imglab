/**
 * An independent CPU implementation of every blend mode, written from the W3C
 * Compositing and Blending spec (and Photoshop's definitions for the modes the
 * spec lacks), deliberately not sharing code with the WGSL in
 * src/render/blendModes.ts. The golden run renders each mode on the GPU and checks
 * it against this; blendReference.test.ts checks this against known values.
 *
 * Colours are sRGB-encoded, 0..1.
 */
export type RGB = [number, number, number];

type Channel = (b: number, s: number) => number;

const multiply: Channel = (b, s) => b * s;
const screen: Channel = (b, s) => b + s - b * s;
const hardLight: Channel = (b, s) => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));
const colorDodge: Channel = (b, s) => {
  if (b === 0) return 0;
  if (s >= 1) return 1;
  return Math.min(1, b / (1 - s));
};
const colorBurn: Channel = (b, s) => {
  if (b === 1) return 1;
  if (s <= 0) return 0;
  return 1 - Math.min(1, (1 - b) / s);
};
const softLight: Channel = (b, s) => {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return b + (2 * s - 1) * (d - b);
};

const SEPARABLE: Record<string, Channel> = {
  normal: (_b, s) => s,
  darken: Math.min,
  multiply,
  "color-burn": colorBurn,
  "linear-burn": (b, s) => Math.max(0, b + s - 1),
  lighten: Math.max,
  screen,
  "color-dodge": colorDodge,
  "linear-dodge": (b, s) => Math.min(1, b + s),
  overlay: (b, s) => hardLight(s, b),
  "soft-light": softLight,
  "hard-light": hardLight,
  "vivid-light": (b, s) => (s <= 0.5 ? colorBurn(b, 2 * s) : colorDodge(b, 2 * s - 1)),
  "linear-light": (b, s) => Math.min(1, Math.max(0, b + 2 * s - 1)),
  "pin-light": (b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  "hard-mix": (b, s) => (b + s >= 1 ? 1 : 0),
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
  subtract: (b, s) => Math.max(0, b - s),
  divide: (b, s) => (s === 0 ? (b === 0 ? 0 : 1) : Math.min(1, b / s)),
};

// ── Non-separable (W3C, literally) ──────────────────────────────────────────

const lum = ([r, g, b]: RGB) => 0.3 * r + 0.59 * g + 0.11 * b;

function clipColor(c: RGB): RGB {
  const l = lum(c);
  const n = Math.min(...c);
  const x = Math.max(...c);
  let out = c;
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as RGB;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as RGB;
  return out;
}

function setLum(c: RGB, l: number): RGB {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}

const sat = (c: RGB) => Math.max(...c) - Math.min(...c);

function setSat(c: RGB, s: number): RGB {
  // Sort channel indices by value: max, mid, min.
  const [iMin, iMid, iMax] = [0, 1, 2].sort((a, b) => c[a] - c[b]);
  const out: RGB = [0, 0, 0];
  if (c[iMax] > c[iMin]) {
    out[iMid] = ((c[iMid] - c[iMin]) * s) / (c[iMax] - c[iMin]);
    out[iMax] = s;
  }
  out[iMin] = 0;
  return out;
}

const NON_SEPARABLE: Record<string, (b: RGB, s: RGB) => RGB> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
};

export const REFERENCE_MODE_IDS = [...Object.keys(SEPARABLE), ...Object.keys(NON_SEPARABLE)];

/** B(cb, cs) for a mode id. */
export function blendRef(mode: string, b: RGB, s: RGB): RGB {
  const ns = NON_SEPARABLE[mode];
  if (ns) return ns(b, s);
  const f = SEPARABLE[mode];
  if (!f) throw new Error(`no reference for blend mode ${mode}`);
  return [f(b[0], s[0]), f(b[1], s[1]), f(b[2], s[2])];
}

/**
 * W3C source-over with blending, straight alpha: the layer colour `s` (alpha
 * `as`) over the backdrop `b` (alpha `ab`). Returns colour and alpha.
 */
export function compositeRef(mode: string, b: RGB, ab: number, s: RGB, as: number): { rgb: RGB; a: number } {
  if (as <= 0) return { rgb: b, a: ab };
  const blended = blendRef(mode, b, s);
  const ao = as + ab * (1 - as);
  const rgb = [0, 1, 2].map((i) => {
    const mixed = (1 - ab) * s[i] + ab * blended[i];
    return (as * mixed + ab * (1 - as) * b[i]) / ao;
  }) as RGB;
  return { rgb, a: ao };
}
