import { IDENTITY_CURVES, type Curve, type CurvesValue } from "./spline";
import { defineOp } from "./types";

// Tone curves, like Affinity's: a master curve plus one per channel. They apply in
// perceptual (sRGB-encoded) space, where the graph's quarter-tones and midtones are
// where people expect them, so the diagonal's midpoint is mid-grey (sRGB 0.5).
export default defineOp({
  id: "curves",
  name: "Curves",
  params: [{ kind: "curve", key: "curves", label: "Curves", default: IDENTITY_CURVES }],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  let s = curve(clamp(to_srgb(max(c.rgb, vec3f(0.0))), vec3f(0.0), vec3f(1.0)));
  return vec4f(to_linear(s), c.a);
}`,
  tests: {
    "s-curve": { curves: curves({ master: pts([0, 0], [0.25, 0.18], [0.75, 0.84], [1, 1]) }) },
    "faded": { curves: curves({ master: pts([0, 0.16], [0.5, 0.52], [1, 0.9]) }) },
    "red-boost": { curves: curves({ r: pts([0, 0], [0.5, 0.62], [1, 1]) }) },
  },
});

function pts(...p: [number, number][]): Curve {
  return p.map(([x, y]) => ({ x, y }));
}

function curves(c: Partial<CurvesValue>): CurvesValue {
  return { ...IDENTITY_CURVES, ...c };
}
