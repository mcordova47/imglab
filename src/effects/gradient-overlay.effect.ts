import { defineEffect, paramValue, type EffectChoiceParam, type EffectGradientParam, type EffectNumberParam } from "./types";

const gradient: EffectGradientParam = {
  kind: "gradient",
  key: "gradient",
  label: "Gradient",
  default: { from: "#000000", fromOpacity: 1, to: "#ffffff", toOpacity: 1 },
};
const style: EffectChoiceParam = {
  kind: "choice",
  key: "style",
  label: "Style",
  options: [
    { value: "linear", label: "Linear" },
    { value: "radial", label: "Radial" },
  ],
  default: "linear",
};
const angle = { kind: "angle", key: "angle", label: "Angle", default: 90 } as const;
const scale: EffectNumberParam = { kind: "number", key: "scale", label: "Scale", min: 10, max: 150, default: 100, unit: "%" };

/**
 * The layer's shape filled with a two-stop gradient laid across the layer's own
 * bounds (not the canvas), as Photoshop does. Same shape as the colour overlay.
 */
export default defineEffect({
  kind: "gradient-overlay",
  name: "Gradient overlay",
  placement: "inside",
  order: 12,
  listOrder: 60,
  opacity: 1,
  blend: "normal",
  params: [gradient, style, angle, scale],
  fill: (p) => ({
    shape: { kind: "blur", sigma: 0 },
    invert: false,
    spread: 1,
    offset: { x: 0, y: 0 },
    color: "#000000",
    gradient: {
      stops: paramValue(p, gradient),
      style: paramValue(p, style) === "radial" ? "radial" : "linear",
      angle: paramValue(p, angle),
      scale: paramValue(p, scale) / 100,
    },
  }),
});
