import { defineOp } from "./types";

// Pushes tones away from (or toward) mid-grey in perceptual space.
export default defineOp({
  id: "contrast",
  name: "Contrast",
  params: [{ key: "amount", label: "Contrast", min: -100, max: 100, default: 0 }],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let k = p_amount() / 100.0;
  // -100 flattens to grey, +100 roughly triples the slope at mid-grey.
  let slope = select(1.0 + k, 1.0 + 2.0 * k, k > 0.0);
  let s = (to_srgb(max(c.rgb, vec3f(0.0))) - 0.5) * slope + 0.5;
  return vec4f(to_linear(clamp(s, vec3f(0.0), vec3f(1.0))), c.a);
}`,
});
