import type { Point } from "./geometry";
import { allLayers, type GroupLayer, type Layer, type Transform } from "./layers";
import { corners, handlePoint, layerBox, normalizeDegrees, scaleTransform, type ScaleHandle } from "./transform";

/**
 * Snapping for the move tool: pure math, no DOM. All values are canvas pixels.
 *
 * Moving or scaling lines the selection's axis-aligned bounds up with the canvas
 * frame's edges and centre lines and with the same lines of every other visible
 * layer. x and y snap independently, each to the nearest line within the
 * threshold. Matched lines come back as guides to draw.
 */

/** An axis-aligned box in canvas pixels. */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A line something can snap to, and how far it reaches along the other axis (for its guide). */
export interface SnapLine {
  value: number;
  from: number;
  to: number;
}

/** Vertical lines (`x`, at an x value) and horizontal lines (`y`). */
export interface SnapCandidates {
  x: SnapLine[];
  y: SnapLine[];
}

/** A guide to draw: `axis: "x"` is a vertical line at x = `value` from y = `from` to `to`. */
export interface SnapGuide extends SnapLine {
  axis: "x" | "y";
}

/** Two lines closer than this count as the same line. */
const SAME = 1e-6;

/** Rotation snaps to the nearest quarter turn within this many degrees. */
export const ROTATION_SNAP_DEGREES = 2;

export function boundsOfPoints(points: Point[]): Bounds {
  return {
    minX: Math.min(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)),
    maxX: Math.max(...points.map((p) => p.x)),
    maxY: Math.max(...points.map((p) => p.y)),
  };
}

/** The axis-aligned bounds of a placed layer (of its rotated box), or null for groups. */
export function layerBounds(l: Layer): Bounds | null {
  const box = layerBox(l);
  return box ? boundsOfPoints(corners(box.transform, box.width, box.height)) : null;
}

/** The union of the bounds of every placed layer in these layers (and their descendants). */
export function selectionBounds(layers: readonly Layer[]): Bounds | null {
  const all = layers.flatMap(allLayers).map(layerBounds).filter((b): b is Bounds => !!b);
  if (!all.length) return null;
  return {
    minX: Math.min(...all.map((b) => b.minX)),
    minY: Math.min(...all.map((b) => b.minY)),
    maxX: Math.max(...all.map((b) => b.maxX)),
    maxY: Math.max(...all.map((b) => b.maxY)),
  };
}

/** A box's left, centre and right (x) or top, middle and bottom (y), each spanning the box. */
function boxLines(b: Bounds): SnapCandidates {
  return {
    x: [b.minX, (b.minX + b.maxX) / 2, b.maxX].map((value) => ({ value, from: b.minY, to: b.maxY })),
    y: [b.minY, (b.minY + b.maxY) / 2, b.maxY].map((value) => ({ value, from: b.minX, to: b.maxX })),
  };
}

/**
 * What can be snapped to: the frame's edges and centre lines (the visible canvas,
 * in canvas pixels), and those of every visible placed layer that isn't being
 * moved. `exclude` are the moving layers; their descendants are excluded too.
 * Hidden groups hide their contents.
 */
export function snapCandidates(root: GroupLayer, frame: Bounds, exclude: readonly string[]): SnapCandidates {
  const out = boxLines(frame);
  const skip = new Set(exclude);
  const visit = (g: GroupLayer) => {
    for (const c of g.children) {
      if (!c.visible || skip.has(c.id)) continue;
      if (c.kind === "group") {
        visit(c);
        continue;
      }
      const b = layerBounds(c);
      if (!b) continue;
      const lines = boxLines(b);
      out.x.push(...lines.x);
      out.y.push(...lines.y);
    }
  };
  visit(root);
  return out;
}

/**
 * The candidate nearest to any of `lines` once they're shifted by `offset`, within
 * `threshold`: the offset that puts that line exactly on it (computed from the
 * unshifted line, so it's the same exact number wherever the pointer is).
 */
function nearest(lines: number[], offset: number, candidates: SnapLine[], threshold: number): number | null {
  let best: { gap: number; offset: number } | null = null;
  for (const v of lines) {
    for (const c of candidates) {
      const gap = Math.abs(c.value - (v + offset));
      if (gap <= threshold && (!best || gap < best.gap)) best = { gap, offset: c.value - v };
    }
  }
  return best ? best.offset : null;
}

/**
 * Guides for the lines of `box` (the result) that sit on candidates. `xs`/`ys` say
 * which of the box's lines count (0 = min, 1 = centre, 2 = max). Each guide spans
 * the box and every candidate on that line.
 */
export function guidesFor(
  box: Bounds,
  candidates: SnapCandidates,
  xs: number[] = [0, 1, 2],
  ys: number[] = [0, 1, 2],
  tolerance = SAME,
): SnapGuide[] {
  const own = boxLines(box);
  const guides: SnapGuide[] = [];
  for (const axis of ["x", "y"] as const) {
    const which = axis === "x" ? xs : ys;
    for (const i of which) {
      const line = own[axis][i];
      const hits = candidates[axis].filter((c) => Math.abs(c.value - line.value) <= tolerance);
      if (!hits.length) continue;
      if (guides.some((g) => g.axis === axis && Math.abs(g.value - line.value) <= tolerance)) continue;
      guides.push({
        axis,
        value: hits[0].value,
        from: Math.min(line.from, ...hits.map((h) => h.from)),
        to: Math.max(line.to, ...hits.map((h) => h.to)),
      });
    }
  }
  return guides;
}

const moved = (b: Bounds, dx: number, dy: number): Bounds => ({
  minX: b.minX + dx,
  minY: b.minY + dy,
  maxX: b.maxX + dx,
  maxY: b.maxY + dy,
});

/**
 * Snap a move. `box` is the moving selection's bounds when the drag started and
 * (`dx`, `dy`) the pointer's offset since then. An axis with a candidate within
 * `threshold` gets the offset that puts the nearest of the box's three lines
 * exactly on it (`snappedX`/`snappedY`); the other axis keeps the pointer's.
 */
export function snapMove(
  box: Bounds,
  dx: number,
  dy: number,
  candidates: SnapCandidates,
  threshold: number,
): { dx: number; dy: number; snappedX: boolean; snappedY: boolean; guides: SnapGuide[] } {
  const own = boxLines(box);
  const ox = nearest(own.x.map((l) => l.value), dx, candidates.x, threshold);
  const oy = nearest(own.y.map((l) => l.value), dy, candidates.y, threshold);
  const ndx = ox ?? dx;
  const ndy = oy ?? dy;
  const result = moved(box, ndx, ndy);
  return {
    dx: ndx,
    dy: ndy,
    snappedX: ox !== null,
    snappedY: oy !== null,
    guides: guidesFor(result, candidates, ox !== null ? [0, 1, 2] : [], oy !== null ? [0, 1, 2] : []),
  };
}

/** Is `deg` a whole number of quarter turns? */
const isQuarter = (deg: number) => {
  const q = normalizeDegrees(deg) / 90;
  return Math.abs(q - Math.round(q)) < 1e-9;
};

/**
 * The canvas directions a scale handle moves: for each canvas axis, −1 (the
 * min side), 1 (the max side) or 0 (that axis isn't dragged directly). Null when
 * the layer isn't at a quarter turn, where its sides aren't canvas lines.
 */
export function draggedSides(t: Transform, handle: ScaleHandle): { x: -1 | 0 | 1; y: -1 | 0 | 1 } | null {
  if (!isQuarter(t.rotation)) return null;
  const r = (t.rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(r));
  const sin = Math.round(Math.sin(r));
  return {
    x: Math.sign(cos * handle.hx - sin * handle.hy) as -1 | 0 | 1,
    y: Math.sign(sin * handle.hx + cos * handle.hy) as -1 | 0 | 1,
  };
}

/**
 * Snap a scale drag by moving the pointer: returns the pointer to use instead of
 * `p`, for `scaleTransform` (or text's `scaleTextLayer`), so the dragged edge(s)
 * land on candidates. `proportional` is whether this drag keeps the aspect ratio
 * (corners without Shift, edges with Shift, and text always). Free scaling snaps
 * each dragged side on its own; proportional scaling snaps the one side that's
 * closest and lets the other follow, so it stays proportional. Only layers at a
 * quarter turn snap (otherwise their sides aren't canvas lines).
 */
export function snapScalePointer(
  start: Transform,
  w: number,
  h: number,
  handle: ScaleHandle,
  p: Point,
  shift: boolean,
  proportional: boolean,
  candidates: SnapCandidates,
  threshold: number,
): { p: Point; sides: { x: number; y: number } } {
  const none = { p, sides: { x: 0, y: 0 } };
  const sides = draggedSides(start, handle);
  if (!sides) return none;
  const box = boundsOfPoints(corners(scaleTransform(start, w, h, handle, p, shift), w, h));
  const edge = (axis: "x" | "y") => {
    const s = sides[axis];
    if (!s) return null;
    const value = axis === "x" ? (s > 0 ? box.maxX : box.minX) : s > 0 ? box.maxY : box.minY;
    const d = nearest([value], 0, candidates[axis], threshold);
    return d === null ? null : { d, value: value + d };
  };
  const ex = edge("x");
  const ey = edge("y");
  if (!proportional) {
    return {
      p: { x: p.x + (ex?.d ?? 0), y: p.y + (ey?.d ?? 0) },
      sides: { x: ex ? sides.x : 0, y: ey ? sides.y : 0 },
    };
  }
  // Proportional: the closer side decides the scale factor, and the other follows.
  const axis = ex && (!ey || Math.abs(ex.d) <= Math.abs(ey.d)) ? "x" : ey ? "y" : null;
  if (!axis) return none;
  const target = (axis === "x" ? ex : ey)!.value;
  const fixed = handlePoint(start, w, h, { hx: -handle.hx, hy: -handle.hy } as ScaleHandle);
  const grip = handlePoint(start, w, h, handle);
  const k = (target - fixed[axis]) / (grip[axis] - fixed[axis]);
  if (!(k > 0)) return none;
  return {
    p: { x: fixed.x + k * (grip.x - fixed.x), y: fixed.y + k * (grip.y - fixed.y) },
    sides: { x: axis === "x" ? sides.x : 0, y: axis === "y" ? sides.y : 0 },
  };
}

/**
 * Guides for a scaled layer: its dragged sides (`sides`, from snapScalePointer)
 * that sit on candidates, within `tolerance` (text snaps only to its font size's
 * steps, so it needs a little).
 */
export function scaleGuides(box: Bounds, sides: { x: number; y: number }, candidates: SnapCandidates, tolerance = SAME): SnapGuide[] {
  const pick = (s: number) => (s < 0 ? [0] : s > 0 ? [2] : []);
  return guidesFor(box, candidates, pick(sides.x), pick(sides.y), tolerance);
}

/** A gentle pull to the nearest quarter turn (0°, 90°, 180°, 270°) within `tolerance` degrees. */
export function snapRotation(deg: number, tolerance = ROTATION_SNAP_DEGREES): number {
  const q = Math.round(deg / 90) * 90;
  return Math.abs(deg - q) <= tolerance ? normalizeDegrees(q) : deg;
}
