import { defineOp } from "./types";

// Lifts or lowers tones in perceptual (sRGB-encoded) space, rolling off toward
// black and white so they don't clip as quickly as a flat offset would.
export default defineOp({
  id: "brightness",
  name: "Brightness",
  params: [{ key: "amount", label: "Brightness", min: -100, max: 100, default: 0 }],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let b = p_amount() / 100.0;
  var s = to_srgb(max(c.rgb, vec3f(0.0)));
  // Positive: move toward white; negative: move toward black.
  s = select(s * (1.0 + b), s + (1.0 - s) * b, b > 0.0);
  return vec4f(to_linear(s), c.a);
}`,
});
