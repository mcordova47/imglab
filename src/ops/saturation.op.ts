import { defineOp } from "./types";

// Scales each pixel's distance from its own grey value, in perceptual (sRGB-encoded)
// space — gentler and closer to other editors than doing it in linear light.
// -100 is fully desaturated, +100 doubles colourfulness.
export default defineOp({
  id: "saturation",
  name: "Saturation",
  params: [{ key: "amount", label: "Saturation", min: -100, max: 100, default: 0 }],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let s = to_srgb(max(c.rgb, vec3f(0.0)));
  let grey = vec3f(dot(s, vec3f(0.2126, 0.7152, 0.0722)));
  let out = clamp(mix(grey, s, 1.0 + p_amount() / 100.0), vec3f(0.0), vec3f(1.0));
  return vec4f(to_linear(out), c.a);
}`,
});
