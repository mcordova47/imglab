import type { ParamValue } from "../ops/types";
import {
  DEFAULT_GEOMETRY,
  normalizeGeometry,
  rotateGeometry,
  sameGeometry,
  straightenGeometry,
  type Affine,
  type Geometry,
  type Rect,
} from "./geometry";
import {
  createOpInstance,
  findLayer,
  findOpOwner,
  findParent,
  groupLayer,
  imageLayer,
  insertLayer,
  isWithin,
  removeLayers,
  ROOT_ID,
  rootGroup,
  updateLayer,
  type BlendMode,
  type GroupLayer,
  type ImageRef,
  type Layer,
  type TextLayer,
  type TextStyle,
  TEXT_STYLE_KEYS,
} from "./layers";
import { allLayers, newUid, type Transform } from "./layers";
import { remapMask } from "./paint";
import { hasTransform, layerFrame } from "./transform";

export * from "./layers";

/**
 * The document is plain, immutable data. Every edit returns a new Document;
 * nothing mutates one in place. Undo/redo is a history of these (see history.ts).
 *
 * Pixel data isn't stored here — only references to it (`ImageRef.id`). The
 * renderer owns pixels.
 */
export interface Document {
  /** Shown in the toolbar and used to name exports. */
  name: string;
  /** Canvas size in pixels; null until something is opened or created. */
  canvas: { width: number; height: number } | null;
  /** "Whole image": everything, with the overall adjustments. */
  root: GroupLayer;
  /**
   * Crop and orientation of the whole canvas, applied last. Non-destructive: a crop
   * can be loosened later. See geometry.ts for the spaces.
   */
  geometry: Geometry;
}

export function emptyDocument(): Document {
  return { name: "Untitled", canvas: null, root: rootGroup(), geometry: DEFAULT_GEOMETRY };
}

/** A document of one photo, with the canvas sized to it (what opening a file makes). */
export function documentFromImage(source: ImageRef): Document {
  const canvas = { width: source.width, height: source.height };
  return { name: source.name, canvas, root: rootGroup([imageLayer(source, canvas)]), geometry: DEFAULT_GEOMETRY };
}

/** An empty, transparent canvas. */
export function blankDocument(width: number, height: number): Document {
  return { name: "Untitled", canvas: { width, height }, root: rootGroup(), geometry: DEFAULT_GEOMETRY };
}

const withRoot = (doc: Document, root: GroupLayer): Document => (root === doc.root ? doc : { ...doc, root });

// ── Adjustments ───────────────────────────────────────────────────────────────

/** Set a param of the op with uid `opUid`, wherever it is in the tree. */
export function setParam(doc: Document, opUid: string, key: string, value: ParamValue): Document {
  const owner = findOpOwner(doc.root, opUid);
  if (!owner) return doc;
  return withRoot(
    doc,
    updateLayer(doc.root, owner.id, (l) => ({
      ...l,
      ops: l.ops.map((op) => (op.uid === opUid ? { ...op, params: { ...op.params, [key]: value } } : op)),
    })),
  );
}

/** Put every adjustment of one layer back to its default. */
export function resetOps(doc: Document, layerId: string): Document {
  return withRoot(
    doc,
    updateLayer(doc.root, layerId, (l) => ({
      ...l,
      ops: l.ops.map((op) => ({ ...createOpInstance(op.opId), uid: op.uid })),
    })),
  );
}

// ── Layer properties ──────────────────────────────────────────────────────────

export interface LayerProps {
  name?: string;
  visible?: boolean;
  opacity?: number;
  blend?: BlendMode;
}

export function setLayerProps(doc: Document, id: string, props: LayerProps): Document {
  const layer = findLayer(doc.root, id);
  if (!layer) return doc;
  const changed = (Object.keys(props) as (keyof LayerProps)[]).some((k) => props[k] !== layer[k]);
  return changed ? withRoot(doc, updateLayer(doc.root, id, (l) => ({ ...l, ...props }))) : doc;
}

// ── Structure ─────────────────────────────────────────────────────────────────

/**
 * Change a text layer's style, and optionally its placement in the same edit (so
 * the text can stay anchored while its raster changes size; see
 * src/app/textRaster.ts). Returns `doc` unchanged if nothing differs.
 *
 * The layer's mask stays where it is on the canvas: the new placement only keeps
 * the text anchored, it doesn't move the layer. `maskMap` (canvas → canvas) moves
 * the mask instead, e.g. scaling it with the text (see `scaleTextLayer`).
 */
export function setTextProps(
  doc: Document,
  id: string,
  props: Partial<TextStyle>,
  transform?: Transform,
  maskMap?: { from: TextLayer; map: Affine },
): Document {
  const layer = findLayer(doc.root, id);
  if (layer?.kind !== "text") return doc;
  const styleChanged = TEXT_STYLE_KEYS.some(
    (k) => k in props && JSON.stringify(props[k]) !== JSON.stringify(layer[k]),
  );
  const moved = !!transform && JSON.stringify(transform) !== JSON.stringify(layer.transform);
  if (!styleChanged && !moved) return doc;
  // From `maskMap.from` (the layer as a drag started), so a drag doesn't compound rounding.
  const source = maskMap?.from.mask ? maskMap.from : layer;
  const mask =
    source.mask && (moved || maskMap)
      ? remapMask(source.mask, layerFrame(source.transform), layerFrame(transform ?? layer.transform), maskMap?.map)
      : layer.mask;
  return withRoot(
    doc,
    updateLayer(doc.root, id, (l) => ({ ...l, ...props, ...(moved ? { transform } : {}), ...(mask ? { mask } : {}) }) as Layer),
  );
}

/** Add a layer at the top of group `parentId` (default: the whole image). */
export function addLayer(doc: Document, layer: Layer, parentId = ROOT_ID): Document {
  const parent = findLayer(doc.root, parentId);
  if (parent?.kind !== "group") return doc;
  return withRoot(doc, insertLayer(doc.root, parentId, parent.children.length, layer));
}

/** Add a layer just above `anchorId` in its group, or at the top of the whole image. */
export function addLayerAbove(doc: Document, layer: Layer, anchorId: string): Document {
  const place = findParent(doc.root, anchorId);
  if (!place) return addLayer(doc, layer);
  return withRoot(doc, insertLayer(doc.root, place.parent.id, place.index + 1, layer));
}

/** An image layer centred on the canvas, scaled down (never up) to fit inside it. */
export function placedImageLayer(doc: Document, source: ImageRef): Layer {
  const canvas = doc.canvas!;
  const layer = imageLayer(source, canvas);
  const fit = Math.min(1, canvas.width / source.width, canvas.height / source.height);
  return { ...layer, transform: { ...layer.transform, scaleX: fit, scaleY: fit } };
}

export function deleteLayers(doc: Document, ids: readonly string[]): Document {
  const set = new Set(ids.filter((id) => id !== ROOT_ID));
  return set.size ? withRoot(doc, removeLayers(doc.root, set)) : doc;
}

/**
 * Move layer `id` into group `parentId` at `index` (bottom = 0), where `index`
 * counts the parent's children as they are before the move.
 */
export function moveLayer(doc: Document, id: string, parentId: string, index: number): Document {
  if (id === ROOT_ID || isWithin(doc.root, parentId, id)) return doc; // can't move into itself
  const from = findParent(doc.root, id);
  const layer = findLayer(doc.root, id);
  if (!from || !layer) return doc;
  // Removing it first shifts later siblings down by one.
  const target = from.parent.id === parentId && from.index < index ? index - 1 : index;
  if (from.parent.id === parentId && from.index === target) return doc;
  const without = removeLayers(doc.root, new Set([id]));
  return withRoot(doc, insertLayer(without, parentId, target, layer));
}

/**
 * Put `ids` (siblings in one group) into a new group, at the position of the
 * topmost of them, keeping their order. Returns the document and the new group's id.
 */
export function groupLayers(doc: Document, ids: readonly string[]): { doc: Document; groupId: string | null } {
  const places = ids.map((id) => findParent(doc.root, id));
  if (!places.length || places.some((p) => !p) || new Set(places.map((p) => p!.parent.id)).size !== 1) {
    return { doc, groupId: null };
  }
  const parent = places[0]!.parent;
  const members = parent.children.filter((c) => ids.includes(c.id));
  const top = Math.max(...places.map((p) => p!.index));
  const group = groupLayer("Group", members);
  // Index of the topmost member once the members are removed from the parent.
  const insertAt = top - (members.length - 1);
  const without = removeLayers(doc.root, new Set(ids));
  return { doc: withRoot(doc, insertLayer(without, parent.id, insertAt, group)), groupId: group.id };
}

/** Replace a group by its children, in place. The group's own adjustments, opacity and blend are dropped. */
export function ungroup(doc: Document, groupId: string): Document {
  const group = findLayer(doc.root, groupId);
  const place = findParent(doc.root, groupId);
  if (group?.kind !== "group" || !place) return doc;
  return withRoot(
    doc,
    updateLayer(doc.root, place.parent.id, (p) => {
      if (p.kind !== "group") return p;
      const children = [...p.children];
      children.splice(place.index, 1, ...group.children);
      return { ...p, children };
    }),
  );
}

// ── Placement (move, scale, rotate, duplicate) ───────────────────────────────

const sameTransform = (a: Transform, b: Transform) =>
  a.x === b.x && a.y === b.y && a.scaleX === b.scaleX && a.scaleY === b.scaleY && a.rotation === b.rotation;

/** Set a layer's placement. Layers without a transform (groups) are left alone. */
export function setTransform(doc: Document, layerId: string, transform: Transform): Document {
  const layer = findLayer(doc.root, layerId);
  if (!layer || !hasTransform(layer) || sameTransform(layer.transform, transform)) return doc;
  return withRoot(doc, updateLayer(doc.root, layerId, (l) => ({ ...l, transform }) as Layer));
}

/**
 * Move layers by (dx, dy) canvas pixels. A group moves every placed layer inside
 * it; a layer selected along with a group it's in moves once.
 */
export function translateLayers(doc: Document, ids: readonly string[], dx: number, dy: number): Document {
  if (!dx && !dy) return doc;
  const moving = new Set<string>();
  for (const id of ids) {
    const layer = findLayer(doc.root, id);
    if (layer) for (const l of allLayers(layer)) if (hasTransform(l)) moving.add(l.id);
  }
  let root = doc.root;
  for (const id of moving) {
    root = updateLayer(root, id, (l) =>
      hasTransform(l)
        ? ({ ...l, transform: { ...l.transform, x: l.transform.x + dx, y: l.transform.y + dy } } as Layer)
        : l,
    );
  }
  return withRoot(doc, root);
}

/** A deep copy with new layer ids and op uids (pixels are shared by source id). */
function cloneLayer(l: Layer): Layer {
  const ops = l.ops.map((o) => ({ ...o, uid: newUid("op") }));
  return l.kind === "group"
    ? { ...l, id: newUid("group"), ops, children: l.children.map(cloneLayer) }
    : { ...l, id: newUid("layer"), ops };
}

/**
 * Duplicate layers (groups deeply), each directly above its original, named
 * "<name> copy". The whole image isn't duplicated, and a layer inside a group that
 * is also being duplicated isn't copied twice. Returns the copies' ids.
 */
export function duplicateLayers(doc: Document, ids: readonly string[]): { doc: Document; ids: string[] } {
  const chosen = ids.filter(
    (id, i) =>
      id !== ROOT_ID &&
      ids.indexOf(id) === i &&
      !!findLayer(doc.root, id) &&
      !ids.some((other) => other !== id && other !== ROOT_ID && isWithin(doc.root, id, other)),
  );
  let root = doc.root;
  const copies: string[] = [];
  for (const id of chosen) {
    const original = findLayer(root, id)!;
    const place = findParent(root, id)!;
    // An unnamed text layer is labelled by its text, so its copy stays unnamed too.
    const name = original.kind === "text" && !original.name ? "" : `${original.name} copy`;
    const copy = { ...cloneLayer(original), name };
    root = insertLayer(root, place.parent.id, place.index + 1, copy);
    copies.push(copy.id);
  }
  return { doc: withRoot(doc, root), ids: copies };
}

// ── Crop and orientation (of the whole canvas) ───────────────────────────────

/** Replace crop, quarter turns and straighten at once (e.g. the crop tool's Apply). */
export function setGeometry(doc: Document, geometry: Geometry): Document {
  if (!doc.canvas) return doc;
  const next = normalizeGeometry(geometry, doc.canvas.width, doc.canvas.height);
  // No change, no new document (so it isn't an undo step).
  return sameGeometry(next, doc.geometry) ? doc : { ...doc, geometry: next };
}

/** Crop to `rect`, in frame space (the canvas after quarter turns). Null removes the crop. */
export function setCrop(doc: Document, crop: Rect | null): Document {
  return setGeometry(doc, { ...doc.geometry, crop });
}

/** Turn 90° clockwise (1) or counter-clockwise (−1); the crop turns with the image. */
export function rotate90(doc: Document, dir: 1 | -1): Document {
  if (!doc.canvas) return doc;
  return setGeometry(doc, rotateGeometry(doc.geometry, dir, doc.canvas.width, doc.canvas.height));
}

/** Straighten by `degrees` (clockwise), shrinking the crop if it no longer fits. */
export function setStraighten(doc: Document, degrees: number): Document {
  if (!doc.canvas) return doc;
  const { width, height } = doc.canvas;
  return setGeometry(doc, straightenGeometry(doc.geometry, degrees, doc.geometry.crop, width, height));
}
