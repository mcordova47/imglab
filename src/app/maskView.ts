import { findLayer, ROOT_ID, type Document, type LayerMask, type PaintLayer } from "../doc/document";
import type { Affine } from "../doc/geometry";
import { inSpace, type FillOp } from "../doc/paint";
import { maskFrame } from "../doc/transform";
import { Observable } from "./observable";

/**
 * While set (⌥-clicking a mask's badge in the layers panel), the canvas shows that
 * layer's mask itself, as greyscale (white shows, black hides), instead of the
 * image. Display only: the document doesn't change, and exporting turns it off.
 */
export const maskView = new Observable<string | null>(null);

const solid = (id: string, color: string): PaintLayer => ({
  id: `maskview-${id}`,
  name: "Mask view",
  kind: "paint",
  visible: true,
  opacity: 1,
  blend: "normal",
  ops: [],
  effects: [],
  paint: [{ type: "fill", id: `maskview-${id}-fill`, mode: "paint", color, opacity: 1, region: { kind: "all" } } satisfies FillOp],
});
// Made once, so the renderer's paint cache keeps them across edits.
const BLACK = solid("black", "#000000");
const WHITE = solid("white", "#ffffff");

/**
 * What the canvas shows while viewing a mask: white over black through the mask,
 * which composites (in sRGB, like every layer) to exactly the mask's grey level,
 * with its starting state, inversion and every op applied as the renderer does.
 * The document itself if there's no such mask. A linked mask (an image or text
 * layer's) is put into canvas pixels for the paint layer that shows it.
 */
export function withMaskView(doc: Document, layerId: string | null): Document {
  const layer = layerId ? findLayer(doc.root, layerId) : null;
  if (!layer?.mask || !doc.canvas) return doc;
  const white: PaintLayer = { ...WHITE, mask: { ...inCanvasSpace(layer.mask, maskFrame(layer)), enabled: true } };
  const { mask: _none, ...root } = doc.root;
  return { ...doc, root: { ...root, id: ROOT_ID, ops: [], effects: [], children: [BLACK, white] } };
}

/** The last conversion, so repeated scene syncs keep the same ops (the renderer caches by them). */
let last: { mask: LayerMask; frame: Affine; result: LayerMask } | null = null;

function inCanvasSpace(mask: LayerMask, frame: Affine | null): LayerMask {
  if (!frame) return mask;
  if (last && last.mask === mask && last.frame.every((v, i) => v === frame[i])) return last.result;
  const result = { ...mask, ops: mask.ops.map((op) => inSpace(op, frame)) };
  last = { mask, frame, result };
  return result;
}
