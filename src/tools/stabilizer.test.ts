import { describe, expect, it } from "vitest";
import type { Point } from "../doc/geometry";
import { StrokeSmoother } from "./brushCore";
import {
  chain,
  cleanStabilizer,
  DEFAULT_STABILIZER,
  loadStabilizer,
  makeStabilizer,
  ropeLength,
  WINDOW_SPACING,
  windowSize,
  type StabilizerSettings,
} from "./stabilizer";

const rope = (strength: number): StabilizerSettings => ({ on: true, mode: "rope", strength });
const win = (strength: number): StabilizerSettings => ({ on: true, mode: "window", strength });
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** A deterministic jittery path along y = 0 (a seeded LCG, so the test is stable). */
function jitteryLine(n: number, step: number, jitter: number): Point[] {
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  return Array.from({ length: n }, (_, i) => ({ x: i * step, y: i === 0 ? 0 : rand() * jitter }));
}

describe("rope", () => {
  it("doesn't move while the pointer is within the rope", () => {
    const s = makeStabilizer(rope(10), { x: 0, y: 0 }, 1); // 20 px
    expect(s.add({ x: 15, y: 0 })).toEqual([]);
    expect(s.add({ x: -12, y: 14 })).toEqual([]);
    expect(s.add({ x: 0, y: 20 })).toEqual([]);
    expect(s.tip).toEqual({ x: 0, y: 0 });
  });

  it("never lets the pointer get farther than the rope, pulling the tip straight toward it", () => {
    const L = ropeLength(10);
    const s = makeStabilizer(rope(10), { x: 0, y: 0 }, 1);
    expect(s.add({ x: 50, y: 0 })).toEqual([{ x: 30, y: 0 }]);
    for (const p of jitteryLine(200, 3, 8)) {
      const before = s.tip;
      const out = s.add(p);
      expect(dist(s.tip, p)).toBeLessThanOrEqual(L + 1e-9);
      if (out.length) {
        expect(dist(s.tip, p)).toBeCloseTo(L, 9);
        // On the segment from where the tip was to the pointer.
        const cross = (s.tip.x - before.x) * (p.y - before.y) - (s.tip.y - before.y) * (p.x - before.x);
        expect(Math.abs(cross)).toBeLessThan(1e-6);
      } else expect(s.tip).toEqual(before);
    }
  });

  it("doesn't catch up when the pointer lifts (as in Affinity)", () => {
    const s = makeStabilizer(rope(10), { x: 0, y: 0 }, 1);
    s.add({ x: 100, y: 0 });
    expect(s.finish({ x: 100, y: 0 })).toEqual([{ x: 80, y: 0 }]);
    // A click, or a lift inside the rope, ends where the tip is.
    expect(makeStabilizer(rope(10), { x: 5, y: 5 }, 1).finish({ x: 9, y: 5 })).toEqual([{ x: 5, y: 5 }]);
  });

  it("is measured in screen px, whatever the zoom", () => {
    // Zoomed out to 25%: one screen px is 4 canvas px, so a 20 px rope is 80 canvas px.
    const out = makeStabilizer(rope(10), { x: 0, y: 0 }, 4);
    expect(out.add({ x: 79, y: 0 })).toEqual([]);
    expect(out.add({ x: 100, y: 0 })).toEqual([{ x: 20, y: 0 }]);
    // Zoomed in to 400%: a quarter canvas px per screen px, so 5 canvas px.
    const inn = makeStabilizer(rope(10), { x: 0, y: 0 }, 0.25);
    expect(inn.add({ x: 4.9, y: 0 })).toEqual([]);
    expect(inn.add({ x: 10, y: 0 })).toEqual([{ x: 5, y: 0 }]);
  });
});

describe("window", () => {
  it("averages the resampled path over the window", () => {
    // Strength 2: a window of 4 points, 2 px apart.
    expect(windowSize(2)).toBe(4);
    const s = makeStabilizer(win(2), { x: 0, y: 0 }, 1);
    const out = s.add({ x: 8, y: 0 });
    // Resampled at 2, 4, 6, 8; the window starts full of the start point.
    expect(out.map((p) => p.x)).toEqual([0.5, 1.5, 3, 5]);
    expect(out.every((p) => p.y === 0)).toBe(true);
    // Less than one spacing further: nothing new yet.
    expect(s.add({ x: 9, y: 0 })).toEqual([]);
  });

  it("doesn't depend on how often the pointer reports", () => {
    const coarse = makeStabilizer(win(5), { x: 0, y: 0 }, 1);
    const fine = makeStabilizer(win(5), { x: 0, y: 0 }, 1);
    const a = coarse.add({ x: 40, y: 0 });
    const b: Point[] = [];
    for (let x = 1; x <= 40; x++) b.push(...fine.add({ x, y: 0 }));
    expect(b.length).toBe(a.length);
    b.forEach((p, i) => expect(p.x).toBeCloseTo(a[i].x, 9));
  });

  it("catches up to the final point when the pointer lifts", () => {
    const s = makeStabilizer(win(10), { x: 0, y: 0 }, 1);
    s.add({ x: 100, y: 0 });
    expect(s.tip.x).toBeLessThan(100);
    const end = s.finish({ x: 101, y: 3 });
    expect(end[end.length - 1]).toEqual({ x: 101, y: 3 });
    // Steadily toward it, never past.
    const xs = end.map((p) => p.x);
    expect(xs).toEqual([...xs].sort((p, q) => p - q));
    expect(Math.max(...xs)).toBeLessThanOrEqual(101);
  });

  it("ends exactly at the final point after the stroke smoothing too", () => {
    const start = { x: 0, y: 0 };
    const piped = chain(makeStabilizer(win(30), start, 1), new StrokeSmoother(start, 0.5));
    for (let x = 3; x <= 300; x += 3) piped.add({ x, y: Math.sin(x / 9) * 3 });
    const end = piped.finish({ x: 301.2, y: 0.4 });
    expect(end[end.length - 1]).toEqual({ x: 301.2, y: 0.4 });
  });

  it("scales its spacing with the zoom", () => {
    const s = makeStabilizer(win(2), { x: 0, y: 0 }, 4);
    expect(s.add({ x: WINDOW_SPACING * 4 - 0.1, y: 0 })).toEqual([]);
    expect(s.add({ x: WINDOW_SPACING * 4 * 4, y: 0 }).length).toBe(4);
  });
});

describe("off", () => {
  it("reproduces the unstabilized stroke points exactly", () => {
    const path = jitteryLine(80, 7, 5);
    const [start, ...rest] = path;
    const end = rest.pop()!;
    const plain = new StrokeSmoother(start, 0.5);
    const expected = [...rest.flatMap((p) => plain.add(p)), ...plain.finish(end)];
    const piped = chain(makeStabilizer({ ...rope(50), on: false }, start, 1), new StrokeSmoother(start, 0.5));
    const got = [...rest.flatMap((p) => piped.add(p)), ...piped.finish(end)];
    expect(got).toEqual(expected);
  });
});

describe("smoothness", () => {
  /** Total turning angle of a polyline, in radians. */
  const turning = (pts: Point[]) => {
    let sum = 0;
    for (let i = 2; i < pts.length; i++) {
      const a = Math.atan2(pts[i - 1].y - pts[i - 2].y, pts[i - 1].x - pts[i - 2].x);
      const b = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      sum += d;
    }
    return sum;
  };
  const stroke = (settings: StabilizerSettings) => {
    const path = jitteryLine(150, 4, 6);
    const [start, ...rest] = path;
    const end = rest.pop()!;
    const piped = chain(makeStabilizer(settings, start, 1), new StrokeSmoother(start, 0.5));
    return [start, ...rest.flatMap((p) => piped.add(p)), ...piped.finish(end)];
  };

  it("makes a jittery line much straighter in both modes", () => {
    const off = turning(stroke(DEFAULT_STABILIZER));
    expect(turning(stroke(rope(30)))).toBeLessThan(off / 4);
    expect(turning(stroke(win(30)))).toBeLessThan(off / 4);
  });
});

describe("settings", () => {
  it("cleans and clamps", () => {
    expect(cleanStabilizer(null)).toEqual(DEFAULT_STABILIZER);
    expect(cleanStabilizer({ on: true, mode: "window", strength: 500 })).toEqual({ on: true, mode: "window", strength: 100 });
    expect(cleanStabilizer({ on: "yes", mode: "lasso", strength: 0 })).toEqual({ ...DEFAULT_STABILIZER, strength: 1 });
  });

  it("loads from storage, falling back on bad data", () => {
    const store = (v: string | null) => ({ getItem: () => v });
    expect(loadStabilizer(store('{"on":true,"mode":"window","strength":42}'), "k")).toEqual({ on: true, mode: "window", strength: 42 });
    expect(loadStabilizer(store("{"), "k")).toEqual(DEFAULT_STABILIZER);
    expect(loadStabilizer(undefined, "k")).toEqual(DEFAULT_STABILIZER);
  });
});
