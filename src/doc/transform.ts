import { apply, type Affine, type Point } from "./geometry";
import type { GroupLayer, Layer, TextLayer, Transform } from "./layers";

/**
 * Pure math for placing layers on the canvas (the move tool's hit-testing,
 * scaling and rotating). No DOM, no GPU. All points are in canvas pixels unless
 * a name says otherwise.
 *
 * A placed layer is its `transform` plus its own pixel size: layer pixel (u, v)
 * lands at `centre + R(rotation) · S(scaleX, scaleY) · ((u, v) − size / 2)`.
 */

/** A layer kind that sits on the canvas by a transform. */
export type PlacedLayer = Layer & { transform: Transform };

export const hasTransform = (l: Layer): l is PlacedLayer =>
  "transform" in l && typeof (l as { transform?: unknown }).transform === "object";

/**
 * A layer's transform and unscaled pixel size, or null for kinds that don't sit on
 * the canvas by a transform (groups). New kinds with a `transform` add their size here.
 */
export interface LayerBox {
  transform: Transform;
  width: number;
  height: number;
}

/**
 * A text layer's size is its raster's, which depends on font measurement (DOM),
 * so the app provides it (src/app/textRaster.ts); this module stays pure.
 */
let textSize: ((l: TextLayer) => { width: number; height: number }) | null = null;
export function provideTextSize(fn: (l: TextLayer) => { width: number; height: number }) {
  textSize = fn;
}

export function layerBox(l: Layer): LayerBox | null {
  if (l.kind === "image") return { transform: l.transform, width: l.source.width, height: l.source.height };
  if (l.kind === "text") return textSize ? { transform: l.transform, ...textSize(l) } : null;
  const sized = l as Partial<{ transform: Transform; width: number; height: number }>;
  if (sized.transform && typeof sized.width === "number" && typeof sized.height === "number") {
    return { transform: sized.transform, width: sized.width, height: sized.height };
  }
  return null;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Layer pixel → canvas pixel. */
export function layerToCanvas(t: Transform, w: number, h: number): Affine {
  const cos = Math.cos(rad(t.rotation));
  const sin = Math.sin(rad(t.rotation));
  const a = cos * t.scaleX;
  const b = sin * t.scaleX;
  const c = -sin * t.scaleY;
  const d = cos * t.scaleY;
  return [a, b, c, d, t.x - a * (w / 2) - c * (h / 2), t.y - b * (w / 2) - d * (h / 2)];
}

/**
 * A placed layer's own space → canvas pixels: the origin at the layer's centre, in
 * unscaled layer pixels, so layer pixel (u, v) is the point (u − w/2, v − h/2).
 * It doesn't depend on the layer's pixel size, so a text layer's mask doesn't move
 * when its raster grows. A linked mask lives in this space (see `maskFrame`).
 */
export function layerFrame(t: Transform): Affine {
  const cos = Math.cos(rad(t.rotation));
  const sin = Math.sin(rad(t.rotation));
  return [cos * t.scaleX, sin * t.scaleX, -sin * t.scaleY, cos * t.scaleY, t.x, t.y];
}

/**
 * Where a layer's mask lives: for a layer placed by a transform (image, text), its
 * own space (`layerFrame`), so the mask moves, scales, rotates and flips with it;
 * null for paint layers and groups, whose masks are in canvas pixels.
 */
export function maskFrame(l: Layer): Affine | null {
  return hasTransform(l) ? layerFrame(l.transform) : null;
}

/** The smallest and largest factor by which `m` stretches lengths (its singular values). */
export function stretch(m: Affine): { min: number; max: number } {
  const [a, b, c, d] = m;
  const s = a * a + b * b + c * c + d * d;
  const det = Math.abs(a * d - b * c);
  const max = Math.sqrt((s + Math.sqrt(Math.max(0, s * s - 4 * det * det))) / 2);
  return { min: max ? det / max : 0, max };
}

/** True if `m` can be inverted (it doesn't collapse the plane to a line or a point). */
export const invertible = (m: Affine) => Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-12;

export function invert(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** The four corners in canvas pixels: top-left, top-right, bottom-right, bottom-left (of the layer's own pixels). */
export function corners(t: Transform, w: number, h: number): Point[] {
  const m = layerToCanvas(t, w, h);
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ].map((p) => apply(m, p));
}

/** Is canvas point `p` inside the layer's (rotated) bounding box? */
export function hitsBox(t: Transform, w: number, h: number, p: Point): boolean {
  if (t.scaleX === 0 || t.scaleY === 0) return false;
  const q = apply(invert(layerToCanvas(t, w, h)), p);
  return q.x >= 0 && q.x <= w && q.y >= 0 && q.y <= h;
}

/**
 * The topmost visible placed layer under canvas point `p`, with the groups it is in
 * (outermost first). Hidden groups hide their contents.
 */
export function layerAt(root: GroupLayer, p: Point): { layer: Layer; ancestors: GroupLayer[] } | null {
  const visit = (g: GroupLayer, ancestors: GroupLayer[]): { layer: Layer; ancestors: GroupLayer[] } | null => {
    for (let i = g.children.length - 1; i >= 0; i--) {
      const c = g.children[i];
      if (!c.visible) continue;
      if (c.kind === "group") {
        const hit = visit(c, [...ancestors, c]);
        if (hit) return hit;
        continue;
      }
      const box = layerBox(c);
      if (box && hitsBox(box.transform, box.width, box.height, p)) return { layer: c, ancestors };
    }
    return null;
  };
  return visit(root, []);
}

/** Which sides a scale handle moves: −1 = left/top, 1 = right/bottom, 0 = neither. */
export interface ScaleHandle {
  hx: -1 | 0 | 1;
  hy: -1 | 0 | 1;
}

/** Smallest size (canvas pixels) a drag can shrink a layer to, per axis. */
const MIN_SIZE = 1;

/**
 * Drag handle `h` of a layer that started at `start` to canvas point `p`, keeping
 * the opposite side (or corner) fixed. Corners scale proportionally, edges one
 * axis; `shift` swaps that: corners scale freely, and edges keep the aspect ratio
 * by scaling the other axis by the same factor about the centre line. Flips
 * (negative scales) are kept; dragging past the opposite side stops at a minimum
 * size rather than flipping.
 */
export function scaleTransform(
  start: Transform,
  w: number,
  h: number,
  handle: ScaleHandle,
  p: Point,
  shift: boolean,
): Transform {
  const cos = Math.cos(rad(start.rotation));
  const sin = Math.sin(rad(start.rotation));
  // The pointer in the layer's own (rotated, unscaled) axes, relative to its centre.
  const dx = p.x - start.x;
  const dy = p.y - start.y;
  const lx = cos * dx + sin * dy;
  const ly = -sin * dx + cos * dy;
  const W = w * Math.abs(start.scaleX);
  const H = h * Math.abs(start.scaleY);
  // Extent from the fixed side to the pointer, per axis.
  let nw = handle.hx ? handle.hx * lx + W / 2 : W;
  let nh = handle.hy ? handle.hy * ly + H / 2 : H;
  const corner = !!handle.hx && !!handle.hy;
  const kMin = Math.max(MIN_SIZE / W, MIN_SIZE / H);
  if (corner && !shift) {
    // Proportional: project the pointer onto the diagonal through the fixed corner.
    const k = Math.max(kMin, (nw * W + nh * H) / (W * W + H * H));
    nw = W * k;
    nh = H * k;
  } else if (!corner && shift) {
    // Edge with the aspect kept: the other axis follows, centred (its offset below is 0).
    const k = Math.max(kMin, handle.hx ? nw / W : nh / H);
    nw = W * k;
    nh = H * k;
  } else {
    nw = Math.max(MIN_SIZE, nw);
    nh = Math.max(MIN_SIZE, nh);
  }
  // The centre moves by half the growth, toward the dragged side(s).
  const ox = (handle.hx * (nw - W)) / 2;
  const oy = (handle.hy * (nh - H)) / 2;
  return {
    ...start,
    x: start.x + cos * ox - sin * oy,
    y: start.y + sin * ox + cos * oy,
    scaleX: Math.sign(start.scaleX || 1) * (nw / w),
    scaleY: Math.sign(start.scaleY || 1) * (nh / h),
  };
}

/** Wrap degrees into (−180, 180]. */
export function normalizeDegrees(deg: number): number {
  const r = ((deg % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
}

/**
 * Rotate about the layer's centre by the angle the pointer swept from `from` to
 * `to` (canvas points). With `snap`, the result lands on a multiple of `snap` degrees.
 */
export function rotateTransform(start: Transform, from: Point, to: Point, snap = 0): Transform {
  const a0 = Math.atan2(from.y - start.y, from.x - start.x);
  const a1 = Math.atan2(to.y - start.y, to.x - start.x);
  let rotation = start.rotation + ((a1 - a0) * 180) / Math.PI;
  if (snap) rotation = Math.round(rotation / snap) * snap;
  return { ...start, rotation: normalizeDegrees(rotation) };
}

/**
 * Mirror in canvas space (as seen with the layer's rotation), about its centre.
 * R(θ)·S flipped horizontally is R(−θ)·S with scaleX negated.
 */
export function flipTransform(t: Transform, axis: "horizontal" | "vertical"): Transform {
  return axis === "horizontal"
    ? { ...t, scaleX: -t.scaleX, rotation: normalizeDegrees(-t.rotation) }
    : { ...t, scaleY: -t.scaleY, rotation: normalizeDegrees(-t.rotation) };
}

/** Where handle `h` sits on the canvas: on the side(s) it moves, in the layer's rotated axes. */
export function handlePoint(t: Transform, w: number, h: number, handle: ScaleHandle): Point {
  const cos = Math.cos(rad(t.rotation));
  const sin = Math.sin(rad(t.rotation));
  const ox = (handle.hx * w * Math.abs(t.scaleX)) / 2;
  const oy = (handle.hy * h * Math.abs(t.scaleY)) / 2;
  return { x: t.x + cos * ox - sin * oy, y: t.y + sin * ox + cos * oy };
}

const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];

/**
 * The resize cursor for a handle. It goes by the handle's nominal direction
 * (corners at 45°, edges at 0° or 90°, whatever the layer's aspect), turned by
 * the layer's rotation and then by `canvasToScreen`, the linear part of canvas →
 * screen (the document's quarter turns and straighten). Handles sit on the box's
 * sides whatever the flips (see handlePoint), so flips don't change it.
 */
export function resizeCursor(handle: ScaleHandle, rotation: number, canvasToScreen: Affine = [1, 0, 0, 1, 0, 0]): string {
  const cos = Math.cos(rad(rotation));
  const sin = Math.sin(rad(rotation));
  const x = cos * handle.hx - sin * handle.hy;
  const y = sin * handle.hx + cos * handle.hy;
  const [a, b, c, d] = canvasToScreen;
  const deg = (Math.atan2(b * x + d * y, a * x + c * y) * 180) / Math.PI;
  return RESIZE_CURSORS[((Math.round(deg / 45) % 4) + 4) % 4];
}

/** Centred on the canvas, unrotated and unflipped, scaled to fit inside it. */
export function fitTransform(w: number, h: number, canvas: { width: number; height: number }): Transform {
  const s = Math.min(canvas.width / w, canvas.height / h);
  return { x: canvas.width / 2, y: canvas.height / 2, scaleX: s, scaleY: s, rotation: 0 };
}
