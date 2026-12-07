import { defineEffect, offsetFor, paramValue, sigmaForSize, type EffectNumberParam } from "./types";

const angle = { kind: "angle", key: "angle", label: "Angle", default: 120 } as const;
const distance: EffectNumberParam = { kind: "number", key: "distance", label: "Distance", min: 0, max: 200, default: 5, unit: "px" };
const size: EffectNumberParam = { kind: "number", key: "size", label: "Size", min: 0, max: 250, default: 5, unit: "px" };
// "Choke", as Photoshop calls spread for the inside effects: it pushes the shadow in.
const choke: EffectNumberParam = { kind: "number", key: "choke", label: "Choke", min: 0, max: 100, default: 0, unit: "%" };
const color = { kind: "color", key: "color", label: "Colour", default: "#000000" } as const;

/**
 * A shadow inside the layer, as if it were cut out of what's above it: the soft
 * shape of everything outside the layer, cast away from the light and clipped to it.
 */
export default defineEffect({
  kind: "inner-shadow",
  name: "Inner shadow",
  placement: "inside",
  order: 30,
  listOrder: 20,
  opacity: 0.5,
  blend: "multiply",
  params: [color, angle, distance, size, choke],
  fill: (p) => ({
    shape: { kind: "blur", sigma: sigmaForSize(paramValue(p, size)) },
    invert: true,
    spread: paramValue(p, choke) / 100,
    offset: offsetFor(paramValue(p, angle), paramValue(p, distance)),
    color: paramValue(p, color),
  }),
});
