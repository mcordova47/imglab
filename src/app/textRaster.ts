import { setTextProps, type Document } from "../doc/document";
import type { Affine, Point } from "../doc/geometry";
import {
  allLayers,
  findLayer,
  pixelSourceId,
  type GroupLayer,
  type TextFill,
  type TextLayer,
  type TextStyle,
  type Transform,
} from "../doc/layers";
import type { Renderer } from "../render/Renderer";
import { canvasFamily, canvasFontStatus } from "./fonts";
import { handlePoint, layerToCanvas, provideTextSize, scaleTransform, type ScaleHandle } from "../doc/transform";

export { layerToCanvas };

/**
 * Text layers as pixels. A text layer is laid out and drawn with a Canvas 2D
 * context (system fonts by family name), at 1:1 canvas resolution, into a raster
 * just big enough for its ink. The raster is uploaded with `renderer.addSource`
 * under `pixelSourceId(layer)`, a hash of the style, so unchanged text is never
 * redrawn and any change gives a new source (and the renderer redoes that layer).
 *
 * Letters are drawn one by one: letter i sits at the width of the text before it
 * (measured, so kerning is kept) plus i × tracking. That makes tracking exact and
 * doesn't depend on `letterSpacing` support. Tracking goes between letters only, so
 * centred text stays centred.
 *
 * Layout: lines stack at `lineHeight × fontSize`, each line's baseline placed as
 * CSS does (half the leading above the font's ascent), so the editing textarea's
 * caret lines up. The "layout box" is the lines' advance box (widest line ×
 * lines × line height); ink (overhangs, italics) may extend past it.
 *
 * The anchor (the alignment edge of the box's top: left, centre or right) is kept
 * on a whole raster pixel, and edits keep it fixed on the canvas (`editTextLayer`),
 * so typing grows the text away from its alignment edge and a 1:1 text stays on
 * the pixel grid (crisp: the renderer copies it without resampling).
 */

export interface TextGlyph {
  text: string;
  /** Offset from the line's start, in canvas px. */
  x: number;
  /** Index of its first UTF-16 unit in the whole text. */
  index: number;
}

export interface TextLine {
  /** Offset of the line's start from the layout box's left edge. */
  x: number;
  /** Advance width, without trailing tracking. */
  width: number;
  glyphs: TextGlyph[];
  /** Index in the whole text where the line starts, and where it ends (before "\n"). */
  start: number;
  end: number;
}

export interface TextLayout {
  /** Raster size in pixels. */
  width: number;
  height: number;
  /** Layout box in raster px. */
  boxX: number;
  boxY: number;
  boxWidth: number;
  boxHeight: number;
  /** Raster x of the anchor (an integer); its y is `boxY`. */
  anchorX: number;
  lineHeight: number;
  /** From a line's top to its baseline. */
  baseline: number;
  tracking: number;
  lines: TextLine[];
  /** CSS font shorthand without line height. */
  font: string;
}

/** Transparent margin around the ink, in px. */
const PAD = 2;
/** Larger rasters are cut off at this size (it's far beyond a 3000 px cover). */
const MAX_RASTER = 8192;

export const alignFraction = (align: TextStyle["align"]) => (align === "left" ? 0 : align === "right" ? 1 : 0.5);

/**
 * The canvas font for a style. A family the canvas can't see by name (one the
 * user installed) is drawn from its files under an alias; see fonts.ts.
 */
export function fontString(s: Pick<TextStyle, "fontFamily" | "fontWeight" | "italic" | "fontSize">): string {
  return `${s.italic ? "italic " : ""}${s.fontWeight} ${s.fontSize}px "${canvasFamily(s.fontFamily)}"`;
}

let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
function measurer(): OffscreenCanvasRenderingContext2D {
  measureCtx ??= new OffscreenCanvas(1, 1).getContext("2d")!;
  return measureCtx;
}

type Segmenter = { segment(s: string): Iterable<{ segment: string; index: number }> };
const SegmenterCtor = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => Segmenter }).Segmenter;
const segmenter = SegmenterCtor ? new SegmenterCtor(undefined, { granularity: "grapheme" }) : null;

/** User-perceived characters (so accents and emoji stay whole), with their indexes. */
function graphemes(line: string): { segment: string; index: number }[] {
  if (segmenter) return [...segmenter.segment(line)];
  const out: { segment: string; index: number }[] = [];
  let i = 0;
  for (const ch of line) {
    out.push({ segment: ch, index: i });
    i += ch.length;
  }
  return out;
}

const layoutCache = new Map<string, TextLayout>();

/** Lay out a text style (cached; the fill doesn't affect layout). */
export function layoutText(style: TextStyle): TextLayout {
  const font = fontString(style);
  const key = JSON.stringify([style.text, font, style.tracking, style.lineHeight, style.align]);
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const ctx = measurer();
  ctx.font = font;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const size = style.fontSize;
  const tracking = (style.tracking / 1000) * size;
  const lineHeight = style.lineHeight * size;
  const m = ctx.measureText("Hg");
  const ascent = m.fontBoundingBoxAscent ?? size * 0.8;
  const descent = m.fontBoundingBoxDescent ?? size * 0.2;
  const baseline = (lineHeight - (ascent + descent)) / 2 + ascent;

  // Lines, with each letter at the measured width of the line before it plus tracking.
  let start = 0;
  const lines: TextLine[] = style.text.split("\n").map((text) => {
    const parts = graphemes(text);
    const glyphs = parts.map((g, i) => ({
      text: g.segment,
      x: (g.index ? ctx.measureText(text.slice(0, g.index)).width : 0) + i * tracking,
      index: start + g.index,
    }));
    const width = parts.length ? ctx.measureText(text).width + (parts.length - 1) * tracking : 0;
    const line = { x: 0, width: Math.max(0, width), glyphs, start, end: start + text.length };
    start += text.length + 1;
    return line;
  });
  const boxWidth = Math.max(0, ...lines.map((l) => l.width));
  const boxHeight = lines.length * lineHeight;
  const f = alignFraction(style.align);
  for (const l of lines) l.x = f * (boxWidth - l.width);

  // Ink bounds relative to the box's top-left.
  let left = 0;
  let right = boxWidth;
  let top = 0;
  let bottom = boxHeight;
  lines.forEach((l, li) => {
    const base = li * lineHeight + baseline;
    for (const g of l.glyphs) {
      const gm = ctx.measureText(g.text);
      const x = l.x + g.x;
      left = Math.min(left, x - gm.actualBoundingBoxLeft);
      right = Math.max(right, x + gm.actualBoundingBoxRight);
      top = Math.min(top, base - gm.actualBoundingBoxAscent);
      bottom = Math.max(bottom, base + gm.actualBoundingBoxDescent);
    }
  });

  // Place the anchor on a whole pixel; the box may then sit at a fraction.
  const anchorInBox = f * boxWidth;
  const anchorX = Math.ceil(anchorInBox - left) + PAD;
  const boxX = anchorX - anchorInBox;
  const boxY = Math.ceil(-top) + PAD;
  const width = Math.min(MAX_RASTER, Math.max(1, Math.ceil(boxX + right) + PAD));
  const height = Math.min(MAX_RASTER, Math.max(1, Math.ceil(boxY + bottom) + PAD));

  const layout: TextLayout = {
    width,
    height,
    boxX,
    boxY,
    boxWidth,
    boxHeight,
    anchorX,
    lineHeight,
    baseline,
    tracking,
    lines,
    font,
  };
  if (layoutCache.size > 500) layoutCache.clear();
  layoutCache.set(key, layout);
  return layout;
}

function parseHex(hex: string): [number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [255, 255, 255];
}

/**
 * The colour at every raster pixel. Gradients run across the layout box along
 * `angle`, interpolated in sRGB (as Canvas and Affinity do). Every pixel gets a
 * colour, including transparent ones, so filtering at the edges never darkens.
 */
function colorize(data: Uint8ClampedArray, w: number, h: number, fill: TextFill, L: TextLayout) {
  if (fill.kind === "solid") {
    const [r, g, b] = parseHex(fill.color);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
    return;
  }
  const a = parseHex(fill.from);
  const b = parseHex(fill.to);
  const rad = (fill.angle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const cx = L.boxX + L.boxWidth / 2;
  const cy = L.boxY + L.boxHeight / 2;
  const length = Math.max(1, Math.abs(L.boxWidth * dx) + Math.abs(L.boxHeight * dy));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = Math.min(1, Math.max(0, ((x + 0.5 - cx) * dx + (y + 0.5 - cy) * dy) / length + 0.5));
      const i = (y * w + x) * 4;
      data[i] = a[0] + (b[0] - a[0]) * t + 0.5;
      data[i + 1] = a[1] + (b[1] - a[1]) * t + 0.5;
      data[i + 2] = a[2] + (b[2] - a[2]) * t + 0.5;
    }
  }
}

/** Draw a text style: straight-alpha RGBA, `layoutText(style).width × height`. */
export function rasterizeText(style: TextStyle): ImageData {
  const L = layoutText(style);
  const canvas = new OffscreenCanvas(L.width, L.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.font = L.font;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  // Coverage only (white); the colour is set per pixel afterwards, exactly.
  ctx.fillStyle = "#ffffff";
  L.lines.forEach((line, i) => {
    const y = L.boxY + i * L.lineHeight + L.baseline;
    for (const g of line.glyphs) ctx.fillText(g.text, L.boxX + line.x + g.x, y);
  });
  const image = ctx.getImageData(0, 0, L.width, L.height);
  colorize(image.data, L.width, L.height, style.fill, L);
  return image;
}

// ── Keeping the renderer's rasters in step with the document ─────────────────

/** Per renderer: the text rasters uploaded, and the canvas font each was drawn with. */
const uploaded = new WeakMap<Renderer, Map<string, string>>();

/**
 * Upload a raster for every text layer whose style has none yet, and free rasters
 * no layer uses any more. Call before `renderer.setScene` on every document change.
 */
export function syncTextRasters(renderer: Renderer, root: GroupLayer) {
  let mine = uploaded.get(renderer);
  if (!mine) uploaded.set(renderer, (mine = new Map()));
  const used = new Set<string>();
  for (const l of allLayers(root)) {
    if (l.kind !== "text") continue;
    const id = pixelSourceId(l);
    used.add(id);
    // Starts loading a user-installed family; when it's ready, `canvasFamily`
    // changes and the raster drawn meanwhile (in a fallback) is redrawn.
    canvasFontStatus(l.fontFamily);
    const font = fontString(l);
    if (renderer.hasSource(id) && mine.get(id) === font) continue;
    renderer.addSource(id, rasterizeText(l));
    mine.set(id, font);
  }
  for (const id of [...mine.keys()]) {
    if (used.has(id)) continue;
    renderer.removeSource(id);
    mine.delete(id);
  }
}

/** A text layer's raster size (what its transform places), without drawing it. */
export function textRasterSize(style: TextStyle): { width: number; height: number } {
  const { width, height } = layoutText(style);
  return { width, height };
}
// The move tool's boxes and hit-testing (src/doc/transform.ts) use this size.
provideTextSize(textRasterSize);

/**
 * Scale a text layer from the move tool's handle `handle` (dragged to canvas point
 * `p`) by changing its font size rather than its transform's scale, so the text is
 * drawn afresh and stays sharp. Text always scales proportionally: corners keep
 * the opposite corner fixed, edges keep the opposite edge fixed and grow about the
 * centre line. `start` is the layer when the drag began.
 *
 * Its mask scales with it, by the same factor about the same fixed point.
 */
export function scaleTextLayer(doc: Document, start: TextLayer, handle: ScaleHandle, p: Point): Document {
  const before = layoutText(start);
  const t = start.transform;
  const corner = !!handle.hx && !!handle.hy;
  const scaled = scaleTransform(t, before.width, before.height, handle, p, !corner);
  const k = Math.abs(scaled.scaleX / (t.scaleX || 1));
  const fontSize = Math.max(1, Math.round(start.fontSize * k * 10) / 10);
  const after = layoutText({ ...start, fontSize });
  // Keep the opposite handle where it was.
  const opposite = { hx: -handle.hx, hy: -handle.hy } as ScaleHandle;
  const fixed = handlePoint(t, before.width, before.height, opposite);
  const offset = handlePoint({ ...t, x: 0, y: 0 }, after.width, after.height, opposite);
  const next = snap({ ...t, x: fixed.x - offset.x, y: fixed.y - offset.y }, after);
  const s = fontSize / start.fontSize;
  const maskMap: Affine = [s, 0, 0, s, fixed.x * (1 - s), fixed.y * (1 - s)];
  return setTextProps(doc, start.id, { fontSize }, next, { from: start, map: maskMap });
}

/**
 * Scale a text layer by `k` through its font size, centred on canvas point
 * `centre` (the move tool's shared box, for several layers at once). `start` is
 * the layer when the drag began.
 */
export function scaleTextLayerBy(doc: Document, start: TextLayer, k: number, centre: Point): Document {
  const fontSize = Math.max(1, Math.round(start.fontSize * k * 10) / 10);
  const after = layoutText({ ...start, fontSize });
  // The mask scales with the text about its centre, and goes where the centre goes.
  const s = fontSize / start.fontSize;
  const { x, y } = start.transform;
  const maskMap: Affine = [s, 0, 0, s, centre.x - s * x, centre.y - s * y];
  return setTextProps(doc, start.id, { fontSize }, snap({ ...start.transform, x: centre.x, y: centre.y }, after), {
    from: start,
    map: maskMap,
  });
}

// ── Placement ────────────────────────────────────────────────────────────────

/**
 * The transform that puts raster point `to` (in a w2 × h2 raster) where raster
 * point `from` (in a w1 × h1 raster) is under `t`. Pure.
 */
export function anchoredTransform(
  t: Transform,
  from: Point,
  size1: { width: number; height: number },
  to: Point,
  size2: { width: number; height: number },
): Transform {
  const m1 = layerToCanvas(t, size1.width, size1.height);
  const p = { x: m1[0] * from.x + m1[2] * from.y + m1[4], y: m1[1] * from.x + m1[3] * from.y + m1[5] };
  // With the centre at the origin, where would `to` land? Shift the centre by the difference.
  const m2 = layerToCanvas({ ...t, x: 0, y: 0 }, size2.width, size2.height);
  const q = { x: m2[0] * to.x + m2[2] * to.y + m2[4], y: m2[1] * to.x + m2[3] * to.y + m2[5] };
  return { ...t, x: p.x - q.x, y: p.y - q.y };
}

/**
 * Change a text layer's style, keeping its anchor (the alignment edge of the
 * text's top, by the layer's current alignment) where it is on the canvas.
 */
export function editTextLayer(doc: Document, id: string, props: Partial<TextStyle>): Document {
  const layer = findLayer(doc.root, id);
  if (layer?.kind !== "text") return doc;
  const next = { ...layer, ...props };
  const before = layoutText(layer);
  const after = layoutText(next);
  // Keep the box's edge for the *old* alignment, so changing alignment doesn't move the box.
  const f = alignFraction(layer.align);
  const from = { x: before.boxX + f * before.boxWidth, y: before.boxY };
  const to = { x: after.boxX + f * after.boxWidth, y: after.boxY };
  const t = anchoredTransform(layer.transform, from, before, to, after);
  return setTextProps(doc, id, props, snap(t, after));
}

/** At 1:1 and upright, nudge sub-pixel drift so the raster stays on the pixel grid. */
function snap(t: Transform, size: { width: number; height: number }): Transform {
  if (t.scaleX !== 1 || t.scaleY !== 1 || t.rotation % 360 !== 0) return t;
  const x = Math.round(t.x - size.width / 2) + size.width / 2;
  const y = Math.round(t.y - size.height / 2) + size.height / 2;
  return Math.abs(x - t.x) < 1e-6 && Math.abs(y - t.y) < 1e-6 ? t : { ...t, x, y };
}

/**
 * A transform that puts a style's first baseline, at its alignment edge, on canvas
 * point `p`, upright relative to the output (`rotation` degrees on the canvas).
 */
export function transformAt(style: TextStyle, p: Point, rotation: number): Transform {
  const L = layoutText(style);
  const t = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation };
  const m = layerToCanvas(t, L.width, L.height);
  const a = { x: L.anchorX, y: L.boxY + L.baseline };
  const q = { x: m[0] * a.x + m[2] * a.y + m[4], y: m[1] * a.x + m[3] * a.y + m[5] };
  return snap({ ...t, x: p.x - q.x, y: p.y - q.y }, L);
}
