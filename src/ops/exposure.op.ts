import { defineOp } from "./types";

// Exposure in stops: a plain multiply in linear light, like changing the shutter speed.
export default defineOp({
  id: "exposure",
  name: "Exposure",
  params: [{ key: "stops", label: "Exposure", min: -5, max: 5, default: 0, step: 0.1 }],
  wgsl: /* wgsl */ `
fn apply(px: vec2i) -> vec4f {
  let c = load(px);
  return vec4f(c.rgb * exp2(p_stops()), c.a);
}`,
  tests: { plus1: { stops: 1 }, minus1: { stops: -1 } },
});
