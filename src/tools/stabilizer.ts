import type { Point } from "../doc/geometry";

/**
 * Brush stabilization, as in Affinity: a pure stage that turns pointer samples
 * (canvas px) into the points the brush tip actually visits, before the stroke
 * smoothing (StrokeSmoother in src/tools/brushCore.ts). Lengths are set in screen
 * px, so the stabilizer feels the same at any zoom; `canvasPerScreen` (canvas px
 * per screen px at the stroke's start) converts them.
 *
 * - Rope: the tip trails the pointer on an invisible string. It stays put while
 *   the pointer is within the string's length, and is pulled straight toward the
 *   pointer when it gets farther. Like Affinity, the stroke ends at the tip when
 *   the pointer lifts: it doesn't catch up, so the end of a line lands exactly
 *   where the tip was shown.
 * - Window: the tip is the average of the pointer's path over its last stretch.
 *   The path is resampled at a fixed spacing first (distance weighting), so the
 *   smoothing doesn't depend on how fast the pointer moves or how often it
 *   reports, and pausing mid-stroke doesn't pile up samples (and so doesn't drift
 *   or blob). When the pointer lifts, the tip catches up to it along a smooth ease.
 */

export type StabilizerMode = "rope" | "window";

export interface StabilizerSettings {
  on: boolean;
  mode: StabilizerMode;
  /** 1..100. */
  strength: number;
}

export const DEFAULT_STABILIZER: StabilizerSettings = { on: false, mode: "rope", strength: 30 };

export const MIN_STRENGTH = 1;
export const MAX_STRENGTH = 100;

/** The rope's length, in screen px, for a strength (2 … 200 px). */
export const ropeLength = (strength: number) => 2 * strength;

/** The window's resampling spacing, in screen px. */
export const WINDOW_SPACING = 2;

/** How many resampled points the window averages for a strength: it spans 4 × strength screen px of path. */
export const windowSize = (strength: number) => Math.max(2, Math.round((4 * strength) / WINDOW_SPACING));

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Settings made valid: anything missing or out of range falls back or is clamped. */
export function cleanStabilizer(s: unknown, defaults: StabilizerSettings = DEFAULT_STABILIZER): StabilizerSettings {
  const o = (s && typeof s === "object" ? s : {}) as Partial<Record<keyof StabilizerSettings, unknown>>;
  const strength = typeof o.strength === "number" && Number.isFinite(o.strength) ? o.strength : defaults.strength;
  return {
    on: typeof o.on === "boolean" ? o.on : defaults.on,
    mode: o.mode === "rope" || o.mode === "window" ? o.mode : defaults.mode,
    strength: Math.round(clamp(strength, MIN_STRENGTH, MAX_STRENGTH)),
  };
}

/** Saved settings from storage (e.g. localStorage), or the defaults. */
export function loadStabilizer(storage: Pick<Storage, "getItem"> | undefined, key: string): StabilizerSettings {
  try {
    const raw = storage?.getItem(key);
    return cleanStabilizer(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_STABILIZER;
  }
}

export interface Stabilizer {
  /** A pointer sample: the tip positions it produces, in order (maybe none). */
  add(p: Point): Point[];
  /** The pointer lifted at `p`: the last tip positions. Never empty; the last is where the stroke ends. */
  finish(p: Point): Point[];
  /** Where the tip is now. */
  readonly tip: Point;
}

/** No stabilization: the tip is the pointer. */
class Off implements Stabilizer {
  constructor(public tip: Point) {}
  add(p: Point) {
    this.tip = p;
    return [p];
  }
  finish(p: Point) {
    this.tip = p;
    return [p];
  }
}

class Rope implements Stabilizer {
  constructor(
    public tip: Point,
    private length: number,
  ) {}
  add(p: Point): Point[] {
    const dx = p.x - this.tip.x;
    const dy = p.y - this.tip.y;
    const d = Math.hypot(dx, dy);
    if (d <= this.length) return [];
    const k = (d - this.length) / d;
    this.tip = { x: this.tip.x + dx * k, y: this.tip.y + dy * k };
    return [this.tip];
  }
  finish(p: Point): Point[] {
    const out = this.add(p);
    return out.length ? out : [this.tip];
  }
}

class Window implements Stabilizer {
  /** The last `n` resampled points (a ring), and their running sum. */
  private ring: Point[];
  private next = 0;
  private sx: number;
  private sy: number;
  /** The resampled path's latest point. */
  private last: Point;

  constructor(
    public tip: Point,
    private n: number,
    private spacing: number,
  ) {
    this.ring = Array.from({ length: n }, () => tip);
    this.sx = tip.x * n;
    this.sy = tip.y * n;
    this.last = tip;
  }

  private push(q: Point): Point {
    const old = this.ring[this.next];
    this.ring[this.next] = q;
    this.next = (this.next + 1) % this.n;
    this.sx += q.x - old.x;
    this.sy += q.y - old.y;
    this.tip = { x: this.sx / this.n, y: this.sy / this.n };
    return this.tip;
  }

  add(p: Point): Point[] {
    const out: Point[] = [];
    let d = Math.hypot(p.x - this.last.x, p.y - this.last.y);
    // Walk toward the pointer in fixed steps; the remainder waits for the next sample.
    while (d >= this.spacing) {
      const k = this.spacing / d;
      this.last = { x: this.last.x + (p.x - this.last.x) * k, y: this.last.y + (p.y - this.last.y) * k };
      out.push(this.push(this.last));
      d -= this.spacing;
    }
    return out;
  }

  finish(p: Point): Point[] {
    const out = this.add(p);
    // Fill the window with the final point: the tip eases into it.
    for (let i = 0; i < this.n - 1; i++) out.push(this.push(p));
    // Its last steps are tiny; drop those within a spacing of the end, so the end
    // itself isn't taken for jitter by the smoothing that follows (and skipped).
    while (out.length && Math.hypot(out[out.length - 1].x - p.x, out[out.length - 1].y - p.y) < this.spacing) out.pop();
    this.tip = p;
    out.push(p);
    return out;
  }
}

/** A stabilizer for one stroke, starting at `start` (canvas px). */
export function makeStabilizer(settings: StabilizerSettings, start: Point, canvasPerScreen: number): Stabilizer {
  if (!settings.on) return new Off(start);
  if (settings.mode === "rope") return new Rope(start, ropeLength(settings.strength) * canvasPerScreen);
  return new Window(start, windowSize(settings.strength), WINDOW_SPACING * canvasPerScreen);
}

/** Anything that turns points into stroke points, as StrokeSmoother does. */
export interface PointStage {
  add(p: Point): Point[];
  finish(p: Point): Point[];
}

/** The stabilizer first, then `next` (the stroke smoothing): one stage from pointer samples to stroke points. */
export function chain(stabilizer: Stabilizer, next: PointStage): PointStage {
  return {
    add: (p) => stabilizer.add(p).flatMap((q) => next.add(q)),
    finish: (p) => {
      const tips = stabilizer.finish(p);
      const end = tips.pop()!;
      return [...tips.flatMap((q) => next.add(q)), ...next.finish(end)];
    },
  };
}
