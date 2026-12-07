import type { Point } from "../doc/geometry";
import type { FillRegion, RegionStep, ShapeRegion } from "../doc/paint";
import { docStore } from "../doc/store";
import { Observable } from "./observable";

/**
 * The pixel selection (marquee and lasso): editor state, not part of the document
 * and not undone, as in Affinity. It's the list of region steps that made it, in
 * canvas pixels (add a shape, subtract one, invert), so it maps straight onto a
 * fill op's region (src/doc/paint.ts) and stays crisp at any zoom. Empty means
 * nothing is selected.
 *
 * Applying it (src/commands/select.command.ts) makes `fill` ops: erase or fill a
 * paint layer, hide or reveal on a mask, or a new mask from it.
 */
export const pixelSelection = new Observable<readonly RegionStep[]>([]);

export const hasSelection = () => pixelSelection.get().length > 0;

/** The marquee tool's shape (M selects the tool, Shift+M switches the shape). */
export const marqueeShape = new Observable<"rect" | "ellipse">("rect");

// A different document (opened or new) starts with nothing selected.
let canvas = docStore.get().canvas;
docStore.subscribe(() => {
  const next = docStore.get().canvas;
  if (next === canvas) return;
  canvas = next;
  pixelSelection.set([]);
});

// ── Pure maths (unit-tested in selection.test.ts) ──────────────────────────────

/** How a new shape combines with the selection: Shift adds, ⌥ subtracts, neither replaces. */
export type SelectionMode = "replace" | "add" | "subtract";

export function modeFor(e: { shiftKey: boolean; altKey: boolean }): SelectionMode {
  return e.altKey ? "subtract" : e.shiftKey ? "add" : "replace";
}

/** The selection after combining `shape` into it. Subtracting from nothing leaves nothing. */
export function combine(steps: readonly RegionStep[], mode: SelectionMode, shape: ShapeRegion): readonly RegionStep[] {
  if (mode === "replace" || (mode === "add" && !steps.length)) return [{ op: "add", shape }];
  if (mode === "subtract" && !steps.length) return steps;
  return [...steps, { op: mode, shape }];
}

/** Swap selected and unselected. Inverting twice gives back the same list. */
export function invertSteps(steps: readonly RegionStep[]): readonly RegionStep[] {
  if (!steps.length) return steps;
  if (steps[steps.length - 1].op === "invert") return steps.slice(0, -1);
  return [...steps, { op: "invert" }];
}

/** The region to fill for a selection: the shape itself when it's just one, or null when there's none. */
export function selectionRegion(steps: readonly RegionStep[]): FillRegion | null {
  if (!steps.length) return null;
  const [first] = steps;
  if (steps.length === 1 && first.op === "add") return first.shape;
  return { kind: "combined", steps };
}

/** The far corner of a drag from `a` to `b`, made square (Shift), keeping the drag's direction. */
export function constrainSquare(a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: a.x + (dx < 0 ? -side : side), y: a.y + (dy < 0 ? -side : side) };
}

/** Points per full turn for an ellipse of radius `r` drawn as a polygon, within a tenth of a pixel. */
export function ellipseSegments(r: number): number {
  if (r <= 1) return 16;
  const n = Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - 0.1 / r)));
  return Math.min(1024, Math.max(32, n));
}

/**
 * A marquee dragged on screen from `a` to `b` (view pixels), as a canvas shape.
 * `toCanvas` maps view pixels to canvas pixels. When the document is shown
 * upright or turned by quarter turns, the screen box is a box on the canvas too:
 * a rect or ellipse. When it's straightened by some other angle, it's a polygon
 * (an ellipse finely enough that it stays within a tenth of a pixel). Null for a
 * box with no area.
 */
export function marqueeRegion(
  kind: "rect" | "ellipse",
  a: Point,
  b: Point,
  toCanvas: (p: Point) => Point,
): ShapeRegion | null {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  if (x1 - x0 < 1e-6 || y1 - y0 < 1e-6) return null;
  const corners = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ].map(toCanvas);
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const axisAligned = corners.every((p, i) => {
    const q = corners[(i + 1) % 4];
    return Math.abs(p.x - q.x) < 1e-6 || Math.abs(p.y - q.y) < 1e-6;
  });
  if (axisAligned) {
    const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
    return { kind, ...box };
  }
  if (kind === "rect") return { kind: "polygon", points: corners.flatMap((p) => [p.x, p.y]) };
  // An ellipse on screen, sampled there and mapped (the map is affine, so it stays an ellipse).
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const scale = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) / (x1 - x0);
  const n = ellipseSegments((Math.max(x1 - x0, y1 - y0) / 2) * scale);
  const points: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const p = toCanvas({ x: cx + ((x1 - x0) / 2) * Math.cos(t), y: cy + ((y1 - y0) / 2) * Math.sin(t) });
    points.push(p.x, p.y);
  }
  return { kind: "polygon", points };
}

/**
 * A lasso path made lighter: points closer than `tolerance` to the line through
 * their neighbours are dropped (Ramer–Douglas–Peucker), so the region shader has
 * few edges to test while the outline moves by less than `tolerance`.
 */
export function simplifyPath(points: readonly Point[], tolerance: number): Point[] {
  if (points.length <= 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = points[i];
    const b = points[j];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let worst = -1;
    let at = -1;
    for (let k = i + 1; k < j; k++) {
      const p = points[k];
      const d = len < 1e-9 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len;
      if (d > worst) {
        worst = d;
        at = k;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** A lasso path as a polygon region, or null if it encloses no area to speak of. */
export function lassoRegion(points: readonly Point[], tolerance: number): ShapeRegion | null {
  const simple = simplifyPath(points, tolerance);
  if (simple.length < 3) return null;
  let area = 0;
  for (let i = 0; i < simple.length; i++) {
    const p = simple[i];
    const q = simple[(i + 1) % simple.length];
    area += p.x * q.y - q.x * p.y;
  }
  if (Math.abs(area) / 2 < 1) return null;
  return { kind: "polygon", points: simple.flatMap((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]) };
}
