import { defineEffect, paramValue, sigmaForSize, type EffectNumberParam } from "./types";

const size: EffectNumberParam = { kind: "number", key: "size", label: "Size", min: 0, max: 250, default: 15, unit: "px" };
const spread: EffectNumberParam = { kind: "number", key: "spread", label: "Spread", min: 0, max: 100, default: 0, unit: "%" };
const color = { kind: "color", key: "color", label: "Colour", default: "#ffffbe" } as const;

/** A soft halo around the layer's shape, behind it: a drop shadow with no offset, lit. */
export default defineEffect({
  kind: "outer-glow",
  name: "Outer glow",
  placement: "behind",
  order: 10,
  listOrder: 30,
  opacity: 0.75,
  blend: "screen",
  params: [color, size, spread],
  fill: (p) => ({
    shape: { kind: "blur", sigma: sigmaForSize(paramValue(p, size)) },
    invert: false,
    spread: paramValue(p, spread) / 100,
    offset: { x: 0, y: 0 },
    color: paramValue(p, color),
  }),
});
