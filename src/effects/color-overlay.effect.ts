import { defineEffect, paramValue } from "./types";

const color = { kind: "color", key: "color", label: "Colour", default: "#ff0000" } as const;

/**
 * The layer's shape filled with one colour. The hard shape (no blur) at full
 * spread is 1 wherever the layer has any alpha, so the fill covers its
 * antialiased edges completely and the layer's own alpha clips it: no halo of the
 * original colour.
 */
export default defineEffect({
  kind: "color-overlay",
  name: "Colour overlay",
  placement: "inside",
  // Photoshop's order, bottom up: gradient overlay, colour overlay, then inner glow and inner shadow.
  order: 15,
  listOrder: 50,
  opacity: 1,
  blend: "normal",
  params: [color],
  fill: (p) => ({
    shape: { kind: "blur", sigma: 0 },
    invert: false,
    spread: 1,
    offset: { x: 0, y: 0 },
    color: paramValue(p, color),
  }),
});
