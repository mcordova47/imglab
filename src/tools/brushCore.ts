import { findLayer, ROOT_ID, type Document, type Layer } from "../doc/document";
import type { Point } from "../doc/geometry";
import { paintOpsOf, type PaintMode, type PaintTarget } from "../doc/paint";

/**
 * The brush and eraser's pure logic (no DOM, no GPU), shared by both tools
 * (src/tools/brushTool.tsx) and unit-tested: where a stroke goes, its settings and
 * their keyboard steps, mask grey levels, and the pointer smoothing.
 */

// ── Where a stroke goes ─────────────────────────────────────────────────────

export type PaintPlan =
  /** Paint into an existing paint layer or mask. */
  | { kind: "target"; target: PaintTarget }
  /** Make a paint layer above `anchorId` (the whole image: on top), select it, and paint there. */
  | { kind: "new-layer"; anchorId: string }
  /** Erasing a photo, text or group: hide through its mask (added if it has none). */
  | { kind: "hide"; layerId: string }
  /** Nothing to paint into; `reason` says why, for the status line. */
  | { kind: "none"; reason: string };

/**
 * Where a brush or eraser stroke goes. `explicit` (the layers panel's mask badge
 * sets it) wins while it still names a paint layer or mask; otherwise the focused
 * layer decides: a paint layer is painted on, anything else gets a new paint layer
 * above it for the brush, and a mask to hide through for the eraser (the whole
 * image has no mask, so the eraser has nothing to do there).
 */
export function planPaint(doc: Document, explicit: PaintTarget | null, focused: Layer, mode: PaintMode): PaintPlan {
  if (explicit && paintOpsOf(doc, explicit)) return { kind: "target", target: explicit };
  const layer = findLayer(doc.root, focused.id) ?? doc.root;
  if (layer.kind === "paint") return { kind: "target", target: { layerId: layer.id, mask: false } };
  if (mode === "paint") return { kind: "new-layer", anchorId: layer.id };
  if (layer.id === ROOT_ID) return { kind: "none", reason: "Select a paint layer to erase, or a layer to hide parts of." };
  return { kind: "hide", layerId: layer.id };
}

// ── Settings ────────────────────────────────────────────────────────────────

export interface BrushSettings {
  /** Diameter in canvas px. */
  size: number;
  /** 0 (soft) … 1 (hard edge). */
  hardness: number;
  /** 0..1. */
  opacity: number;
}

export const MIN_SIZE = 1;
export const MAX_SIZE = 2000;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Settings made valid: anything missing or out of range falls back or is clamped. */
export function cleanSettings(s: unknown, defaults: BrushSettings): BrushSettings {
  const o = (s && typeof s === "object" ? s : {}) as Partial<Record<keyof BrushSettings, unknown>>;
  return {
    size: Math.round(clamp(num(o.size, defaults.size), MIN_SIZE, MAX_SIZE)),
    hardness: clamp(num(o.hardness, defaults.hardness), 0, 1),
    opacity: clamp(num(o.opacity, defaults.opacity), 0.01, 1),
  };
}

/** Saved settings from storage (e.g. localStorage), or the defaults. */
export function loadSettings(storage: Pick<Storage, "getItem"> | undefined, key: string, defaults: BrushSettings): BrushSettings {
  try {
    const raw = storage?.getItem(key);
    return cleanSettings(raw ? JSON.parse(raw) : null, defaults);
  } catch {
    return defaults;
  }
}

/** The step `[` / `]` move the size by, for sizes from `size` upwards. */
function sizeStep(size: number): number {
  if (size < 10) return 1;
  if (size < 50) return 5;
  if (size < 100) return 10;
  if (size < 300) return 25;
  if (size < 1000) return 50;
  return 100;
}

/** `]` (+1) / `[` (−1): the next size on a grid that coarsens as brushes get bigger (…, 9, 10, 15, …, 50, 60, …). */
export function stepSize(size: number, dir: 1 | -1): number {
  if (dir > 0) {
    const st = sizeStep(size);
    return clamp(Math.floor(size / st) * st + st, MIN_SIZE, MAX_SIZE);
  }
  const st = sizeStep(size - 1);
  return clamp(Math.ceil(size / st) * st - st, MIN_SIZE, MAX_SIZE);
}

/** Shift+`]` / Shift+`[`: hardness in quarters (0, 25, 50, 75, 100%). */
export function stepHardness(h: number, dir: 1 | -1): number {
  return dir > 0 ? clamp(Math.floor(h * 4 + 1e-6) / 4 + 0.25, 0, 1) : clamp(Math.ceil(h * 4 - 1e-6) / 4 - 0.25, 0, 1);
}

/** The size slider is logarithmic, so small brushes get as much travel as big ones. Slider is 0..1. */
export const sliderToSize = (t: number) => Math.round(Math.exp(Math.log(MIN_SIZE) + clamp(t, 0, 1) * Math.log(MAX_SIZE / MIN_SIZE)));
export const sizeToSlider = (size: number) => Math.log(clamp(size, MIN_SIZE, MAX_SIZE) / MIN_SIZE) / Math.log(MAX_SIZE / MIN_SIZE);

// ── Colour ──────────────────────────────────────────────────────────────────

const toLinear = (s: number) => (s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4));
const toSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);

/**
 * A colour as the grey a mask reads it as (the composite shader's luma, in linear
 * light, back to sRGB), e.g. "#ff0000" → "#7f7f7f". Masks are painted in these.
 */
export function greyOf(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#000000";
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255));
  const v = Math.round(clamp(toSrgb(0.2126 * r + 0.7152 * g + 0.0722 * b), 0, 1) * 255);
  const h = v.toString(16).padStart(2, "0");
  return `#${h}${h}${h}`;
}

/** X on a mask: white becomes black, anything else white. */
export const swapBlackWhite = (hex: string) => (hex.toLowerCase() === "#ffffff" ? "#000000" : "#ffffff");

// ── Smoothing ───────────────────────────────────────────────────────────────

/**
 * Light smoothing of a pointer path: a quadratic curve through the midpoints of
 * the raw points, with each raw point as the control (the usual mouse-stroke
 * smoothing). It rounds off the corners that a mouse's coarse, uneven samples
 * make, and the drawn stroke trails the pointer by only half of the last
 * segment; `finish` draws that last half when the pointer lifts. Points closer
 * than `minDistance` to the previous one are skipped (jitter).
 */
export class StrokeSmoother {
  private prev: Point;
  /** Where the stroke drawn so far ends: the start, then the latest midpoint. */
  private end: Point;
  private moved = false;

  constructor(
    start: Point,
    private minDistance = 0.5,
  ) {
    this.prev = start;
    this.end = start;
  }

  /** A new pointer position: the points to add to the stroke (maybe none). */
  add(p: Point): Point[] {
    if (Math.hypot(p.x - this.prev.x, p.y - this.prev.y) < this.minDistance) return [];
    const c = this.prev;
    const a = this.end;
    const b = { x: (c.x + p.x) / 2, y: (c.y + p.y) / 2 };
    const length = Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y);
    const n = clamp(Math.ceil(length / 4), 1, 8);
    const out: Point[] = [];
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const u = 1 - t;
      out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y });
    }
    this.prev = p;
    this.end = b;
    this.moved = true;
    return out;
  }

  /** The pointer lifted at `p`: the points that take the stroke to it. */
  finish(p: Point): Point[] {
    const out = this.add(p);
    const last = this.prev;
    if (!this.moved || (this.end.x === last.x && this.end.y === last.y)) return out;
    this.end = last;
    return [...out, last];
  }
}
