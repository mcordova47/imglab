import { defineEffect, offsetFor, paramValue, sigmaForSize, type EffectNumberParam } from "./types";

const angle = { kind: "angle", key: "angle", label: "Angle", default: 120 } as const;
const distance: EffectNumberParam = { kind: "number", key: "distance", label: "Distance", min: 0, max: 200, default: 10, unit: "px" };
const size: EffectNumberParam = { kind: "number", key: "size", label: "Size", min: 0, max: 250, default: 10, unit: "px" };
const spread: EffectNumberParam = { kind: "number", key: "spread", label: "Spread", min: 0, max: 100, default: 0, unit: "%" };
const color = { kind: "color", key: "color", label: "Colour", default: "#000000" } as const;

/** A soft copy of the layer's shape, behind it, cast away from the light. */
export default defineEffect({
  kind: "drop-shadow",
  name: "Drop shadow",
  placement: "behind",
  order: 0,
  listOrder: 10,
  opacity: 0.5,
  blend: "multiply",
  params: [color, angle, distance, size, spread],
  fill: (p) => ({
    shape: { kind: "blur", sigma: sigmaForSize(paramValue(p, size)) },
    invert: false,
    spread: paramValue(p, spread) / 100,
    offset: offsetFor(paramValue(p, angle), paramValue(p, distance)),
    color: paramValue(p, color),
  }),
});
