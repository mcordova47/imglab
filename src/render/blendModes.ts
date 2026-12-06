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
 * documents: never rename one.
 */
export interface BlendModeDef {
  id: string;
  name: string;
  wgsl: string;
  helpers?: string;
}

export const BLEND_MODES: readonly BlendModeDef[] = [
  { id: "normal", name: "Normal", wgsl: "s" },
  { id: "multiply", name: "Multiply", wgsl: "b * s" },
  { id: "screen", name: "Screen", wgsl: "b + s - b * s" },
];

export const blendModeIndex = (id: string): number => Math.max(0, BLEND_MODES.findIndex((m) => m.id === id));

/** WGSL: `fn blend_fn(b: vec3f, s: vec3f, mode: i32) -> vec3f` over every mode. */
export function blendFnWgsl(): string {
  const helpers = BLEND_MODES.map((m) => m.helpers ?? "").join("\n");
  const cases = BLEND_MODES.map((m, i) => `    case ${i}: { return ${m.wgsl}; }`).join("\n");
  return `${helpers}
fn blend_fn(b: vec3f, s: vec3f, mode: i32) -> vec3f {
  switch mode {
${cases}
    default: { return s; }
  }
}`;
}
