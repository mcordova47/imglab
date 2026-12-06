/**
 * An op is a non-destructive adjustment or filter: one file in src/ops/ named `*.op.ts`
 * that default-exports `defineOp({...})`. The registry picks it up automatically and the
 * UI builds its controls from `params`. Nothing else needs to change to add an op.
 *
 * With every param at its default, an op must leave the image unchanged: the
 * renderer skips such ops entirely (compared with `paramEquals`), so a value just
 * off the default must look continuous with "off".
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
 *   out_size() -> vec2i               output dimensions (same as size() unless scaled)
 *   to_srgb(c: vec3f) / to_linear(c)  convert between linear and sRGB-encoded
 *   luma(c: vec3f) -> f32             Rec. 709 luminance of a linear color
 *   p_<key>() -> f32                  current value of each numeric param
 *   curve(c: vec3f) -> vec3f          the op's curve param (per-channel, then master),
 *                                     on values in 0..1; identity if it has none
 *
 * Multi-pass ops (e.g. a separable blur) give `passes` instead of `wgsl`. Each pass
 * is its own shader with its own `apply`, and reads (via `load`) the previous pass's
 * output; the first pass reads the op's input. A pass can run at reduced resolution
 * with `scale`, so big-radius filters can work on a downsampled copy. The last pass
 * that runs always writes the full-size output. Every pass sees the same params
 * and the same `curve()`.
 */
import type { CurvesValue } from "./spline";

/** A numeric param, shown as a slider. `kind` may be omitted. */
export interface NumberParamDef {
  kind?: "number";
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step?: number;
}

/**
 * Tone curves (master, red, green, blue), shown as a curve editor. The renderer bakes
 * the value into a lookup texture that the shader reads with `curve()`. One per op.
 */
export interface CurveParamDef {
  kind: "curve";
  key: string;
  label: string;
  default: CurvesValue;
}

export type ParamDef = NumberParamDef | CurveParamDef;
export type ParamValue = number | CurvesValue;

/** Value equality for param values (curves are compared point by point). */
export function paramEquals(a: ParamValue, b: ParamValue): boolean {
  return deepEqual(a, b);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export const isCurveParam = (p: ParamDef): p is CurveParamDef => p.kind === "curve";

/** The numeric params, in uniform-slot order. */
export const numberParams = (def: OpDef): NumberParamDef[] =>
  def.params.filter((p): p is NumberParamDef => !isCurveParam(p));

export interface OpPass {
  wgsl: string;
  /**
   * Divides the op's image size for this pass's output: `ceil(size / scale)`.
   * Must be a whole number ≥ 1; default 1. Ignored on the last pass that runs.
   */
  scale?: (params: Readonly<Record<string, ParamValue>>) => number;
  /** Skip this pass for these params (e.g. a resampling step that isn't needed). */
  skip?: (params: Readonly<Record<string, ParamValue>>) => boolean;
}

export interface OpDef {
  id: string;
  name: string;
  params: ParamDef[];
  /** Single-pass shader. Give either this or `passes`. */
  wgsl?: string;
  /** Multi-pass shaders, run in order. Give either this or `wgsl`. */
  passes?: OpPass[];
  /**
   * Extra golden-image test cases, by name (e.g. `{ subtle: { amount: 15 } }`).
   * Every param's min and max are always tested; add cases here for anything
   * else worth pinning down. Run `npm run test:golden`.
   */
  tests?: Record<string, Record<string, ParamValue>>;
}

/** Up to 16 numeric params per op (they're packed into one 64-byte uniform). */
export const MAX_PARAMS = 16;

export function defineOp(def: OpDef): OpDef {
  if (numberParams(def).length > MAX_PARAMS) {
    throw new Error(`op ${def.id}: at most ${MAX_PARAMS} numeric params`);
  }
  if ((def.wgsl === undefined) === (def.passes === undefined) || def.passes?.length === 0) {
    throw new Error(`op ${def.id}: give either \`wgsl\` or a non-empty \`passes\``);
  }
  if (def.params.filter(isCurveParam).length > 1) {
    throw new Error(`op ${def.id}: at most one curve param`);
  }
  for (const p of def.params) {
    if (!/^[a-z][a-z0-9_]*$/.test(p.key)) {
      throw new Error(`op ${def.id}: param key "${p.key}" must be snake_case`);
    }
  }
  return def;
}

/** An op's passes; a single-pass op is one pass at full size. */
export function opPasses(def: OpDef): OpPass[] {
  return def.passes ?? [{ wgsl: def.wgsl! }];
}
