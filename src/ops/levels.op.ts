import { defineOp } from "./types";

// Levels, as in Photoshop and Affinity (master channel): tones at or below the black
// point go to the output black, tones at or above the white point go to the output
// white, and the midtones (a gamma) bend what's between. Above 1 brightens.
//
// Levels are on the 0–255 scale of the sRGB-encoded image and apply in that
// perceptual space, like curves, so they match the histogram above the sliders
// (see src/ui/LevelsHistogram.tsx). The same mapping applies to R, G and B.
export default defineOp({
  id: "levels",
  name: "Levels",
  params: [
    { key: "in_black", label: "Black point", min: 0, max: 255, default: 0 },
    { key: "gamma", label: "Midtones", min: 0.1, max: 5, default: 1, step: 0.01 },
    { key: "in_white", label: "White point", min: 0, max: 255, default: 255 },
    { key: "out_black", label: "Output black", min: 0, max: 255, default: 0 },
    { key: "out_white", label: "Output white", min: 0, max: 255, default: 255 },
  ],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let s = clamp(to_srgb(max(c.rgb, vec3f(0.0))), vec3f(0.0), vec3f(1.0));
  let b = p_in_black() / 255.0;
  // A white point at or below the black point makes a hard step at the black point.
  let range = max(p_in_white() / 255.0 - b, 1e-4);
  let t = pow(clamp((s - b) / range, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / p_gamma()));
  let out = mix(vec3f(p_out_black() / 255.0), vec3f(p_out_white() / 255.0), t);
  return vec4f(to_linear(out), c.a);
}`,
  tests: {
    // Everyday photo fixes: a clipped-ends contrast stretch, and a faded print look.
    "stretch": { in_black: 30, in_white: 220 },
    "brighten-mids": { gamma: 1.6 },
    "faded": { out_black: 40, out_white: 225, gamma: 0.85 },
    // Paper to white, ink to black: what a photo of a drawing needs.
    "paper-white": { in_black: 60, in_white: 180, gamma: 0.8 },
  },
});
