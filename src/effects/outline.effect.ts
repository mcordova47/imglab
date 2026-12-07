import { defineEffect, paramValue, type EffectChoiceParam, type EffectNumberParam, type EffectParams } from "./types";

const color = { kind: "color", key: "color", label: "Colour", default: "#000000" } as const;
const width: EffectNumberParam = { kind: "number", key: "width", label: "Width", min: 1, max: 100, default: 3, unit: "px" };
const position: EffectChoiceParam = {
  kind: "choice",
  key: "position",
  label: "Position",
  options: [
    { value: "outside", label: "Outside" },
    { value: "center", label: "Center" },
    { value: "inside", label: "Inside" },
  ],
  default: "outside",
};

export type OutlinePosition = "outside" | "center" | "inside";

function positionOf(p: EffectParams): OutlinePosition {
  const v = paramValue(p, position);
  return v === "center" || v === "inside" ? v : "outside";
}

/**
 * The band of signed distances (canvas px, negative inside the layer's edge) an
 * outline of `w` px covers. Outside reaches 1 px under the edge: it is drawn
 * behind the layer, and the overlap closes the gap at the layer's antialiased
 * edge pixels.
 */
export function outlineBand(pos: OutlinePosition, w: number): { inner: number; outer: number } {
  const width = Math.max(0, w);
  switch (pos) {
    case "outside":
      return { inner: -1, outer: width };
    case "center":
      return { inner: -width / 2, outer: width / 2 };
    case "inside":
      return { inner: -width, outer: 0 };
  }
}

/**
 * A stroke around the layer's shape (its alpha edge), with round joins. Outside
 * doesn't overlap the layer, so it sits behind it; Center and Inside cover the
 * layer's own pixels, so they are drawn above it, as Photoshop's stroke is.
 */
export default defineEffect({
  kind: "outline",
  name: "Outline",
  placement: "above",
  placementFor: (p) => (positionOf(p) === "outside" ? "behind" : "above"),
  // Above every other effect: over the outer glow when behind, over inner effects when above.
  order: 100,
  listOrder: 70,
  opacity: 1,
  blend: "normal",
  params: [color, width, position],
  fill: (p) => ({
    shape: { kind: "distance", ...outlineBand(positionOf(p), paramValue(p, width)) },
    invert: false,
    spread: 0,
    offset: { x: 0, y: 0 },
    color: paramValue(p, color),
  }),
});
