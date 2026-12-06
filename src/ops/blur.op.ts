import { defineOp, type ParamValue } from "./types";

// Gaussian blur. Radius is the standard deviation in image pixels (as in Photoshop
// and Affinity), so the visible spread reaches about three times the radius.
//
// Big radii run on a downsampled copy so slider drags stay fast on 48 MP images:
//   1–2. box-downsample by f (a power of two, about radius / 2), in two steps of at
//        most 8×8 so each GPU thread does little work
//   3–4. horizontal, then vertical Gaussian at the reduced size (at most ~25 taps)
//   5.   bilinear upsample back to full size
// The box and the upsample blur a little themselves, and the Gaussian's sigma is
// reduced to match, so the total equals the requested radius. Small radii (f = 1)
// skip the resampling and just run the two Gaussian passes at full size.

/** Downsample factor for a radius. Must match `factor()` in the WGSL below. */
const factor = (radius: number) =>
  2 ** Math.max(0, Math.floor(Math.log2(Math.max(radius / 2, 1)) + 1e-4));

const COMMON = /* wgsl */ `
fn factor() -> f32 {
  return exp2(max(0.0, floor(log2(max(p_radius() / 2.0, 1.0)) + 1e-4)));
}

// Sigma left for the Gaussian passes, in reduced-size pixels: the requested variance
// minus what the f×f box ((f²-1)/12) and the bilinear upsample (f²/6) contribute.
fn low_sigma() -> f32 {
  let f = factor();
  let s = p_radius();
  let extra = select(0.0, (f * f - 1.0) / 12.0 + f * f / 6.0, f > 1.0);
  return sqrt(max(s * s - extra, 0.0)) / f;
}

fn gaussian(px: vec2i, dir: vec2i) -> vec4f {
  let sigma = low_sigma();
  if (sigma < 0.05) { return load(px); }
  let n = i32(ceil(3.0 * sigma));
  let k = -0.5 / (sigma * sigma);
  var sum = load(px);
  var total = 1.0;
  for (var i = 1; i <= n; i++) {
    let w = exp(f32(i * i) * k);
    sum += w * (load(px + dir * i) + load(px - dir * i));
    total += 2.0 * w;
  }
  return sum / total;
}
`;

type Params = Readonly<Record<string, ParamValue>>;
const reduced = (p: Params) => factor(p.radius as number);

/** Averages the n×n block of the input under each output pixel (`n` is WGSL). */
const box = (n: string) => /* wgsl */ `${COMMON}
fn apply(px: vec2i) -> vec4f {
  let n = ${n};
  var sum = vec4f(0.0);
  for (var y = 0; y < n; y++) {
    for (var x = 0; x < n; x++) {
      sum += load(px * n + vec2i(x, y));
    }
  }
  return sum / f32(n * n);
}`;

export default defineOp({
  id: "blur",
  name: "Blur",
  params: [{ key: "radius", label: "Radius", min: 0, max: 200, default: 0, step: 0.5 }],
  passes: [
    {
      skip: (p) => reduced(p) === 1,
      scale: (p) => Math.min(reduced(p), 8),
      wgsl: box("i32(min(factor(), 8.0))"),
    },
    {
      skip: (p) => reduced(p) <= 8,
      scale: reduced,
      wgsl: box("i32(factor()) / 8"),
    },
    {
      scale: reduced,
      wgsl: /* wgsl */ `${COMMON}
fn apply(px: vec2i) -> vec4f { return gaussian(px, vec2i(1, 0)); }`,
    },
    {
      scale: reduced,
      wgsl: /* wgsl */ `${COMMON}
fn apply(px: vec2i) -> vec4f { return gaussian(px, vec2i(0, 1)); }`,
    },
    {
      skip: (p) => reduced(p) === 1,
      wgsl: /* wgsl */ `${COMMON}
fn apply(px: vec2i) -> vec4f {
  let f = factor();
  let q = (vec2f(px) + 0.5) / f - 0.5;
  let i = vec2i(floor(q));
  let t = q - floor(q);
  let top = mix(load(i), load(i + vec2i(1, 0)), t.x);
  let bottom = mix(load(i + vec2i(0, 1)), load(i + vec2i(1, 1)), t.x);
  return mix(top, bottom, t.y);
}`,
    },
  ],
  tests: { r8: { radius: 8 }, r2: { radius: 2 }, r40: { radius: 40 } },
});
