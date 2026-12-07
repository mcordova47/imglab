import { defineOp } from "./types";

// Colour to alpha, as GIMP does it: removes a colour (paper white, by default) by
// making it transparent, and un-premultiplies what's left, so ink drawn on paper
// keeps its colour over any background and soft edges stay soft.
//
// Per channel (sRGB-encoded, as GIMP works), the distance from the colour decides
// alpha: below the transparency threshold a pixel goes fully transparent, above
// the opacity threshold it stays opaque, and in between alpha ramps up, measured
// against how far the channel could go from the colour. The pixel's alpha is its
// largest channel's; its colour is then pushed away from the removed colour by
// 1 / alpha, so drawn over the removed colour it looks exactly as it did.
//
// Both thresholds at 0 is off (the default). Raising the opacity threshold
// removes more and more of what's near the colour (100 is GIMP's default); the
// transparency threshold also clears paper that isn't quite the picked colour.
export default defineOp({
  id: "color-to-alpha",
  name: "Colour to Alpha",
  params: [
    { kind: "color", key: "color", label: "Colour", default: "#ffffff" },
    { key: "opacity", label: "Opacity threshold", min: 0, max: 100, default: 0 },
    { key: "transparency", label: "Transparency threshold", min: 0, max: 100, default: 0 },
  ],
  wgsl: /* wgsl */ `
const EPS = 1e-4;
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let t0 = p_transparency() / 100.0;
  let t1 = max(p_opacity() / 100.0, t0);
  if (t1 <= 0.0) { return c; }
  let src = to_srgb(clamp(c.rgb, vec3f(0.0), vec3f(1.0)));
  let col = to_srgb(clamp(p_color(), vec3f(0.0), vec3f(1.0)));
  var alpha = 0.0;
  var dist = 0.0;
  for (var i = 0; i < 3; i++) {
    let d = abs(src[i] - col[i]);
    var a = 1.0;
    if (d < t0 + EPS) {
      a = 0.0;
    } else if (d <= t1 - EPS) {
      let room = select(1.0 - col[i], col[i], src[i] < col[i]);
      a = (d - t0) / max(min(t1, room) - t0, EPS);
    }
    if (a > alpha) {
      alpha = a;
      dist = d;
    }
  }
  alpha = min(alpha, 1.0);
  var rgb = src;
  if (alpha > EPS) {
    // As GIMP: first move the reference from the colour toward the pixel by the
    // transparency threshold, then un-premultiply against it.
    let ref_c = col + (src - col) * (t0 / dist);
    rgb = ref_c + (src - ref_c) / alpha;
  }
  return vec4f(to_linear(clamp(rgb, vec3f(0.0), vec3f(1.0))), c.a * alpha);
}`,
  tests: {
    // On the fixture: white goes, greys and colours keep their look over white.
    "white-gimp": { opacity: 100 },
    "white-soft": { opacity: 40, transparency: 5 },
    "black-key": { color: "#000000", opacity: 60 },
  },
});
