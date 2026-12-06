import { getOp, opRegistry } from "../ops/registry";
import type { ParamValue } from "../ops/types";

/**
 * The document is plain, immutable data. Every edit returns a new Document;
 * nothing mutates one in place. (Undo/redo will be a list of these.)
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
  return { image: null, ops: DEFAULT_OPS.map(createOpInstance) };
}

export function withImage(doc: Document, image: ImageRef): Document {
  return { ...doc, image };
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
