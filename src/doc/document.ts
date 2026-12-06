import { getOp, opRegistry } from "../ops/registry";
import type { ParamValue } from "../ops/types";
import {
  DEFAULT_GEOMETRY,
  normalizeGeometry,
  rotateGeometry,
  sameGeometry,
  straightenGeometry,
  type Geometry,
  type Rect,
} from "./geometry";

/**
 * The document is plain, immutable data. Every edit returns a new Document;
 * nothing mutates one in place. Undo/redo is a history of these (see history.ts).
 *
 * Pixel data isn't stored here — only a reference to it. The renderer owns pixels.
 */
export interface ImageRef {
  id: string;
  name: string;
  width: number;
  height: number;
}

export interface OpInstance {
  uid: string;
  opId: string;
  enabled: boolean;
  /** Numbers for numeric params; immutable `CurvesValue` data for curve params. */
  params: Readonly<Record<string, ParamValue>>;
}

export interface Document {
  image: ImageRef | null;
  ops: readonly OpInstance[];
  /**
   * Crop and orientation, applied after the ops. Non-destructive: the full source
   * is kept, so a crop can be loosened later. See geometry.ts for the spaces.
   */
  geometry: Geometry;
}

let nextUid = 1;
export const newUid = (prefix: string) => `${prefix}${nextUid++}`;

export function createOpInstance(opId: string): OpInstance {
  const def = getOp(opId);
  return {
    uid: newUid("op"),
    opId,
    enabled: true,
    params: Object.fromEntries(def.params.map((p) => [p.key, p.default])),
  };
}

/** The basic adjustments, always present, in this order. */
const DEFAULT_OPS = [
  "exposure",
  "brightness",
  "contrast",
  "curves",
  "shadows-highlights",
  "white-balance",
  "saturation",
  "blur",
].filter((id) => opRegistry.has(id));

export function emptyDocument(): Document {
  return { image: null, ops: DEFAULT_OPS.map(createOpInstance), geometry: DEFAULT_GEOMETRY };
}

/** A new image starts uncropped and upright. */
export function withImage(doc: Document, image: ImageRef): Document {
  return { ...doc, image, geometry: DEFAULT_GEOMETRY };
}

export function setParam(doc: Document, uid: string, key: string, value: ParamValue): Document {
  return {
    ...doc,
    ops: doc.ops.map((op) =>
      op.uid === uid ? { ...op, params: { ...op.params, [key]: value } } : op,
    ),
  };
}

export function resetOps(doc: Document): Document {
  return { ...doc, ops: doc.ops.map((op) => ({ ...createOpInstance(op.opId), uid: op.uid })) };
}

// ── Crop and orientation ─────────────────────────────────────────────────────

/** Replace crop, quarter turns and straighten at once (e.g. the crop tool's Apply). */
export function setGeometry(doc: Document, geometry: Geometry): Document {
  if (!doc.image) return doc;
  const next = normalizeGeometry(geometry, doc.image.width, doc.image.height);
  // No change, no new document (so it isn't an undo step).
  return sameGeometry(next, doc.geometry) ? doc : { ...doc, geometry: next };
}

/** Crop to `rect`, in frame space (the image after quarter turns). Null removes the crop. */
export function setCrop(doc: Document, crop: Rect | null): Document {
  return setGeometry(doc, { ...doc.geometry, crop });
}

/** Turn 90° clockwise (1) or counter-clockwise (−1); the crop turns with the image. */
export function rotate90(doc: Document, dir: 1 | -1): Document {
  if (!doc.image) return doc;
  return setGeometry(doc, rotateGeometry(doc.geometry, dir, doc.image.width, doc.image.height));
}

/** Straighten by `degrees` (clockwise), shrinking the crop if it no longer fits. */
export function setStraighten(doc: Document, degrees: number): Document {
  if (!doc.image) return doc;
  const { width, height } = doc.image;
  return setGeometry(doc, straightenGeometry(doc.geometry, degrees, doc.geometry.crop, width, height));
}
