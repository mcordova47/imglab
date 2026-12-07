/**
 * A layer effect (drop shadow, glows, inner shadow, overlays…): one file in
 * src/effects/ named `*.effect.ts` that default-exports `defineEffect({...})`. The
 * registry picks it up, the sidebar's Effects section lists it and builds its
 * controls from `params`, and the renderer draws it. Nothing else needs to change.
 *
 * Every effect is drawn the same way, as an "alpha-derived fill" in canvas space
 * (so it can reach beyond the layer, and its angle stays put when the layer
 * rotates):
 *
 *   1. the layer's pixels are placed on a canvas-size texture: that is its shape
 *   2. the shape's alpha is blurred (`blur`, a Gaussian sigma in canvas px)
 *   3. optionally inverted (`invert`: for inner shadows and glows)
 *   4. spread (`spread`, 0..1): pushes the soft edge out, up to a hard edge at 1
 *   5. moved by `offset` (canvas px)
 *   6. filled with `color` (or a `gradient` across the layer's bounds), at the
 *      effect's opacity, with the effect's blend mode
 *
 * Where it goes depends on `placement`:
 *   - "behind": composited into the parent group before the layer (drop shadow,
 *     outer glow), so a Multiply shadow darkens what is underneath.
 *   - "inside": clipped to the layer's alpha and combined with the layer's own
 *     pixels before the layer is composited with its own opacity and blend (inner
 *     shadow, inner glow, colour overlay).
 *   - "above": composited into the parent right after the layer, with the
 *     effect's own blend and opacity (times the layer's opacity), like "behind"
 *     but on top: an outline that overlaps the layer's pixels (Center, Inside).
 *     Unlike "inside" it isn't clipped to the layer, and the layer's blend mode
 *     doesn't apply to it.
 *
 * Stacking: behind effects (drop shadow lowest), then the layer with its inside
 * effects, then above effects. An effect whose placement depends on its params
 * (the outline: Outside sits behind, Center and Inside above) gives
 * `placementFor`; `placement` is then its default.
 *
 * An effect is a parameter preset of that pipeline: `fill` maps its params to an
 * `AlphaFill`. Effects that need a different shape (an outline needs a distance
 * transform rather than a blur) add a new `shape` kind here and a generator in the
 * renderer (see `Renderer.encodeShape`); everything after the shape is shared.
 */
import type { BlendMode } from "../doc/layers";

export type Placement = "behind" | "inside" | "above";

/** The two ends of a gradient: sRGB hex colours and their opacities (0..1). */
export interface GradientStops {
  from: string;
  fromOpacity: number;
  to: string;
  toOpacity: number;
}

/** Param values: numbers, strings (colours as sRGB hex like "#000000", choices), or gradient stops. */
export type EffectParamValue = number | string | GradientStops;
export type EffectParams = Readonly<Record<string, EffectParamValue>>;

/** A slider with a number field. `unit` is shown after the value ("px", "%", "°"). */
export interface EffectNumberParam {
  kind: "number";
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step?: number;
  unit?: string;
}

/** An angle in degrees (0 = right, counter-clockwise, as in Photoshop), shown as a small dial. */
export interface EffectAngleParam {
  kind: "angle";
  key: string;
  label: string;
  default: number;
}

export interface EffectColorParam {
  kind: "color";
  key: string;
  label: string;
  default: string;
}

/** One of a few named options (stored as the option's `value`), shown as a segmented control. */
export interface EffectChoiceParam {
  kind: "choice";
  key: string;
  label: string;
  options: readonly { value: string; label: string }[];
  default: string;
}

/** Two colours with their opacities, shown as two swatches around a preview bar. */
export interface EffectGradientParam {
  kind: "gradient";
  key: string;
  label: string;
  default: GradientStops;
}

export type EffectParamDef = EffectNumberParam | EffectAngleParam | EffectColorParam | EffectChoiceParam | EffectGradientParam;

/** How the shape is made from the layer (see the top of this file). */
export type ShapeSpec =
  | {
      kind: "blur";
      /** Gaussian sigma in canvas pixels (0 = the hard shape). */
      sigma: number;
    }
  | {
      kind: "distance";
      /**
       * The band, as signed distances from the edge in canvas px (negative
       * inside the shape): covered where inner ≤ d ≤ outer.
       */
      inner: number;
      outer: number;
    };

/** The generic pipeline's inputs (see the top of this file). */
export interface AlphaFill {
  shape: ShapeSpec;
  invert: boolean;
  /** 0..1 */
  spread: number;
  /** Canvas pixels. */
  offset: { x: number; y: number };
  /** sRGB hex. */
  color: string;
  /** Fill with this instead of `color` (overlays). */
  gradient?: GradientFill;
}

/**
 * A two-stop gradient laid across the layer's bounds in canvas space (as
 * Photoshop's "Align with layer"): an image layer's placed rectangle, a text
 * layer's raster, a group's children together. Interpolated in sRGB, like the text
 * fill.
 */
export interface GradientFill {
  stops: GradientStops;
  /**
   * "linear": `from` to `to` along `angle` (degrees, 0 = left to right,
   * counter-clockwise as in Photoshop, so 90 runs bottom to top), spanning the
   * bounds. "radial": `from` at the bounds' centre to `to` at their corners.
   */
  style: "linear" | "radial";
  angle: number;
  /** 1 = spans the bounds exactly. */
  scale: number;
}

export interface EffectDef {
  /** Stored in documents: never rename one. */
  kind: string;
  name: string;
  placement: Placement;
  /** Where an effect of these params goes, if that depends on them (default `placement`). */
  placementFor?: (params: EffectParams) => Placement;
  /**
   * Stacking within a placement, low first (drawn first): as in Photoshop, the
   * order is fixed. Photoshop's, bottom to top: behind, drop shadow (0) then outer
   * glow (10); inside, the colour/gradient/pattern overlays (below 20), inner glow
   * (20), inner shadow (30), then anything above those (40 and up).
   */
  order: number;
  /**
   * Position in the Effects section's list, low first, as in Affinity: drop shadow
   * 10, inner shadow 20, outer glow 30, inner glow 40. Kinds without one follow,
   * behind first, then by `order`.
   */
  listOrder?: number;
  /** Starting opacity (0..1) and blend mode of a new effect of this kind. */
  opacity: number;
  blend: BlendMode;
  params: EffectParamDef[];
  fill: (params: EffectParams) => AlphaFill;
}

export function defineEffect(def: EffectDef): EffectDef {
  for (const p of def.params) {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(p.key)) throw new Error(`effect ${def.kind}: bad param key "${p.key}"`);
  }
  return def;
}

/** Where an effect with these params is drawn. */
export function placementOf(def: EffectDef, params: EffectParams): Placement {
  return def.placementFor?.(params) ?? def.placement;
}

/** A param's value on an effect, falling back to its default. */
export function paramValue<T extends EffectParamValue>(params: EffectParams, def: { key: string; default: T }): T {
  const v = params[def.key];
  return (typeof v === typeof def.default && v !== null ? v : def.default) as T;
}

/**
 * The offset for a light at `angle` degrees (0 = from the right, 90 = from above,
 * as in Photoshop) casting a shadow `distance` px away: the shadow falls opposite
 * the light. Canvas y points down.
 */
export function offsetFor(angle: number, distance: number): { x: number; y: number } {
  const r = (angle * Math.PI) / 180;
  return { x: -Math.cos(r) * distance, y: Math.sin(r) * distance };
}

/**
 * "Size" in the UI is how far a soft edge reaches, in canvas px, as in Photoshop.
 * A Gaussian visibly fades out at about 3 sigma.
 */
export const sigmaForSize = (size: number) => Math.max(0, size) / 3;
