import type { Document } from "./document";
import { findLayer, updateLayer, type ImageLayer, type ImageRef, type LayerMask } from "./layers";
import { rasterOp } from "./paint";

/**
 * A subject cutout as a layer mask: everything hidden, then the cutout's grey
 * levels (white = subject) drawn as one raster op placed exactly over the layer.
 * The raster is opaque, so it decides the whole layer rectangle; outside it the
 * layer has no pixels anyway. Brush strokes added later go on top of it, so the
 * mask stays editable.
 *
 * `cutout` may differ in size from the layer's source (it's scaled to fit).
 */
export function cutoutMask(layer: ImageLayer, cutout: ImageRef): LayerMask {
  const t = layer.transform;
  const transform = {
    ...t,
    scaleX: (t.scaleX * layer.source.width) / cutout.width,
    scaleY: (t.scaleY * layer.source.height) / cutout.height,
  };
  return { enabled: true, base: "hide", ops: [rasterOp(cutout, transform)] };
}

/** Add or replace an image layer's mask with a cutout mask. No change for other layers. */
export function setCutoutMask(doc: Document, layerId: string, cutout: ImageRef): Document {
  const layer = findLayer(doc.root, layerId);
  if (!layer || layer.kind !== "image") return doc;
  const mask = cutoutMask(layer, cutout);
  return { ...doc, root: updateLayer(doc.root, layerId, (l) => ({ ...l, mask })) };
}
