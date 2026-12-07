import { defineOp } from "./types";

// Threshold: pixels lighter than the level go white, darker ones black, by perceptual
// luminance (Rec. 709 weights on the sRGB-encoded colour, 0–255 like Levels). Alpha
// is kept. Softness spreads the step over that many levels (centred on the level)
// with a smooth ramp, which antialiases the edges of ink lines; 0 is a hard step.
//
// A threshold has no setting that leaves the image as it is, so level 0 means off
// (at 0 every pixel would turn white anyway). Like adding a threshold layer
// elsewhere, moving it off 0 switches the effect on.
export default defineOp({
  id: "threshold",
  name: "Threshold",
  params: [
    { key: "level", label: "Threshold", min: 0, max: 255, default: 0 },
    { key: "softness", label: "Softness", min: 0, max: 50, default: 0, step: 0.5 },
  ],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let level = p_level();
  if (level <= 0.0) { return c; }
  let s = clamp(to_srgb(max(c.rgb, vec3f(0.0))), vec3f(0.0), vec3f(1.0));
  let y = dot(s, vec3f(0.2126, 0.7152, 0.0722)) * 255.0;
  let w = p_softness() * 0.5;
  // A pixel at the level is white, as in Photoshop. The quarter level absorbs the
  // rounding of the half-float working space, so an 8-bit grey of that level counts.
  let v = select(step(level, y + 0.25), smoothstep(level - w, level + w, y), w > 0.0);
  return vec4f(to_linear(vec3f(v)), c.a);
}`,
  tests: {
    "mid": { level: 128 },
    "mid-soft": { level: 128, softness: 12 },
    "dark": { level: 60, softness: 4 },
    "softest": { level: 128, softness: 50 },
  },
});
