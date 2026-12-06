import { defineOp } from "./types";

// Shadows lifts (+) or deepens (−) dark tones; Highlights recovers (−) or boosts (+)
// bright tones. Works per pixel on perceptual luminance with smooth tonal masks, then
// scales the linear colour by the luminance change so hue and saturation hold.
//
// A local version (masks from a blurred luminance) would keep more contrast inside
// big dark or bright areas; this per-pixel version is effectively a tone curve.
export default defineOp({
  id: "shadows-highlights",
  name: "Shadows & Highlights",
  params: [
    { key: "shadows", label: "Shadows", min: -100, max: 100, default: 0 },
    { key: "highlights", label: "Highlights", min: -100, max: 100, default: 0 },
  ],
  wgsl: /* wgsl */ `
// Lifts tone x (0 = the end being adjusted) by amount a in [0, 1]. The mask
// x(1-x)^6 peaks near x = 0.14 and is almost gone by the midtones (mid-grey moves
// about 2% at full strength). The slope stays above 0.44, so the curve is monotonic.
fn lift(x: f32, a: f32) -> f32 {
  let w = 1.0 - x;
  let w3 = w * w * w;
  return x + 3.0 * a * x * w3 * w3;
}
fn lift_slope(x: f32, a: f32) -> f32 {
  let w = 1.0 - x;
  return 1.0 + 3.0 * a * w * w * w * w * w * (1.0 - 7.0 * x);
}

// Positive s lifts; negative s is the exact inverse of the same lift (solved with
// Newton's method), so deepening is as strong as lifting and stays smooth.
fn tone(x: f32, s: f32) -> f32 {
  if (s >= 0.0) { return lift(x, s); }
  let a = -s;
  var t = x;
  for (var i = 0; i < 6; i++) {
    t = clamp(t - (lift(t, a) - x) / lift_slope(t, a), 0.0, 1.0);
  }
  return t;
}

fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let y = luma(max(c.rgb, vec3f(0.0)));
  if (y >= 1.0) { return c; }
  let l = to_srgb(vec3f(y)).x;
  var l2 = tone(l, p_shadows() / 100.0);
  l2 = 1.0 - tone(1.0 - l2, -p_highlights() / 100.0);
  let before = to_linear(vec3f(l)).x;
  let after = to_linear(vec3f(clamp(l2, 0.0, 1.0))).x;
  let ratio = select(after / before, 1.0, before <= 0.0);
  return vec4f(c.rgb * ratio, c.a);
}`,
  tests: { lift: { shadows: 40 }, recover: { highlights: -40 } },
});
