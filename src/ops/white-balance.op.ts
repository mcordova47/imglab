import { defineOp } from "./types";

// Temperature (blue ↔ amber) and Tint (green ↔ magenta) as per-channel gains in
// linear light. The gains are normalised so white keeps its luminance: warming
// shifts colour without brightening the image.
export default defineOp({
  id: "white-balance",
  name: "White Balance",
  params: [
    { key: "temperature", label: "Temperature", min: -100, max: 100, default: 0 },
    { key: "tint", label: "Tint", min: -100, max: 100, default: 0 },
  ],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let t = p_temperature() / 100.0;
  let m = p_tint() / 100.0;
  // +100 temperature: red ×1.41, blue ×0.71. +100 tint: green ×0.76 (magenta).
  let gains = vec3f(exp2(0.5 * t), exp2(-0.4 * m), exp2(-0.5 * t));
  return vec4f(c.rgb * gains / luma(gains), c.a);
}`,
  tests: { warm: { temperature: 30 }, cool: { temperature: -30 }, magenta: { tint: 25 } },
});
