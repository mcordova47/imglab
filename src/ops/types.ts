/**
 * An op is a non-destructive adjustment or filter: one file in src/ops/ named `*.op.ts`
 * that default-exports `defineOp({...})`. The registry picks it up automatically and the
 * UI builds its controls from `params`. Nothing else needs to change to add an op.
 *
 * The `wgsl` field must define:
 *
 *     fn apply(px: vec2i) -> vec4f
 *
 * which returns the output pixel at integer coordinate `px`. Pixels are linear-light,
 * straight (non-premultiplied) RGBA as f32. Available helpers (see shaders.ts PRELUDE):
 *
 *   load(px: vec2i) -> vec4f          read input pixel (clamped to the edges)
 *   size() -> vec2i                   input dimensions
 *   to_srgb(c: vec3f) / to_linear(c)  convert between linear and sRGB-encoded
 *   luma(c: vec3f) -> f32             Rec. 709 luminance of a linear color
 *   p_<key>() -> f32                  current value of each declared param
 */
export interface ParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step?: number;
}

export interface OpDef {
  id: string;
  name: string;
  params: ParamDef[];
  wgsl: string;
  /**
   * Extra golden-image test cases, by name (e.g. `{ subtle: { amount: 15 } }`).
   * Every param's min and max are always tested; add cases here for anything
   * else worth pinning down. Run `npm run test:golden`.
   */
  tests?: Record<string, Record<string, number>>;
}

/** Up to 16 params per op (they're packed into one 64-byte uniform). */
export const MAX_PARAMS = 16;

export function defineOp(def: OpDef): OpDef {
  if (def.params.length > MAX_PARAMS) {
    throw new Error(`op ${def.id}: at most ${MAX_PARAMS} params`);
  }
  for (const p of def.params) {
    if (!/^[a-z][a-z0-9_]*$/.test(p.key)) {
      throw new Error(`op ${def.id}: param key "${p.key}" must be snake_case`);
    }
  }
  return def;
}
