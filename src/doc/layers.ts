import { getOp, opRegistry } from "../ops/registry";
import type { ParamValue } from "../ops/types";

/**
 * The layer tree. Every node — image or group — has the same few properties:
 * adjustments (`ops`), opacity, blend mode and visibility. A group's content is its
 * children; the document's root group is "Whole image".
 *
 * Rendering (see Renderer): an image layer's ops run on its own pixels; then a
 * group composites its visible children bottom to top, each with its opacity and
 * blend mode; then the group's ops run on that result.
 *
 * All plain immutable data. Edits copy the path from the root to the changed node,
 * so untouched layers keep their identity (the renderer caches by it).
 */

export interface ImageRef {
  /** Key of the pixels held by the renderer (and the source store). */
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

/**
 * Where an image layer sits on the canvas: its centre at (x, y) in canvas pixels,
 * scaled (negative flips), then rotated clockwise by `rotation` degrees.
 */
export interface Transform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}

/** A blend mode id from src/render/blendModes.ts. */
export type BlendMode = string;

interface LayerBase {
  id: string;
  name: string;
  visible: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  ops: readonly OpInstance[];
}

export interface ImageLayer extends LayerBase {
  kind: "image";
  source: ImageRef;
  transform: Transform;
}

export interface GroupLayer extends LayerBase {
  kind: "group";
  /** Bottom to top (paint order). The layers panel shows them reversed. */
  children: readonly Layer[];
}

export type Layer = ImageLayer | GroupLayer;

export const ROOT_ID = "root";

let nextUid = 1;
export const newUid = (prefix: string) => `${prefix}${nextUid++}`;

/**
 * Make later `newUid`s larger than every numbered `id`/`uid` in `value` (a loaded
 * document), so new layers, ops and sources never collide with loaded ones. Walks
 * the plain data generically, so any layer kind is covered.
 */
export function reserveUids(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(reserveUids);
  if (!value || typeof value !== "object") return;
  for (const [key, v] of Object.entries(value)) {
    if ((key === "id" || key === "uid") && typeof v === "string") {
      const n = /(\d+)$/.exec(v);
      if (n) nextUid = Math.max(nextUid, Number(n[1]) + 1);
    } else {
      reserveUids(v);
    }
  }
}

// ── Construction ──────────────────────────────────────────────────────────────

export function createOpInstance(opId: string): OpInstance {
  const def = getOp(opId);
  return {
    uid: newUid("op"),
    opId,
    enabled: true,
    params: Object.fromEntries(def.params.map((p) => [p.key, p.default])),
  };
}

/** The adjustments every layer and group carries, in this order. */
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

export const defaultOps = (): OpInstance[] => DEFAULT_OPS.map(createOpInstance);

const base = (name: string): Omit<LayerBase, "id"> => ({
  name,
  visible: true,
  opacity: 1,
  blend: "normal",
  ops: defaultOps(),
});

export function rootGroup(children: readonly Layer[] = []): GroupLayer {
  return { ...base("Whole image"), id: ROOT_ID, kind: "group", children };
}

export function groupLayer(name: string, children: readonly Layer[]): GroupLayer {
  return { ...base(name), id: newUid("group"), kind: "group", children };
}

/** An image layer centred on a canvas of the given size, at 1:1. */
export function imageLayer(source: ImageRef, canvas: { width: number; height: number }): ImageLayer {
  return {
    ...base(source.name.replace(/\.[^.]+$/, "")),
    id: newUid("layer"),
    kind: "image",
    source,
    transform: { x: canvas.width / 2, y: canvas.height / 2, scaleX: 1, scaleY: 1, rotation: 0 },
  };
}

// ── Queries ───────────────────────────────────────────────────────────────────

/** Every layer under (and including) `node`, parents before children. */
export function allLayers(node: Layer): Layer[] {
  return node.kind === "group" ? [node, ...node.children.flatMap(allLayers)] : [node];
}

export function findLayer(root: GroupLayer, id: string): Layer | null {
  return allLayers(root).find((l) => l.id === id) ?? null;
}

/** The group containing `id` and its index there (bottom = 0). Null for the root or a missing id. */
export function findParent(root: GroupLayer, id: string): { parent: GroupLayer; index: number } | null {
  for (const l of allLayers(root)) {
    if (l.kind !== "group") continue;
    const index = l.children.findIndex((c) => c.id === id);
    if (index >= 0) return { parent: l, index };
  }
  return null;
}

/** True if `id` is `ancestorId` or inside it. */
export function isWithin(root: GroupLayer, id: string, ancestorId: string): boolean {
  const ancestor = findLayer(root, ancestorId);
  return !!ancestor && allLayers(ancestor).some((l) => l.id === id);
}

/** The layer whose ops include `opUid`. */
export function findOpOwner(root: GroupLayer, opUid: string): Layer | null {
  return allLayers(root).find((l) => l.ops.some((o) => o.uid === opUid)) ?? null;
}

// ── Pure edits (path copying) ─────────────────────────────────────────────────

/** Replace layer `id` with `fn(layer)`. Returns `root` unchanged if nothing changed. */
export function updateLayer(root: GroupLayer, id: string, fn: (l: Layer) => Layer): GroupLayer {
  const visit = (l: Layer): Layer => {
    if (l.id === id) return fn(l);
    if (l.kind !== "group") return l;
    const children = l.children.map(visit);
    return children.every((c, i) => c === l.children[i]) ? l : { ...l, children };
  };
  return visit(root) as GroupLayer;
}

/** Remove layers by id (anywhere in the tree). The root can't be removed. */
export function removeLayers(root: GroupLayer, ids: ReadonlySet<string>): GroupLayer {
  const visit = (g: GroupLayer): GroupLayer => {
    const kept = g.children.filter((c) => !ids.has(c.id)).map((c) => (c.kind === "group" ? visit(c) : c));
    return kept.length === g.children.length && kept.every((c, i) => c === g.children[i])
      ? g
      : { ...g, children: kept };
  };
  return visit(root);
}

/** Insert `layer` into group `parentId` at `index` (bottom = 0; clamped). */
export function insertLayer(root: GroupLayer, parentId: string, index: number, layer: Layer): GroupLayer {
  return updateLayer(root, parentId, (g) => {
    if (g.kind !== "group") return g;
    const i = Math.max(0, Math.min(index, g.children.length));
    return { ...g, children: [...g.children.slice(0, i), layer, ...g.children.slice(i)] };
  });
}
