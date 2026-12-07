import { defineOp } from "./types";

// Inverts the colours (a negative), in perceptual (sRGB-encoded) space as other
// editors do, so mid-grey stays mid-grey. Alpha is kept. The amount blends toward
// the negative; 100 is a full invert (handy for masks and white-on-black ink).
export default defineOp({
  id: "invert",
  name: "Invert",
  params: [{ key: "amount", label: "Invert", min: 0, max: 100, default: 0 }],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let s = clamp(to_srgb(max(c.rgb, vec3f(0.0))), vec3f(0.0), vec3f(1.0));
  return vec4f(to_linear(mix(s, 1.0 - s, p_amount() / 100.0)), c.a);
}`,
});
