import { getOp, opRegistry } from "../ops/registry";
import type { ParamValue } from "../ops/types";
import type { EffectParamValue } from "../effects/types";
import type { MaskBase, PaintOp } from "./paint";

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

/**
 * A layer effect (drop shadow, glow…): its kind (src/effects/<kind>.effect.ts),
 * whether it's on, its own opacity (0..1) and blend mode, and the kind's params.
 * See src/doc/effects.ts for the edits.
 */
export interface Effect {
  id: string;
  kind: string;
  enabled: boolean;
  opacity: number;
  blend: BlendMode;
  /** Numbers, strings (colours as sRGB hex), or gradient stops. */
  params: Readonly<Record<string, EffectParamValue>>;
}

interface LayerBase {
  id: string;
  name: string;
  visible: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  ops: readonly OpInstance[];
  /** Layer effects, drawn in canvas space around or inside the layer. Older documents load as []. */
  effects: readonly Effect[];
  /** Optional layer mask (never on the whole image). See `LayerMask`. */
  mask?: LayerMask;
}

/**
 * A layer mask: grey levels drawn by paint ops (src/doc/paint.ts), in the layer's
 * own space for image and text layers (linked: it moves with the layer) and in
 * canvas space for paint layers and groups,
 * over a starting state, white revealing and black hiding. When the parent
 * composites the layer, the mask multiplies its alpha; for a group, its composite.
 * Effects are made from the masked shape (a shadow follows what the mask leaves),
 * as Photoshop does by default.
 */
export interface LayerMask {
  enabled: boolean;
  /** Swap shown and hidden. Absent means false. */
  inverted?: boolean;
  /** Before any ops: everything shown, or everything hidden. */
  base: MaskBase;
  ops: readonly PaintOp[];
}

export interface ImageLayer extends LayerBase {
  kind: "image";
  source: ImageRef;
  transform: Transform;
}

export type TextAlign = "left" | "center" | "right";

/** Colours are sRGB hex strings like "#ffffff". */
export type TextFill =
  | { kind: "solid"; color: string }
  /** Two stops across the text's layout box; `angle` in degrees, 0 = left→right, 90 = top→bottom. */
  | { kind: "gradient"; from: string; to: string; angle: number };

/** Everything that decides a text layer's pixels (see src/app/textRaster.ts). */
export interface TextStyle {
  /** Lines separated by "\n". */
  text: string;
  fontFamily: string;
  /** CSS weight, 100–900. */
  fontWeight: number;
  italic: boolean;
  /** In canvas pixels. */
  fontSize: number;
  /** Extra space between letters, in thousandths of the font size (as in Affinity). */
  tracking: number;
  /** Line spacing as a multiple of the font size. */
  lineHeight: number;
  align: TextAlign;
  fill: TextFill;
}

/**
 * Text, rasterized at canvas resolution. `transform` places the raster's centre,
 * exactly as an image layer's does. `name` is empty unless renamed; the panel then
 * shows the text itself (see `layerLabel`).
 */
export interface TextLayer extends LayerBase, TextStyle {
  kind: "text";
  transform: Transform;
}

/** A layer drawn from pixels placed by a transform. */
export type PlacedLayer = ImageLayer | TextLayer;

export interface GroupLayer extends LayerBase {
  kind: "group";
  /** Bottom to top (paint order). The layers panel shows them reversed. */
  children: readonly Layer[];
}

/**
 * Pixels painted on the canvas: transparent and canvas-size, made by its paint ops
 * (brush strokes, fills, placed rasters). No transform: it's drawn in canvas space.
 */
export interface PaintLayer extends LayerBase {
  kind: "paint";
  /** Bottom to top. */
  paint: readonly PaintOp[];
}

export type Layer = ImageLayer | TextLayer | GroupLayer | PaintLayer;

export const TEXT_STYLE_KEYS = [
  "text",
  "fontFamily",
  "fontWeight",
  "italic",
  "fontSize",
  "tracking",
  "lineHeight",
  "align",
  "fill",
] as const satisfies readonly (keyof TextStyle)[];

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

/**
 * The adjustments every layer and group carries, in this order (which is also the
 * order they run in and are listed in): tonal, then colour, then the effect-like ones.
 */
const DEFAULT_OPS = [
  "exposure",
  "brightness",
  "contrast",
  "levels",
  "curves",
  "shadows-highlights",
  "white-balance",
  "saturation",
  "blur",
  "threshold",
  "invert",
  "color-to-alpha",
].filter((id) => opRegistry.has(id));

export const defaultOps = (): OpInstance[] => DEFAULT_OPS.map(createOpInstance);

/**
 * Give every layer the default adjustments it lacks (documents saved before an
 * adjustment existed), each at its place in the default order. Layers that have
 * them all keep their identity. New uids: call `reserveUids` on the document first.
 */
export function withDefaultOps<L extends Layer>(layer: L): L {
  const children = layer.kind === "group" ? layer.children.map(withDefaultOps) : null;
  const missing = DEFAULT_OPS.filter((id) => !layer.ops.some((op) => op.opId === id));
  const sameChildren = !children || children.every((c, i) => c === (layer as GroupLayer).children[i]);
  if (!missing.length && sameChildren) return layer;
  let ops = [...layer.ops];
  for (const id of missing) {
    // After the nearest earlier default op the layer has (or first).
    const before = DEFAULT_OPS.slice(0, DEFAULT_OPS.indexOf(id)).reverse();
    const at = before.map((b) => ops.findIndex((op) => op.opId === b)).find((i) => i >= 0) ?? -1;
    ops = [...ops.slice(0, at + 1), createOpInstance(id), ...ops.slice(at + 1)];
  }
  return { ...layer, ops, ...(children ? { children } : {}) };
}

const base = (name: string): Omit<LayerBase, "id"> => ({
  name,
  visible: true,
  opacity: 1,
  blend: "normal",
  ops: defaultOps(),
  effects: [],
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

/** An empty paint layer. */
export function paintLayer(name = "Paint"): PaintLayer {
  return { ...base(name), id: newUid("paint"), kind: "paint", paint: [] };
}

// ── Queries ───────────────────────────────────────────────────────────────────

/** A text layer whose raster centre is at (x, y) on the canvas. */
export function textLayer(style: TextStyle, x: number, y: number): TextLayer {
  return {
    ...base(""),
    ...style,
    id: newUid("text"),
    kind: "text",
    transform: { x, y, scaleX: 1, scaleY: 1, rotation: 0 },
  };
}

/** The name the layers panel shows: text layers without a name show their text. */
export function layerLabel(layer: Layer, max = 24): string {
  if (layer.kind !== "text" || layer.name) return layer.name;
  const t = layer.text.replace(/\s+/g, " ").trim();
  if (!t) return "Text";
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * The renderer's id for the pixels a placed layer draws: an image's source, or for
 * text a key derived from its style, so unchanged text keeps its raster and any
 * change of style gives a new one.
 */
export function pixelSourceId(layer: PlacedLayer): string {
  if (layer.kind === "image") return layer.source.id;
  return `text:${hashString(JSON.stringify(TEXT_STYLE_KEYS.map((k) => layer[k])))}`;
}

/** 53-bit string hash (cyrb53), hex. */
function hashString(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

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
