/**
 * Blend modes, as one table. To add a mode, append an entry: `wgsl` is an
 * expression of `b` (the backdrop colour) and `s` (the layer's colour), both
 * vec3f, sRGB-encoded in 0..1, giving the blended colour. Use `helpers` for any
 * functions the expression needs (non-separable modes such as Color or
 * Luminosity). The compositor (shaders.ts COMPOSITE_SHADER) handles alpha,
 * opacity and coverage around the blend, following the W3C compositing model.
 *
 * Blending happens in sRGB-encoded space, as in Photoshop and Affinity's default,
 * so Multiply, Screen, Overlay… look the way people expect. The id is stored in
 * documents: never rename one. The position in the table is only the shader's
 * mode number at run time, so entries can be reordered.
 *
 * Formulas follow the W3C Compositing and Blending spec where it defines the mode,
 * and Photoshop's definitions otherwise (Linear Burn/Dodge, Vivid/Linear/Pin
 * Light, Hard Mix, Subtract, Divide). Divisions are guarded so no mode can produce
 * NaN or Inf. src/testing/blendReference.ts is an independent CPU version that the
 * golden run checks the GPU results against.
 */
export type BlendGroup = "normal" | "darken" | "lighten" | "contrast" | "inversion" | "component";

export interface BlendModeDef {
  id: string;
  name: string;
  /** The section of the Blend menu it's listed in. */
  group: BlendGroup;
  wgsl: string;
  helpers?: string;
}

/** Menu sections, in order. "normal" is listed on its own, without a heading. */
export const BLEND_GROUPS: readonly { id: BlendGroup; label: string }[] = [
  { id: "normal", label: "" },
  { id: "darken", label: "Darken" },
  { id: "lighten", label: "Lighten" },
  { id: "contrast", label: "Contrast" },
  { id: "inversion", label: "Inversion" },
  { id: "component", label: "Component" },
];

/** Helpers several modes share. BLEND_EPS keeps every division finite. */
const SHARED_HELPERS = /* wgsl */ `
const BLEND_EPS: f32 = 1e-5;
fn blend_multiply(b: vec3f, s: vec3f) -> vec3f { return b * s; }
fn blend_screen(b: vec3f, s: vec3f) -> vec3f { return b + s - b * s; }
fn blend_hard_light(b: vec3f, s: vec3f) -> vec3f {
  return select(blend_screen(b, 2.0 * s - 1.0), blend_multiply(b, 2.0 * s), s <= vec3f(0.5));
}
// W3C: 0 if b is 0; else 1 if s is 1; else min(1, b / (1 - s)).
fn blend_color_dodge(b: vec3f, s: vec3f) -> vec3f {
  let d = min(vec3f(1.0), b / max(1.0 - s, vec3f(BLEND_EPS)));
  return select(select(d, vec3f(1.0), s >= vec3f(1.0 - BLEND_EPS)), vec3f(0.0), b <= vec3f(BLEND_EPS));
}
// W3C: 1 if b is 1; else 0 if s is 0; else 1 - min(1, (1 - b) / s).
fn blend_color_burn(b: vec3f, s: vec3f) -> vec3f {
  let d = 1.0 - min(vec3f(1.0), (1.0 - b) / max(s, vec3f(BLEND_EPS)));
  return select(select(d, vec3f(0.0), s <= vec3f(BLEND_EPS)), vec3f(1.0), b >= vec3f(1.0 - BLEND_EPS));
}
`;

/** W3C non-separable helpers: Lum, ClipColor, SetLum, Sat, SetSat. */
const COMPONENT_HELPERS = /* wgsl */ `
fn blend_lum(c: vec3f) -> f32 { return dot(c, vec3f(0.3, 0.59, 0.11)); }
fn blend_clip_color(c: vec3f) -> vec3f {
  let l = blend_lum(c);
  let n = min(c.r, min(c.g, c.b));
  let x = max(c.r, max(c.g, c.b));
  var o = c;
  if (n < 0.0) { o = l + (o - l) * l / max(l - n, BLEND_EPS); }
  if (x > 1.0) { o = l + (o - l) * (1.0 - l) / max(x - l, BLEND_EPS); }
  return clamp(o, vec3f(0.0), vec3f(1.0));
}
fn blend_set_lum(c: vec3f, l: f32) -> vec3f { return blend_clip_color(c + (l - blend_lum(c))); }
fn blend_sat(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
// The max becomes s, the min 0, the mid scales between: W3C's sort-based SetSat.
fn blend_set_sat(c: vec3f, s: f32) -> vec3f {
  let n = min(c.r, min(c.g, c.b));
  let x = max(c.r, max(c.g, c.b));
  if (x - n <= 0.0) { return vec3f(0.0); }
  return (c - n) * s / (x - n);
}
`;

const SOFT_LIGHT = /* wgsl */ `
fn blend_soft_light(b: vec3f, s: vec3f) -> vec3f {
  let d = select(sqrt(max(b, vec3f(0.0))), ((16.0 * b - 12.0) * b + 4.0) * b, b <= vec3f(0.25));
  return select(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), s <= vec3f(0.5));
}
`;

const V0 = "vec3f(0.0)";
const V1 = "vec3f(1.0)";

export const BLEND_MODES: readonly BlendModeDef[] = [
  { id: "normal", name: "Normal", group: "normal", wgsl: "s" },

  { id: "darken", name: "Darken", group: "darken", wgsl: "min(b, s)" },
  { id: "multiply", name: "Multiply", group: "darken", wgsl: "blend_multiply(b, s)" },
  { id: "color-burn", name: "Color Burn", group: "darken", wgsl: "blend_color_burn(b, s)" },
  { id: "linear-burn", name: "Linear Burn", group: "darken", wgsl: `max(${V0}, b + s - 1.0)` },

  { id: "lighten", name: "Lighten", group: "lighten", wgsl: "max(b, s)" },
  { id: "screen", name: "Screen", group: "lighten", wgsl: "blend_screen(b, s)" },
  { id: "color-dodge", name: "Color Dodge", group: "lighten", wgsl: "blend_color_dodge(b, s)" },
  { id: "linear-dodge", name: "Linear Dodge (Add)", group: "lighten", wgsl: `min(${V1}, b + s)` },

  { id: "overlay", name: "Overlay", group: "contrast", wgsl: "blend_hard_light(s, b)" },
  { id: "soft-light", name: "Soft Light", group: "contrast", wgsl: "blend_soft_light(b, s)", helpers: SOFT_LIGHT },
  { id: "hard-light", name: "Hard Light", group: "contrast", wgsl: "blend_hard_light(b, s)" },
  {
    id: "vivid-light",
    name: "Vivid Light",
    group: "contrast",
    wgsl: "select(blend_color_dodge(b, 2.0 * s - 1.0), blend_color_burn(b, 2.0 * s), s <= vec3f(0.5))",
  },
  { id: "linear-light", name: "Linear Light", group: "contrast", wgsl: `clamp(b + 2.0 * s - 1.0, ${V0}, ${V1})` },
  {
    id: "pin-light",
    name: "Pin Light",
    group: "contrast",
    wgsl: "select(max(b, 2.0 * s - 1.0), min(b, 2.0 * s), s <= vec3f(0.5))",
  },
  { id: "hard-mix", name: "Hard Mix", group: "contrast", wgsl: `select(${V0}, ${V1}, b + s >= ${V1})` },

  { id: "difference", name: "Difference", group: "inversion", wgsl: "abs(b - s)" },
  { id: "exclusion", name: "Exclusion", group: "inversion", wgsl: "b + s - 2.0 * b * s" },
  { id: "subtract", name: "Subtract", group: "inversion", wgsl: `max(${V0}, b - s)` },
  {
    id: "divide",
    name: "Divide",
    group: "inversion",
    // b / s, capped at 1. Dividing by black gives white, except black stays black.
    wgsl:
      `select(min(${V1}, b / max(s, vec3f(BLEND_EPS))), ` +
      `select(${V1}, ${V0}, b <= vec3f(BLEND_EPS)), s <= vec3f(BLEND_EPS))`,
  },

  {
    id: "hue",
    name: "Hue",
    group: "component",
    wgsl: "blend_set_lum(blend_set_sat(s, blend_sat(b)), blend_lum(b))",
    helpers: COMPONENT_HELPERS,
  },
  {
    id: "saturation",
    name: "Saturation",
    group: "component",
    wgsl: "blend_set_lum(blend_set_sat(b, blend_sat(s)), blend_lum(b))",
  },
  { id: "color", name: "Color", group: "component", wgsl: "blend_set_lum(s, blend_lum(b))" },
  { id: "luminosity", name: "Luminosity", group: "component", wgsl: "blend_set_lum(b, blend_lum(s))" },
];

export const blendModeIndex = (id: string): number => Math.max(0, BLEND_MODES.findIndex((m) => m.id === id));

/** WGSL: `fn blend_fn(b: vec3f, s: vec3f, mode: i32) -> vec3f` over every mode. */
export function blendFnWgsl(): string {
  const helpers = BLEND_MODES.map((m) => m.helpers ?? "").join("\n");
  const cases = BLEND_MODES.map((m, i) => `    case ${i}: { return ${m.wgsl}; }`).join("\n");
  return `${SHARED_HELPERS}
${helpers}
fn blend_fn(b: vec3f, s: vec3f, mode: i32) -> vec3f {
  switch mode {
${cases}
    default: { return s; }
  }
}`;
}
