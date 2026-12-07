import type { Document } from "./document";
import { apply, compose, IDENTITY, type Affine } from "./geometry";
import {
  findLayer,
  newUid,
  ROOT_ID,
  updateLayer,
  type GroupLayer,
  type ImageRef,
  type Layer,
  type LayerMask,
  type PaintLayer,
  type Transform,
} from "./layers";
import { regionBounds } from "./region";
import { invert, invertible, maskFrame } from "./transform";

/**
 * Paint as data: the operations that make a paint layer's pixels or a layer
 * mask's grey levels. Plain JSON, kept in the document, so they undo and save
 * like everything else; the renderer turns a list of them into a canvas-size
 * texture (src/render/paint.ts), redrawing only the last op while it changes.
 *
 * Coordinates are in the space of the list the op is in: canvas pixels for a paint
 * layer and for the mask of a group or paint layer, and the layer's own space
 * (`layerFrame` in transform.ts) for the mask of an image or text layer, so that
 * mask moves, scales, rotates and flips with its layer (a "linked" mask). An op
 * may carry `space`, an affine map from its own coordinates into the list's
 * space: tools draw in canvas pixels, and `appendPaintOp` stores what they draw
 * with the inverse of the layer's placement at that moment, which is exact for
 * every kind of op (a round brush on a squashed layer squashes with it).
 *
 * Colours are sRGB hex. On a mask, colours are read as grey levels (white
 * reveals, black hides) and `erase` goes back to the mask's starting state.
 *
 * New op types: add a variant to `PaintOp` here and a case to the renderer's
 * `drawOp` (src/render/paint.ts). New fill regions: a `FillRegion` variant and a
 * case in the region shader.
 */

/** `paint` draws colour (source-over); `erase` removes (destination-out). */
export type PaintMode = "paint" | "erase";

/**
 * A brush stroke: round stamps along a path. The whole stroke is drawn at full
 * strength first and then applied at `opacity`, so stamps overlapping within one
 * stroke don't build up past it.
 */
interface OpBase {
  id: string;
  /**
   * Maps the op's coordinates into the space of its list (see above); absent
   * means they're in it already. Sizes (a stroke's diameter) map with it.
   */
  space?: Affine;
}

export interface StrokeOp extends OpBase {
  type: "stroke";
  mode: PaintMode;
  color: string;
  /** Brush diameter in canvas px. */
  size: number;
  /** 0 (soft, fades from the centre) … 1 (hard edge). */
  hardness: number;
  /** 0..1. */
  opacity: number;
  /** Distance between stamps as a fraction of `size` (0.1 = every tenth of the diameter). */
  spacing: number;
  /** Flat [x0, y0, x1, y1, …] in canvas px. */
  points: readonly number[];
  /** One 0..1 value per point, kept for tablets later; not drawn yet. */
  pressure?: readonly number[];
}

/** One shape of the canvas: everything, a rectangle, an ellipse, or a closed polygon. */
export type ShapeRegion =
  | { kind: "all" }
  | { kind: "rect"; x: number; y: number; width: number; height: number }
  | { kind: "ellipse"; x: number; y: number; width: number; height: number }
  /**
   * A closed polygon (a lasso), flat [x0, y0, x1, y1, …] in canvas px. A
   * self-crossing outline fills by the nonzero rule, so a loop stays filled.
   */
  | { kind: "polygon"; points: readonly number[] };

/**
 * A step of a combined region (a selection, src/app/selection.ts): add a shape,
 * subtract one, or invert everything so far. Coverage starts at 0 and each step
 * changes it in order (add c + s − c·s, subtract c·(1 − s), invert 1 − c), so
 * antialiased edges compose.
 */
export type RegionStep = { op: "add" | "subtract"; shape: ShapeRegion } | { op: "invert" };

/**
 * A region of the canvas, for fills: a shape, or shapes combined in order (a
 * selection made with Shift and ⌥, or inverted). New kinds add a variant here and
 * a case in the renderer's region shader (src/render/paint.ts).
 */
export type FillRegion = ShapeRegion | { kind: "combined"; steps: readonly RegionStep[] };

/** Fill a region with a colour (or erase it). */
export interface FillOp extends OpBase {
  type: "fill";
  mode: PaintMode;
  color: string;
  opacity: number;
  region: FillRegion;
}

/**
 * Draw stored pixels (a source, saved with the project like an image layer's) at
 * a placement: imported pixels such as a subject cutout's mask, or a rasterized
 * result. Drawn source-over at `opacity`; on a mask its grey levels are the mask.
 */
export interface RasterOp extends OpBase {
  type: "raster";
  source: ImageRef;
  /** Where the source's centre goes, as an image layer's transform. */
  transform: Transform;
  opacity: number;
}

export type PaintOp = StrokeOp | FillOp | RasterOp;

/** How a mask starts, before its ops: everything shown, or everything hidden. */
export type MaskBase = "reveal" | "hide";

// ── Construction ──────────────────────────────────────────────────────────────

export interface StrokeStyle {
  mode: PaintMode;
  color: string;
  size: number;
  hardness: number;
  opacity: number;
  spacing: number;
}

export const DEFAULT_STROKE: StrokeStyle = {
  mode: "paint",
  color: "#000000",
  size: 40,
  hardness: 0.8,
  opacity: 1,
  spacing: 0.1,
};

/** Round to 1/100 px: plenty for drawing, and keeps saved strokes short. */
const round = (v: number) => Math.round(v * 100) / 100;

/** A stroke starting at (x, y). Grow it with `extendStroke`. */
export function strokeOp(style: Partial<StrokeStyle>, x: number, y: number): StrokeOp {
  return { type: "stroke", id: newUid("paint"), ...DEFAULT_STROKE, ...style, points: [round(x), round(y)] };
}

/** The stroke with one more point (a new object; the old one is unchanged). */
export function extendStroke(op: StrokeOp, x: number, y: number, pressure?: number): StrokeOp {
  const next: StrokeOp = { ...op, points: [...op.points, round(x), round(y)] };
  if (pressure !== undefined || op.pressure) {
    const before = op.pressure ?? new Array(op.points.length / 2).fill(1);
    next.pressure = [...before, round(pressure ?? 1)];
  }
  return next;
}

export function fillOp(region: FillRegion, color: string, opacity = 1, mode: PaintMode = "paint"): FillOp {
  return { type: "fill", id: newUid("paint"), mode, color, opacity, region };
}

export function rasterOp(source: ImageRef, transform: Transform, opacity = 1): RasterOp {
  return { type: "raster", id: newUid("paint"), source, transform, opacity };
}

export function emptyMask(base: MaskBase = "reveal"): LayerMask {
  return { enabled: true, base, ops: [] };
}

// ── Where paint goes ──────────────────────────────────────────────────────────

/**
 * What a list of paint ops draws into: a paint layer's pixels, or a layer's mask.
 * Tools keep one of these as their target and edit through the functions below.
 * `appendPaintOp` and `replacePaintOp` take ops in canvas pixels, as tools draw
 * them, and store them in the target's space.
 */
export interface PaintTarget {
  layerId: string;
  mask: boolean;
}

/** The target's ops, or null if there's no such paint layer or mask. */
export function paintOpsOf(doc: Document, target: PaintTarget): readonly PaintOp[] | null {
  const layer = findLayer(doc.root, target.layerId);
  if (!layer) return null;
  if (target.mask) return layer.mask?.ops ?? null;
  return layer.kind === "paint" ? layer.paint : null;
}

function editOps(doc: Document, target: PaintTarget, fn: (ops: readonly PaintOp[]) => readonly PaintOp[]): Document {
  const ops = paintOpsOf(doc, target);
  if (!ops) return doc;
  const next = fn(ops);
  if (next === ops) return doc;
  const root = updateLayer(doc.root, target.layerId, (l) => {
    if (target.mask) return { ...l, mask: { ...l.mask!, ops: next } };
    return { ...(l as PaintLayer), paint: next };
  });
  return { ...doc, root };
}

/**
 * The affine from canvas pixels into the space of `target`'s ops (identity for
 * canvas-space lists), or null if the layer is collapsed to nothing.
 */
export function targetSpace(doc: Document, target: PaintTarget): Affine | null {
  const layer = target.mask ? findLayer(doc.root, target.layerId) : null;
  const frame = layer && maskFrame(layer);
  if (!frame) return IDENTITY;
  return invertible(frame) ? invert(frame) : null;
}

const sameAffine = (a: Affine, b: Affine) => a.every((v, i) => v === b[i]);

/** `op` with its coordinates mapped by `m` as well (into another space). */
export function inSpace<T extends PaintOp>(op: T, m: Affine): T {
  if (sameAffine(m, IDENTITY)) return op;
  // (+ 0 turns −0 into 0, so a saved and reopened document is equal to the original.)
  const space = (op.space ? compose(op.space, m) : m).map((v) => v + 0) as unknown as Affine;
  if (sameAffine(space, IDENTITY)) {
    const { space: _drop, ...rest } = op;
    return rest as T;
  }
  return { ...op, space };
}

/** An op in canvas pixels, as it's stored in `target` (see `targetSpace`). Null if it can't go there. */
function toTarget<T extends PaintOp>(doc: Document, target: PaintTarget, op: T): T | null {
  const m = targetSpace(doc, target);
  return m && inSpace(op, m);
}

/** Add an op on top (e.g. a stroke starting), given in canvas pixels. */
export function appendPaintOp(doc: Document, target: PaintTarget, op: PaintOp): Document {
  const stored = toTarget(doc, target, op);
  return stored ? editOps(doc, target, (ops) => [...ops, stored]) : doc;
}

/**
 * Replace the op with `op.id` (e.g. the stroke being drawn, with one more point),
 * given in canvas pixels. Replacing the last op is what the renderer redraws cheaply.
 */
export function replacePaintOp(doc: Document, target: PaintTarget, op: PaintOp): Document {
  const stored = toTarget(doc, target, op);
  if (!stored) return doc;
  return editOps(doc, target, (ops) => {
    const i = ops.findIndex((o) => o.id === op.id);
    if (i < 0 || ops[i] === stored) return ops;
    return [...ops.slice(0, i), stored, ...ops.slice(i + 1)];
  });
}

export function removePaintOp(doc: Document, target: PaintTarget, id: string): Document {
  return editOps(doc, target, (ops) => (ops.some((o) => o.id === id) ? ops.filter((o) => o.id !== id) : ops));
}

/**
 * Replace all of the target's ops (e.g. "clear", or a rasterize that collapses
 * them into one raster op). Unlike appending, `ops` are taken as stored: in the
 * target's space.
 */
export function setPaintOps(doc: Document, target: PaintTarget, ops: readonly PaintOp[]): Document {
  return editOps(doc, target, (old) => (old === ops ? old : ops));
}

// ── Masks ─────────────────────────────────────────────────────────────────────

function editMask(doc: Document, layerId: string, fn: (mask: LayerMask | undefined) => LayerMask | undefined): Document {
  if (layerId === ROOT_ID) return doc;
  const layer = findLayer(doc.root, layerId);
  if (!layer) return doc;
  const mask = fn(layer.mask);
  if (mask === layer.mask) return doc;
  const root = updateLayer(doc.root, layerId, (l) => {
    if (mask) return { ...l, mask };
    const { mask: _drop, ...rest } = l;
    return rest as Layer;
  });
  return { ...doc, root };
}

/** Give a layer (not the whole image) a mask, revealing or hiding everything. No change if it has one. */
export function addMask(doc: Document, layerId: string, base: MaskBase = "reveal"): Document {
  return editMask(doc, layerId, (m) => m ?? emptyMask(base));
}

export function deleteMask(doc: Document, layerId: string): Document {
  return editMask(doc, layerId, () => undefined);
}

export function setMaskEnabled(doc: Document, layerId: string, enabled: boolean): Document {
  return editMask(doc, layerId, (m) => (m && m.enabled !== enabled ? { ...m, enabled } : m));
}

/** Swap what the mask shows and hides. */
export function setMaskInverted(doc: Document, layerId: string, inverted: boolean): Document {
  return editMask(doc, layerId, (m) => {
    if (!m || !!m.inverted === inverted) return m;
    if (inverted) return { ...m, inverted };
    const { inverted: _drop, ...rest } = m;
    return rest;
  });
}

/**
 * A mask whose layer's frame (see `maskFrame`) changes from `from` to `to`, with
 * its ops re-expressed so they land where `canvasMap` (canvas → canvas; default:
 * where they were) puts them. Exact for every op, since only their `space` changes.
 * Text uses it: an edit that keeps the text's anchor keeps the mask where it is,
 * and scaling with the move tool (which changes the font size) scales it too.
 */
export function remapMask(mask: LayerMask, from: Affine, to: Affine, canvasMap: Affine = IDENTITY): LayerMask {
  if (!invertible(to)) return mask;
  const m = compose(compose(from, canvasMap), invert(to));
  const ops = mask.ops.map((op) => inSpace(op, m));
  return ops.every((op, i) => op === mask.ops[i]) ? mask : { ...mask, ops };
}

/**
 * Masks of image and text layers saved before masks were linked (project format 1)
 * were in canvas pixels; this puts their ops into the layer's space, unchanged on
 * the canvas. Returns `root` itself if there was nothing to convert.
 */
export function linkCanvasMasks(root: GroupLayer): GroupLayer {
  const visit = (l: Layer): Layer => {
    if (l.kind === "group") {
      const children = l.children.map(visit);
      return children.every((c, i) => c === l.children[i]) ? l : { ...l, children };
    }
    const frame = l.mask && maskFrame(l);
    if (!frame || !invertible(frame)) return l;
    const back = invert(frame);
    return { ...l, mask: { ...l.mask!, ops: l.mask!.ops.map((op) => inSpace(op, back)) } };
  };
  return visit(root) as GroupLayer;
}

/**
 * For loading: a paint layer without a `paint` list gets an empty one, and a mask
 * that isn't a mask (no `ops` list) is dropped. Returns `root` itself if all is well.
 */
export function normalizePaint(root: GroupLayer): GroupLayer {
  const visit = (l: Layer): Layer => {
    let next = l;
    if (next.kind === "paint" && !Array.isArray(next.paint)) next = { ...next, paint: [] };
    if (next.mask !== undefined && !(next.mask && Array.isArray(next.mask.ops))) {
      const { mask: _drop, ...rest } = next;
      next = rest as Layer;
    }
    if (next.kind !== "group") return next;
    const g = next;
    const children = g.children.map(visit);
    return children.every((c, i) => c === g.children[i]) ? g : { ...g, children };
  };
  return visit(root) as GroupLayer;
}

// ── Queries ───────────────────────────────────────────────────────────────────

/** The sources raster ops use, in paint layers and masks (each once), for saving. */
export function paintSources(root: GroupLayer): ImageRef[] {
  const byId = new Map<string, ImageRef>();
  const visit = (l: Layer) => {
    const ops = [...(l.kind === "paint" ? l.paint : []), ...(l.mask?.ops ?? [])];
    for (const op of ops) if (op.type === "raster") byId.set(op.source.id, op.source);
    if (l.kind === "group") l.children.forEach(visit);
  };
  visit(root);
  return [...byId.values()];
}

/**
 * The stamp centres along a stroke's path, as flat [x, y, …]: one at the first
 * point, then one every `spacing × size` px (at least half a pixel) along the
 * polyline, carrying the leftover distance across segments so spacing stays even.
 */
export function strokeStamps(op: StrokeOp): Float32Array<ArrayBuffer> {
  const p = op.points;
  const n = p.length >> 1;
  if (!n) return new Float32Array(0);
  const step = Math.max(0.5, op.spacing * op.size);
  const out: number[] = [p[0], p[1]];
  let carry = 0; // distance travelled since the last stamp
  for (let i = 1; i < n; i++) {
    const x0 = p[2 * i - 2];
    const y0 = p[2 * i - 1];
    const dx = p[2 * i] - x0;
    const dy = p[2 * i + 1] - y0;
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    let d = step - carry;
    while (d <= len) {
      out.push(x0 + (dx * d) / len, y0 + (dy * d) / len);
      d += step;
    }
    carry = len - (d - step);
  }
  return new Float32Array(out);
}

/**
 * True for a region with no edge of its own to bound it (everything, or anything
 * after an invert): it covers the whole canvas, in whatever space it's drawn.
 */
const unbounded = (r: FillRegion): boolean =>
  r.kind === "all" || (r.kind === "combined" && r.steps.some((s) => s.op === "invert" || s.shape.kind === "all"));

/**
 * The canvas rectangle an op can touch (clipped to the canvas), or null if none.
 * `frame` maps the space of the op's list to canvas pixels (a linked mask's layer
 * frame; identity for canvas-space lists).
 */
export function paintOpBounds(
  op: PaintOp,
  canvas: { width: number; height: number },
  frame: Affine = IDENTITY,
): { x: number; y: number; width: number; height: number } | null {
  let x0: number, y0: number, x1: number, y1: number;
  /** Margin in canvas px around the shape, for antialiasing. */
  let pad: number;
  if (op.type === "stroke") {
    if (!op.points.length) return null;
    const r = op.size / 2;
    x0 = y0 = Infinity;
    x1 = y1 = -Infinity;
    for (let i = 0; i < op.points.length; i += 2) {
      x0 = Math.min(x0, op.points[i] - r);
      x1 = Math.max(x1, op.points[i] + r);
      y0 = Math.min(y0, op.points[i + 1] - r);
      y1 = Math.max(y1, op.points[i + 1] + r);
    }
    pad = 2;
  } else if (op.type === "fill" && !unbounded(op.region)) {
    const b = regionBounds(op.region, canvas);
    if (!b) return null;
    [x0, y0, x1, y1] = [b.x0, b.y0, b.x1, b.y1];
    pad = 1;
  } else {
    [x0, y0, x1, y1] = [0, 0, canvas.width, canvas.height];
    pad = 0;
  }
  const m = op.space ? compose(op.space, frame) : frame;
  if (pad && !sameAffine(m, IDENTITY)) {
    const pts = [apply(m, { x: x0, y: y0 }), apply(m, { x: x1, y: y0 }), apply(m, { x: x1, y: y1 }), apply(m, { x: x0, y: y1 })];
    [x0, x1] = [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x))];
    [y0, y1] = [Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))];
    if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  }
  [x0, y0, x1, y1] = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  const ix0 = Math.max(0, Math.floor(x0));
  const iy0 = Math.max(0, Math.floor(y0));
  const ix1 = Math.min(canvas.width, Math.ceil(x1));
  const iy1 = Math.min(canvas.height, Math.ceil(y1));
  return ix1 > ix0 && iy1 > iy0 ? { x: ix0, y: iy0, width: ix1 - ix0, height: iy1 - iy0 } : null;
}
