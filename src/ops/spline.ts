/**
 * Tone curves as plain data, and the monotone cubic spline (Fritsch–Carlson) that
 * runs through their points. Pure: no GPU, no DOM.
 *
 * A curve is its control points, sorted by strictly increasing x, all in 0..1. The
 * first and last points are the endpoints: they can move (lifted blacks, faded
 * whites) but not be removed. Left of the first point and right of the last, the
 * curve is flat.
 */
export interface CurvePoint {
  readonly x: number;
  readonly y: number;
}
export type Curve = readonly CurvePoint[];

export const CHANNELS = ["master", "r", "g", "b"] as const;
export type Channel = (typeof CHANNELS)[number];
export type CurvesValue = Readonly<Record<Channel, Curve>>;

export const IDENTITY_CURVE: Curve = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];
export const IDENTITY_CURVES: CurvesValue = {
  master: IDENTITY_CURVE,
  r: IDENTITY_CURVE,
  g: IDENTITY_CURVE,
  b: IDENTITY_CURVE,
};

/** Points closer than this in x are kept apart, so the spline stays a function. */
export const MIN_GAP = 0.01;

/**
 * Builds the curve's function. Between points it is a cubic Hermite spline whose
 * tangents are limited (Fritsch–Carlson) so it never overshoots: it rises where the
 * points rise, falls where they fall, and is flat between equal neighbours.
 */
export function monotoneSpline(points: Curve): (x: number) => number {
  const n = points.length;
  if (n === 0) return (x) => x;
  if (n === 1) return () => points[0].y;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);

  // Secant slopes, then initial tangents: the mean of neighbouring secants,
  // or 0 at a local extremum.
  const d: number[] = [];
  for (let k = 0; k < n - 1; k++) d.push((ys[k + 1] - ys[k]) / (xs[k + 1] - xs[k]));
  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let k = 1; k < n - 1; k++) m[k] = d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2;

  // Limit tangents so each segment stays monotone.
  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) {
      m[k] = 0;
      m[k + 1] = 0;
      continue;
    }
    const a = m[k] / d[k];
    const b = m[k + 1] / d[k];
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[k] = t * a * d[k];
      m[k + 1] = t * b * d[k];
    }
  }

  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let k = 0;
    while (x > xs[k + 1]) k++;
    const h = xs[k + 1] - xs[k];
    const t = (x - xs[k]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const y =
      (2 * t3 - 3 * t2 + 1) * ys[k] +
      (t3 - 2 * t2 + t) * h * m[k] +
      (-2 * t3 + 3 * t2) * ys[k + 1] +
      (t3 - t2) * h * m[k + 1];
    return Math.min(1, Math.max(0, y));
  };
}

/** Entries per channel in the baked lookup table. */
export const LUT_SIZE = 1024;

/**
 * Bakes the curves into an RGBA float table of `LUT_SIZE` entries: R, G, B hold the
 * per-channel curves and A the master curve, each sampled at x = i / (LUT_SIZE - 1).
 */
export function bakeLut(curves: CurvesValue): Float32Array<ArrayBuffer> {
  const out = new Float32Array(LUT_SIZE * 4);
  const fns = [curves.r, curves.g, curves.b, curves.master].map(monotoneSpline);
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = i / (LUT_SIZE - 1);
    for (let c = 0; c < 4; c++) out[i * 4 + c] = fns[c](x);
  }
  return out;
}
