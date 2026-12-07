import { defineEffect, paramValue, sigmaForSize, type EffectChoiceParam, type EffectNumberParam } from "./types";

const color = { kind: "color", key: "color", label: "Colour", default: "#ffffbe" } as const;
// Glow in from the edges, or out from the middle (Photoshop's "Source").
const source: EffectChoiceParam = {
  kind: "choice",
  key: "source",
  label: "Source",
  options: [
    { value: "edge", label: "Edge" },
    { value: "center", label: "Center" },
  ],
  default: "edge",
};
const size: EffectNumberParam = { kind: "number", key: "size", label: "Size", min: 0, max: 250, default: 10, unit: "px" };
const choke: EffectNumberParam = { kind: "number", key: "choke", label: "Choke", min: 0, max: 100, default: 0, unit: "%" };

/**
 * A soft light inside the layer: from its edges inwards (the inverted soft
 * shape) or, with Center, from the middle out (the soft shape itself), clipped to it.
 */
export default defineEffect({
  kind: "inner-glow",
  name: "Inner glow",
  placement: "inside",
  order: 20,
  listOrder: 40,
  opacity: 0.75,
  blend: "screen",
  params: [color, source, size, choke],
  fill: (p) => ({
    shape: { kind: "blur", sigma: sigmaForSize(paramValue(p, size)) },
    invert: paramValue(p, source) !== "center",
    spread: paramValue(p, choke) / 100,
    offset: { x: 0, y: 0 },
    color: paramValue(p, color),
  }),
});
