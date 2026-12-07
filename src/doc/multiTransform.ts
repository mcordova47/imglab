import { findLayer, ROOT_ID, setTransform, translateLayers, type Document } from "./document";
import type { Point } from "./geometry";
import { allLayers, isWithin, type GroupLayer, type Layer, type TextLayer, type Transform } from "./layers";
import { selectionBounds, type Bounds } from "./snap";
import { corners, layerBox, normalizeDegrees, scaleTransform, type LayerBox, type ScaleHandle } from "./transform";

/**
 * Pure math for transforming several layers at once on the canvas (the move
 * tool's shared box), aligning and distributing them, and picking layers with a
 * selection rectangle. All points are canvas pixels unless a name says otherwise.
 *
 * Edits go through `setTransform`, `translateLayers` and (for text) a function the
 * app provides, so anything those keep in step (such as masks) stays in step.
 */

/**
 * What a selection acts on as units: each selected layer once, without the whole
 * image, and without layers inside a group that is also selected (the group moves
 * them). In the order given.
 */
export function selectionUnits(root: GroupLayer, ids: readonly string[]): Layer[] {
  const wanted = [...new Set(ids)].filter((id) => id !== ROOT_ID);
  return wanted
    .filter((id) => !wanted.some((other) => other !== id && isWithin(root, id, other)))
    .map((id) => findLayer(root, id))
    .filter((l): l is Layer => !!l);
}

/** Every layer placed by a transform in these layers and their descendants, once. */
export function placedLayers(root: GroupLayer, ids: readonly string[]): Layer[] {
  const seen = new Set<string>();
  const out: Layer[] = [];
  for (const unit of selectionUnits(root, ids)) {
    for (const l of allLayers(unit)) {
      if (seen.has(l.id) || !layerBox(l)) continue;
      seen.add(l.id);
      out.push(l);
    }
  }
  return out;
}

/** An axis-aligned box as a `LayerBox` (unrotated, 1:1), so the single-layer handle math applies to it. */
export function boundsBox(b: Bounds): LayerBox {
  return {
    transform: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, scaleX: 1, scaleY: 1, rotation: 0 },
    width: b.maxX - b.minX,
    height: b.maxY - b.minY,
  };
}

/** The box's centre (what the shared box rotates about). */
export const boundsCentre = (b: Bounds): Point => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/**
 * The shared box after dragging scale handle `handle` to `p`: the same rules as a
 * single layer's (`scaleTransform`), with the opposite side or corner fixed.
 * `proportional` forces the aspect ratio to be kept (as for text), edges then
 * growing about the centre line.
 */
export function scaleBounds(from: Bounds, handle: ScaleHandle, p: Point, shift: boolean, proportional = false): Bounds {
  const box = boundsBox(from);
  const corner = !!handle.hx && !!handle.hy;
  const t = scaleTransform(box.transform, box.width, box.height, handle, p, proportional ? !corner : shift);
  const w = box.width * t.scaleX;
  const h = box.height * t.scaleY;
  return { minX: t.x - w / 2, minY: t.y - h / 2, maxX: t.x + w / 2, maxY: t.y + h / 2 };
}

/** Where canvas point `p` goes when box `from` is stretched onto box `to`. */
export function mapPoint(p: Point, from: Bounds, to: Bounds): Point {
  const kx = (to.maxX - to.minX) / (from.maxX - from.minX || 1);
  const ky = (to.maxY - to.minY) / (from.maxY - from.minY || 1);
  return { x: to.minX + (p.x - from.minX) * kx, y: to.minY + (p.y - from.minY) * ky };
}

/**
 * A layer's transform when the shared box `from` is stretched onto `to`. Its
 * centre maps with the box. Each of its own axes is scaled by how much that
 * direction stretches, and its rotation is kept: exact for unrotated layers and
 * quarter turns, and the nearest thing without skewing otherwise.
 */
export function scaledTransform(t: Transform, from: Bounds, to: Bounds): Transform {
  const kx = (to.maxX - to.minX) / (from.maxX - from.minX || 1);
  const ky = (to.maxY - to.minY) / (from.maxY - from.minY || 1);
  const c = mapPoint(t, from, to);
  const r = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return {
    ...t,
    x: c.x,
    y: c.y,
    scaleX: t.scaleX * Math.hypot(kx * cos, ky * sin),
    scaleY: t.scaleY * Math.hypot(kx * sin, ky * cos),
  };
}

/** Scale a text layer by `k` (by its font size), centred on canvas point `centre`. Provided by the app. */
export type ScaleText = (doc: Document, start: TextLayer, k: number, centre: Point) => Document;

/**
 * Stretch layers from the shared box `from` onto `to`. `layers` are the placed
 * layers as they were when the drag began (so a drag never accumulates error).
 * Text scales by its font size, by the geometric mean of the two factors.
 */
export function scaleLayers(doc: Document, layers: readonly Layer[], from: Bounds, to: Bounds, scaleText: ScaleText): Document {
  const kx = (to.maxX - to.minX) / (from.maxX - from.minX || 1);
  const ky = (to.maxY - to.minY) / (from.maxY - from.minY || 1);
  return layers.reduce((d, l) => {
    const box = layerBox(l);
    if (!box) return d;
    if (l.kind === "text") return scaleText(d, l, Math.sqrt(kx * ky), mapPoint(box.transform, from, to));
    return setTransform(d, l.id, scaledTransform(box.transform, from, to));
  }, doc);
}

/** Rotate layers (as they were when the drag began) by `degrees` about canvas point `centre`. */
export function rotateLayers(doc: Document, layers: readonly Layer[], centre: Point, degrees: number): Document {
  const r = (degrees * Math.PI) / 180;
  // Quarter turns exactly, so turning by 90° or back leaves no rounding behind.
  const quarter = degrees % 90 === 0;
  const cos = quarter ? Math.round(Math.cos(r)) : Math.cos(r);
  const sin = quarter ? Math.round(Math.sin(r)) : Math.sin(r);
  return layers.reduce((d, l) => {
    const box = layerBox(l);
    if (!box) return d;
    const t = box.transform;
    const dx = t.x - centre.x;
    const dy = t.y - centre.y;
    return setTransform(d, l.id, {
      ...t,
      x: centre.x + cos * dx - sin * dy,
      y: centre.y + sin * dx + cos * dy,
      rotation: normalizeDegrees(t.rotation + degrees),
    });
  }, doc);
}

// ── Align and distribute ─────────────────────────────────────────────────────

export type AlignEdge = "left" | "centre" | "right" | "top" | "middle" | "bottom";

/** The selection's units that have something placed in them, with their bounds (rotated layers by their bounding boxes). */
export function unitBounds(root: GroupLayer, ids: readonly string[]): { layer: Layer; bounds: Bounds }[] {
  return selectionUnits(root, ids)
    .map((layer) => ({ layer, bounds: selectionBounds([layer]) }))
    .filter((u): u is { layer: Layer; bounds: Bounds } => !!u.bounds);
}

/**
 * Line the selection up on one edge or centre line. Two or more units align to
 * the selection's bounds; a single one aligns to `frame` (the visible canvas).
 */
export function alignLayers(doc: Document, ids: readonly string[], edge: AlignEdge, frame: Bounds | null): Document {
  const units = unitBounds(doc.root, ids);
  if (!units.length) return doc;
  const target = units.length >= 2 ? selectionBounds(units.map((u) => u.layer)) : frame;
  if (!target) return doc;
  const horizontal = edge === "left" || edge === "centre" || edge === "right";
  const pick = (b: Bounds) => {
    const [min, max] = horizontal ? [b.minX, b.maxX] : [b.minY, b.maxY];
    return edge === "left" || edge === "top" ? min : edge === "right" || edge === "bottom" ? max : (min + max) / 2;
  };
  return units.reduce((d, u) => {
    const delta = pick(target) - pick(u.bounds);
    return horizontal ? translateLayers(d, [u.layer.id], delta, 0) : translateLayers(d, [u.layer.id], 0, delta);
  }, doc);
}

/**
 * Space three or more units evenly along an axis: the outermost stay, and the
 * gaps between neighbouring boxes (in order of their centres) become equal.
 */
export function distributeLayers(doc: Document, ids: readonly string[], axis: "x" | "y"): Document {
  const units = unitBounds(doc.root, ids);
  if (units.length < 3) return doc;
  const lo = (b: Bounds) => (axis === "x" ? b.minX : b.minY);
  const hi = (b: Bounds) => (axis === "x" ? b.maxX : b.maxY);
  const sorted = [...units].sort((a, b) => lo(a.bounds) + hi(a.bounds) - (lo(b.bounds) + hi(b.bounds)));
  const start = lo(sorted[0].bounds);
  const end = hi(sorted[sorted.length - 1].bounds);
  const sizes = sorted.reduce((s, u) => s + hi(u.bounds) - lo(u.bounds), 0);
  const gap = (end - start - sizes) / (sorted.length - 1);
  let at = start;
  return sorted.reduce((d, u) => {
    const delta = at - lo(u.bounds);
    at += hi(u.bounds) - lo(u.bounds) + gap;
    return axis === "x" ? translateLayers(d, [u.layer.id], delta, 0) : translateLayers(d, [u.layer.id], 0, delta);
  }, doc);
}

// ── Selection rectangle ──────────────────────────────────────────────────────

/** Do two convex polygons overlap (separating axis test)? Touching counts. */
function polygonsOverlap(a: readonly Point[], b: readonly Point[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const nx = q.y - p.y;
      const ny = p.x - q.x;
      const project = (pts: readonly Point[]) => pts.map((r) => r.x * nx + r.y * ny);
      const pa = project(a);
      const pb = project(b);
      if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
    }
  }
  return true;
}

/**
 * The visible placed layers a selection rectangle picks, bottom to top. `rect` is
 * in view pixels (as drawn on screen) and `toView` maps canvas pixels there, so it
 * works on turned and straightened documents. "contain" picks layers whose
 * (rotated) box is wholly inside; "intersect" picks any it touches. Hidden groups
 * hide their contents. Layers inside groups are picked themselves, as a click does.
 */
export function layersInRect(
  root: GroupLayer,
  rect: Bounds,
  toView: (p: Point) => Point,
  mode: "contain" | "intersect",
): string[] {
  const r = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  const out: string[] = [];
  const visit = (g: GroupLayer) => {
    for (const c of g.children) {
      if (!c.visible) continue;
      if (c.kind === "group") {
        visit(c);
        continue;
      }
      const box = layerBox(c);
      if (!box || box.transform.scaleX === 0 || box.transform.scaleY === 0) continue;
      const quad = corners(box.transform, box.width, box.height).map(toView);
      const hit =
        mode === "contain"
          ? quad.every((p) => p.x >= rect.minX && p.x <= rect.maxX && p.y >= rect.minY && p.y <= rect.maxY)
          : polygonsOverlap(quad, r);
      if (hit) out.push(c.id);
    }
  };
  visit(root);
  return out;
}
