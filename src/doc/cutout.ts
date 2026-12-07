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
 * The mask is linked (in the layer's own space, centred on it; see `maskFrame`),
 * so the raster is placed independently of where the layer is, and follows it.
 * `cutout` may differ in size from the layer's source (it's scaled to fit).
 */
export function cutoutMask(layer: ImageLayer, cutout: ImageRef): LayerMask {
  const transform = {
    x: 0,
    y: 0,
    scaleX: layer.source.width / cutout.width,
    scaleY: layer.source.height / cutout.height,
    rotation: 0,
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
