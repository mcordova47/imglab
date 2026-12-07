import { addLayerAbove, findLayer, paintLayer, ROOT_ID, type Document } from "./document";
import { addMask, appendPaintOp, fillOp, type FillRegion } from "./paint";

/**
 * What applying a pixel selection (src/app/selection.ts) does to the document:
 * each is one `fill` op (src/doc/paint.ts), so one undo step and crisp at any size.
 *
 * `toMask` says the user aimed at the layer's mask (its badge in the layers
 * panel); otherwise the layer's own pixels, when it has any to paint (a paint
 * layer). Layers without paintable pixels (photos, text, groups) are edited
 * non-destructively instead: deleting hides through their mask, filling adds a
 * paint layer above.
 */

/** The grey that reveals or hides on a mask, given whether it's inverted. */
const maskGrey = (doc: Document, layerId: string, reveal: boolean) =>
  reveal !== !!findLayer(doc.root, layerId)?.mask?.inverted ? "#ffffff" : "#000000";

/** Delete (Backspace): erase the region from a paint layer, or hide it through the mask. */
export function deleteRegion(doc: Document, layerId: string, toMask: boolean, region: FillRegion): Document {
  const layer = findLayer(doc.root, layerId);
  if (!layer || layerId === ROOT_ID) return doc;
  if (layer.kind === "paint" && !(toMask && layer.mask)) {
    return appendPaintOp(doc, { layerId, mask: false }, fillOp(region, "#000000", 1, "erase"));
  }
  const masked = addMask(doc, layerId, "reveal");
  return appendPaintOp(masked, { layerId, mask: true }, fillOp(region, maskGrey(masked, layerId, false)));
}

/**
 * ⌥Delete: fill the region with `color` on a paint layer or a mask (as a grey
 * level). Any other layer (or the whole image) gets a new paint layer above it
 * holding the fill; its id is returned so it can be selected.
 */
export function fillRegion(
  doc: Document,
  layerId: string,
  toMask: boolean,
  region: FillRegion,
  color: string,
): { doc: Document; added: string | null } {
  const layer = findLayer(doc.root, layerId);
  if (!layer || !doc.canvas) return { doc, added: null };
  if (toMask && layer.mask) return { doc: appendPaintOp(doc, { layerId, mask: true }, fillOp(region, color)), added: null };
  if (layer.kind === "paint") return { doc: appendPaintOp(doc, { layerId, mask: false }, fillOp(region, color)), added: null };
  const fill = { ...paintLayer("Fill"), paint: [fillOp(region, color)] };
  return { doc: addLayerAbove(doc, fill, layerId), added: fill.id };
}

/**
 * Mask from selection: the layer shows only the region. A layer without a mask
 * gets one that hides everything, revealed in the region; a layer with one has
 * the region revealed in it too.
 */
export function maskFromRegion(doc: Document, layerId: string, region: FillRegion): Document {
  if (layerId === ROOT_ID || !findLayer(doc.root, layerId)) return doc;
  const masked = addMask(doc, layerId, "hide");
  return appendPaintOp(masked, { layerId, mask: true }, fillOp(region, maskGrey(masked, layerId, true)));
}
