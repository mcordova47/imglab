/**
 * Pure crop and orientation math. No DOM, no GPU.
 *
 * Coordinate spaces, all in source pixels:
 * - **source**: the decoded image, `width × height`.
 * - **frame**: the source turned clockwise by `quarterTurns × 90°` (size `fw × fh`,
 *   swapped for odd turns). Straightening rotates the image content about the
 *   frame's centre; the crop rectangle is axis-aligned in this space.
 * - **output**: the exported pixels, `(0,0)` at the crop's top-left.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Geometry {
  /** Clockwise quarter turns, 0–3. */
  quarterTurns: number;
  /** Straighten angle in degrees, clockwise, within ±MAX_STRAIGHTEN. */
  straighten: number;
  /** Crop in frame space, or null for the whole image. Stored with integer edges. */
  crop: Rect | null;
}

export const MAX_STRAIGHTEN = 45;

export const DEFAULT_GEOMETRY: Geometry = { quarterTurns: 0, straighten: 0, crop: null };

/** A 2D affine map: `x' = a·x + c·y + e`, `y' = b·x + d·y + f` (same layout as DOMMatrix). */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `compose(m, n)`: apply m, then n. (Not named `then`: a module exporting `then` is treated as a promise when imported dynamically.) */
export function compose(m: Affine, n: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = n;
  return [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
}

export function apply(m: Affine, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
/** Rotation by `rad` (clockwise on screen, where y points down). */
const rotate = (rad: number): Affine => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
};

// ── Frame ──────────────────────────────────────────────────────────────────

export interface Frame {
  /** Frame size (the source turned by quarter turns). */
  fw: number;
  fh: number;
  /** Straighten angle in radians. */
  theta: number;
}

export function frameOf(g: Geometry, width: number, height: number): Frame {
  const odd = g.quarterTurns % 2 === 1;
  return {
    fw: odd ? height : width,
    fh: odd ? width : height,
    theta: (g.straighten * Math.PI) / 180,
  };
}

/** Frame point → source point, undoing the quarter turns (exact: no trigonometry). */
function frameToSourceTurns(quarterTurns: number, width: number, height: number): Affine {
  switch (((quarterTurns % 4) + 4) % 4) {
    case 1:
      return [0, -1, 1, 0, 0, height]; // sx = y, sy = H − x
    case 2:
      return [-1, 0, 0, -1, width, height];
    case 3:
      return [0, 1, -1, 0, width, 0]; // sx = W − y, sy = x
    default:
      return IDENTITY;
  }
}

/** Where a point of the straightened frame comes from in the (unstraightened) frame. */
function unstraighten(f: Frame): Affine {
  if (f.theta === 0) return IDENTITY;
  const cx = f.fw / 2;
  const cy = f.fh / 2;
  return compose(compose(translate(-cx, -cy), rotate(-f.theta)), translate(cx, cy));
}

/** Frame point → source point, including straightening. */
export function frameToSource(g: Geometry, width: number, height: number): Affine {
  const f = frameOf(g, width, height);
  return compose(unstraighten(f), frameToSourceTurns(g.quarterTurns, width, height));
}

/** Axis-aligned bounds of the straightened image in frame space. */
export function straightenedBounds(f: Frame): Rect {
  const c = Math.abs(Math.cos(f.theta));
  const s = Math.abs(Math.sin(f.theta));
  const width = f.fw * c + f.fh * s;
  const height = f.fw * s + f.fh * c;
  return { x: (f.fw - width) / 2, y: (f.fh - height) / 2, width, height };
}

// ── Fitting crops inside the straightened image ─────────────────────────────

/**
 * A rect fits if its corners, rotated back by −θ about the frame centre, lie inside
 * the frame. For centre offset q (in the image's own axes) and half-size (hw, hh),
 * that is |q.x| + hw·|cos| + hh·|sin| ≤ fw/2 and |q.y| + hw·|sin| + hh·|cos| ≤ fh/2.
 */
function localCenter(r: Rect, f: Frame): Point {
  const dx = r.x + r.width / 2 - f.fw / 2;
  const dy = r.y + r.height / 2 - f.fh / 2;
  const c = Math.cos(f.theta);
  const s = Math.sin(f.theta);
  return { x: c * dx + s * dy, y: -s * dx + c * dy };
}

function extents(width: number, height: number, f: Frame) {
  const c = Math.abs(Math.cos(f.theta));
  const s = Math.abs(Math.sin(f.theta));
  return { ex: (width / 2) * c + (height / 2) * s, ey: (width / 2) * s + (height / 2) * c };
}

export function fitsInside(r: Rect, f: Frame, tolerance = 1e-6): boolean {
  const q = localCenter(r, f);
  const { ex, ey } = extents(r.width, r.height, f);
  return Math.abs(q.x) + ex <= f.fw / 2 + tolerance && Math.abs(q.y) + ey <= f.fh / 2 + tolerance;
}

/** The largest rect of the given aspect (width / height) centred in the straightened image. */
export function largestCentered(aspect: number, f: Frame): Rect {
  const c = Math.abs(Math.cos(f.theta));
  const s = Math.abs(Math.sin(f.theta));
  // height h, width a·h: h·(a·c + s) ≤ fw and h·(a·s + c) ≤ fh
  const h = Math.min(f.fw / (aspect * c + s), f.fh / (aspect * s + c));
  const w = aspect * h;
  return { x: (f.fw - w) / 2, y: (f.fh - h) / 2, width: w, height: h };
}

/** The whole image as a crop, or the largest crop of the frame's aspect if straightened. */
export function fullCrop(f: Frame): Rect {
  return f.theta === 0 ? { x: 0, y: 0, width: f.fw, height: f.fh } : largestCentered(f.fw / f.fh, f);
}

export function effectiveCrop(g: Geometry, width: number, height: number): Rect {
  return g.crop ?? fullCrop(frameOf(g, width, height));
}

/**
 * Shrink `r` about its centre (keeping its aspect) until it fits. If that would
 * lose more than half its size, recentre it in the image instead.
 */
export function fitCrop(r: Rect, f: Frame): Rect {
  if (fitsInside(r, f)) return r;
  const q = localCenter(r, f);
  const { ex, ey } = extents(r.width, r.height, f);
  const scale = Math.max(0, Math.min((f.fw / 2 - Math.abs(q.x)) / ex, (f.fh / 2 - Math.abs(q.y)) / ey));
  if (scale >= 0.5) return scaleAbout(r, scale);
  const centered = largestCentered(r.width / r.height, f);
  return centered.width < r.width ? centered : { ...r, x: (f.fw - r.width) / 2, y: (f.fh - r.height) / 2 };
}

function scaleAbout(r: Rect, k: number): Rect {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return { x: cx - (r.width * k) / 2, y: cy - (r.height * k) / 2, width: r.width * k, height: r.height * k };
}

/** Move `r` by (dx, dy), clamped so it stays inside the straightened image. */
export function moveCrop(r: Rect, dx: number, dy: number, f: Frame): Rect {
  const moved = { ...r, x: r.x + dx, y: r.y + dy };
  const q = localCenter(moved, f);
  const { ex, ey } = extents(r.width, r.height, f);
  const lx = Math.max(0, f.fw / 2 - ex);
  const ly = Math.max(0, f.fh / 2 - ey);
  const qx = Math.min(lx, Math.max(-lx, q.x));
  const qy = Math.min(ly, Math.max(-ly, q.y));
  // Back to frame space: rotate the local offset by +θ.
  const c = Math.cos(f.theta);
  const s = Math.sin(f.theta);
  const cx = f.fw / 2 + c * qx - s * qy;
  const cy = f.fh / 2 + s * qx + c * qy;
  return { ...r, x: cx - r.width / 2, y: cy - r.height / 2 };
}

/** Which edges a handle moves: −1 = left/top, 1 = right/bottom, 0 = neither. */
export interface Handle {
  hx: -1 | 0 | 1;
  hy: -1 | 0 | 1;
}

/** Largest t in [0, 1] with `make(t)` fitting, assuming `make(0)` fits and fitting is monotone. */
function largestFitting(make: (t: number) => Rect, f: Frame): Rect {
  if (fitsInside(make(1), f)) return make(1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (fitsInside(make(mid), f)) lo = mid;
    else hi = mid;
  }
  return make(lo);
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A rect with one edge (or corner) fixed at the anchor side of `start`, sized w × h. */
function anchored(start: Rect, h: Handle, width: number, height: number): Rect {
  const x =
    h.hx === 1 ? start.x : h.hx === -1 ? start.x + start.width - width : start.x + (start.width - width) / 2;
  const y =
    h.hy === 1 ? start.y : h.hy === -1 ? start.y + start.height - height : start.y + (start.height - height) / 2;
  return { x, y, width, height };
}

/**
 * Drag a handle of `start` to `p` (frame space). With an aspect (width / height),
 * corners keep it and edges grow the other side symmetrically. The result is the
 * closest rect to the pointer that still fits inside the straightened image.
 * `start` must fit; it may have zero size (drawing a new crop from a point).
 */
export function resizeCrop(
  start: Rect,
  h: Handle,
  p: Point,
  aspect: number | null,
  f: Frame,
  minSize = 1,
): Rect {
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  let w = h.hx === 1 ? p.x - start.x : h.hx === -1 ? right - p.x : start.width;
  let ht = h.hy === 1 ? p.y - start.y : h.hy === -1 ? bottom - p.y : start.height;
  w = Math.max(minSize, w);
  ht = Math.max(minSize, ht);

  if (aspect) {
    if (h.hx !== 0 && h.hy !== 0) {
      w = Math.max(w, ht * aspect);
      ht = w / aspect;
    } else if (h.hx !== 0) {
      ht = w / aspect;
    } else {
      w = ht * aspect;
    }
    const target = { width: w, height: ht };
    return largestFitting(
      (t) => anchored(start, h, lerp(start.width, target.width, t), lerp(start.height, target.height, t)),
      f,
    );
  }
  // Free: settle the width first, then the height, so hitting one side doesn't stop the other.
  const withW = largestFitting((t) => anchored(start, h, lerp(start.width, w, t), start.height), f);
  return largestFitting((t) => anchored(withW, h, withW.width, lerp(withW.height, ht, t)), f);
}

/** The largest rect of `aspect` centred inside `r`. */
export function constrainAspect(r: Rect, aspect: number): Rect {
  const width = Math.min(r.width, r.height * aspect);
  const height = width / aspect;
  return { x: r.x + (r.width - width) / 2, y: r.y + (r.height - height) / 2, width, height };
}

/** Clamp a point to the straightened image (so a new crop can start from it). */
export function clampPoint(p: Point, f: Frame): Point {
  return moveCrop({ x: p.x, y: p.y, width: 0, height: 0 }, 0, 0, f);
}

// ── Whole-geometry edits ───────────────────────────────────────────────────

/** Turn 90° clockwise (dir 1) or counter-clockwise (dir −1). The crop turns with the image. */
export function rotateGeometry(g: Geometry, dir: 1 | -1, width: number, height: number): Geometry {
  const { fw, fh } = frameOf(g, width, height);
  const r = g.crop;
  const crop =
    r &&
    (dir === 1
      ? { x: fh - r.y - r.height, y: r.x, width: r.height, height: r.width }
      : { x: r.y, y: fw - r.x - r.width, width: r.height, height: r.width });
  return { ...g, quarterTurns: (g.quarterTurns + dir + 4) % 4, crop };
}

/**
 * Set the straighten angle, fitting `base` (the crop before this straighten
 * gesture began, so that undoing the angle can grow it back) inside the result.
 */
export function straightenGeometry(
  g: Geometry,
  degrees: number,
  base: Rect | null,
  width: number,
  height: number,
): Geometry {
  const straighten = Math.max(-MAX_STRAIGHTEN, Math.min(MAX_STRAIGHTEN, degrees));
  const next = { ...g, straighten };
  const f = frameOf(next, width, height);
  return { ...next, crop: base ? fitCrop(base, f) : null };
}

/**
 * Snap the crop to whole pixels so that export copies pixels exactly when not
 * straightened. Width and height round on their own (so a square stays square),
 * then the position rounds and is nudged back inside.
 */
export function roundCrop(r: Rect, f: Frame): Rect {
  let width = Math.max(1, Math.min(Math.round(r.width), f.theta === 0 ? f.fw : Infinity));
  let height = Math.max(1, Math.min(Math.round(r.height), f.theta === 0 ? f.fh : Infinity));
  let out = { x: Math.round(r.x), y: Math.round(r.y), width, height };
  if (f.theta === 0) {
    out.x = Math.max(0, Math.min(f.fw - width, out.x));
    out.y = Math.max(0, Math.min(f.fh - height, out.y));
    return out;
  }
  // Straightened: half a pixel outside only samples the image edge, which is invisible.
  for (let i = 0; i < 8 && !fitsInside(out, f, 0.5); i++) {
    const moved = moveCrop(out, 0, 0, f);
    out = { ...out, x: Math.round(moved.x), y: Math.round(moved.y) };
    if (fitsInside(out, f, 0.5)) break;
    width = Math.max(1, width - 2);
    height = Math.max(1, height - 2);
    out = { x: out.x + 1, y: out.y + 1, width, height };
  }
  return out;
}

/** Normalise a geometry for the document: angle in range, crop on whole pixels and inside. */
export function normalizeGeometry(g: Geometry, width: number, height: number): Geometry {
  const straighten = Math.max(-MAX_STRAIGHTEN, Math.min(MAX_STRAIGHTEN, Math.round(g.straighten * 100) / 100));
  const quarterTurns = ((Math.round(g.quarterTurns) % 4) + 4) % 4;
  const base = { quarterTurns, straighten, crop: g.crop };
  const f = frameOf(base, width, height);
  let crop = g.crop ? roundCrop(fitCrop(g.crop, f), f) : straighten === 0 ? null : roundCrop(fullCrop(f), f);
  // An unstraightened crop of the whole image is no crop.
  if (crop && straighten === 0 && sameRect(crop, { x: 0, y: 0, width: f.fw, height: f.fh })) crop = null;
  return { ...base, crop };
}

const sameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function sameGeometry(a: Geometry, b: Geometry): boolean {
  return (
    a.quarterTurns === b.quarterTurns &&
    a.straighten === b.straighten &&
    (a.crop === b.crop || (!!a.crop && !!b.crop && sameRect(a.crop, b.crop)))
  );
}

// ── Output transforms (what the renderer draws) ─────────────────────────────

/**
 * What the renderer shows or exports: a `width × height` output whose point (u, v)
 * comes from source point `toSource(u, v)`. When `clip` is false, the display also
 * shows the image beyond the output rectangle (the crop tool's whole-image view).
 */
export interface OutputTransform {
  width: number;
  height: number;
  toSource: Affine;
  clip: boolean;
}

export function identityOutput(width: number, height: number): OutputTransform {
  return { width, height, toSource: IDENTITY, clip: true };
}

/** The cropped, rotated result: what export writes and the canvas normally shows. */
export function cropOutput(g: Geometry, width: number, height: number): OutputTransform {
  const r = effectiveCrop(g, width, height);
  return {
    width: Math.max(1, Math.round(r.width)),
    height: Math.max(1, Math.round(r.height)),
    toSource: compose(translate(r.x, r.y), frameToSource(g, width, height)),
    clip: true,
  };
}

/** The whole frame, unclipped, in frame coordinates: the crop tool's view. */
export function frameOutput(g: Geometry, width: number, height: number): OutputTransform {
  const f = frameOf(g, width, height);
  return { width: f.fw, height: f.fh, toSource: frameToSource(g, width, height), clip: false };
}

/** Output size of a document geometry (for display in the UI). */
export function outputSize(g: Geometry, width: number, height: number): { width: number; height: number } {
  const { width: w, height: h } = cropOutput(g, width, height);
  return { width: w, height: h };
}
