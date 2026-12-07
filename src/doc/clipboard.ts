import {
  addLayerAbove,
  allLayers,
  findLayer,
  isWithin,
  newUid,
  ROOT_ID,
  type Document,
  type ImageRef,
  type Layer,
  type Transform,
} from "./document";
import type { FillRegion, PaintOp } from "./paint";
import { regionBounds } from "./region";

/**
 * Copy and paste as pure logic (no GPU, no pasteboard), unit-tested in
 * clipboard.test.ts. The editor side is src/app/clipboard.ts.
 */

/** Whole canvas pixels. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The pixels a selection touches, on the canvas: its bounds, out to whole pixels, clipped. Null if none. */
export function selectionRect(region: FillRegion, canvas: { width: number; height: number }): PixelRect | null {
  const b = regionBounds(region, canvas);
  if (!b) return null;
  const x0 = Math.max(0, Math.floor(b.x0));
  const y0 = Math.max(0, Math.floor(b.y0));
  const x1 = Math.min(canvas.width, Math.ceil(b.x1));
  const y1 = Math.min(canvas.height, Math.ceil(b.y1));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** The box of pixels with any alpha in RGBA data, or null if all are transparent. */
export function opaqueBounds(data: Uint8Array | Uint8ClampedArray, width: number, height: number): PixelRect | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (!data[row + x * 4 + 3]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** RGBA data cut down to `rect`. */
export function cropPixels(data: Uint8Array, width: number, rect: PixelRect): Uint8Array {
  const out = new Uint8Array(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y++) {
    const from = ((rect.y + y) * width + rect.x) * 4;
    out.set(data.subarray(from, from + rect.width * 4), y * rect.width * 4);
  }
  return out;
}

/**
 * The layers a layer copy takes, bottom to top as in the document: the selected
 * ones, not the whole image, and not a layer inside a group that's also copied.
 */
export function layersToCopy(doc: Document, ids: readonly string[]): Layer[] {
  const chosen = new Set(ids.filter((id) => id !== ROOT_ID && findLayer(doc.root, id)));
  for (const id of chosen) {
    if ([...chosen].some((other) => other !== id && isWithin(doc.root, id, other))) chosen.delete(id);
  }
  return allLayers(doc.root).filter((l) => chosen.has(l.id));
}

/** Every image source the layers draw: image layers' and raster paint ops' (in paint layers and masks), once each. */
export function layerSources(layers: readonly Layer[]): ImageRef[] {
  const byId = new Map<string, ImageRef>();
  for (const l of layers.flatMap(allLayers)) {
    if (l.kind === "image") byId.set(l.source.id, l.source);
    for (const op of [...(l.kind === "paint" ? l.paint : []), ...(l.mask?.ops ?? [])]) {
      if (op.type === "raster") byId.set(op.source.id, op.source);
    }
  }
  return [...byId.values()];
}

const remapOps = (ops: readonly PaintOp[], sources: ReadonlyMap<string, ImageRef>): readonly PaintOp[] =>
  ops.some((op) => op.type === "raster" && sources.has(op.source.id))
    ? ops.map((op) => (op.type === "raster" && sources.has(op.source.id) ? { ...op, source: sources.get(op.source.id)! } : op))
    : ops;

/**
 * A pasted copy of a layer: new layer ids and op uids (as duplicating makes), and
 * image sources swapped for `sources` (old id → new ref) where given: a paste in
 * another document re-adds the pixels under new ids.
 */
export function pastedLayer(l: Layer, sources: ReadonlyMap<string, ImageRef> = new Map()): Layer {
  const ops = l.ops.map((o) => ({ ...o, uid: newUid("op") }));
  const mask = l.mask && { ...l.mask, ops: remapOps(l.mask.ops, sources) };
  const common = { ...(mask ? { mask } : {}), ops };
  switch (l.kind) {
    case "group":
      return { ...l, ...common, id: newUid("group"), children: l.children.map((c) => pastedLayer(c, sources)) };
    case "image":
      return { ...l, ...common, id: newUid("layer"), source: sources.get(l.source.id) ?? l.source };
    case "paint":
      return { ...l, ...common, id: newUid("paint"), paint: remapOps(l.paint, sources) };
    case "text":
      return { ...l, ...common, id: newUid("text") };
  }
}

/**
 * Paste copies of `layers` (bottom to top) just above `anchorId`, in order, keeping
 * their placement. Returns the document and the copies' ids.
 */
export function pasteLayers(
  doc: Document,
  layers: readonly Layer[],
  anchorId: string,
  sources: ReadonlyMap<string, ImageRef> = new Map(),
): { doc: Document; ids: string[] } {
  const ids: string[] = [];
  let anchor = findLayer(doc.root, anchorId) ? anchorId : ROOT_ID;
  for (const l of layers) {
    const copy = pastedLayer(l, sources);
    doc = addLayerAbove(doc, copy, anchor);
    anchor = copy.id;
    ids.push(copy.id);
  }
  return { doc, ids };
}

/**
 * Where pasted pixels go: where they were copied from (`rect`, canvas pixels), so
 * a paste lands on the copied area. ⌘V centres them instead when that place is
 * off this canvas (copied from a bigger document); ⌘⇧V (`inPlace`) never moves them.
 */
export function pastedPixelsTransform(rect: PixelRect, canvas: { width: number; height: number }, inPlace: boolean): Transform {
  const onCanvas = rect.x < canvas.width && rect.y < canvas.height && rect.x + rect.width > 0 && rect.y + rect.height > 0;
  const centre =
    inPlace || onCanvas
      ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      : { x: Math.round(canvas.width / 2 - rect.width / 2) + rect.width / 2, y: Math.round(canvas.height / 2 - rect.height / 2) + rect.height / 2 };
  return { ...centre, scaleX: 1, scaleY: 1, rotation: 0 };
}

/**
 * Whether ⌘V should paste the app's own clipboard: it holds something, and nothing
 * was copied anywhere since (the pasteboard's change count is the one our copy
 * left). `systemCount` null means the pasteboard can't be asked: ours, then.
 */
export function useInternalClipboard(internalCount: number | null | undefined, systemCount: number | null): boolean {
  if (internalCount === undefined) return false;
  if (systemCount === null || internalCount === null) return true;
  return internalCount === systemCount;
}
