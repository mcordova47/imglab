import { describe, expect, it } from "vitest";
import type { ShapeRegion } from "../doc/paint";
import { regionCoverage } from "../doc/region";
import {
  combine,
  constrainSquare,
  ellipseSegments,
  invertSteps,
  lassoRegion,
  marqueeRegion,
  modeFor,
  selectionRegion,
  simplifyPath,
} from "./selection";

const rect = (x: number, y: number, width: number, height: number): ShapeRegion => ({ kind: "rect", x, y, width, height });

describe("modifiers", () => {
  it("Shift adds, ⌥ subtracts (⌥ wins), neither replaces", () => {
    expect(modeFor({ shiftKey: false, altKey: false })).toBe("replace");
    expect(modeFor({ shiftKey: true, altKey: false })).toBe("add");
    expect(modeFor({ shiftKey: false, altKey: true })).toBe("subtract");
    expect(modeFor({ shiftKey: true, altKey: true })).toBe("subtract");
  });

  it("combines shapes into the selection's steps", () => {
    const a = rect(0, 0, 10, 10);
    const b = rect(5, 5, 10, 10);
    expect(combine([], "replace", a)).toEqual([{ op: "add", shape: a }]);
    const one = combine([], "add", a);
    expect(one).toEqual([{ op: "add", shape: a }]);
    expect(combine(one, "replace", b)).toEqual([{ op: "add", shape: b }]);
    expect(combine(one, "add", b)).toEqual([{ op: "add", shape: a }, { op: "add", shape: b }]);
    expect(combine(one, "subtract", b)).toEqual([{ op: "add", shape: a }, { op: "subtract", shape: b }]);
    // Subtracting from nothing leaves nothing.
    expect(combine([], "subtract", b)).toEqual([]);
  });

  it("inverts, and inverting twice gives the same selection back", () => {
    const one = combine([], "add", rect(0, 0, 10, 10));
    const inv = invertSteps(one);
    expect(inv).toEqual([...one, { op: "invert" }]);
    expect(invertSteps(inv)).toEqual(one);
    expect(invertSteps([])).toEqual([]);
  });

  it("constrains a drag to a square in the drag's direction", () => {
    expect(constrainSquare({ x: 10, y: 10 }, { x: 40, y: 20 })).toEqual({ x: 40, y: 40 });
    expect(constrainSquare({ x: 10, y: 10 }, { x: 0, y: 40 })).toEqual({ x: -20, y: 40 });
    expect(constrainSquare({ x: 10, y: 10 }, { x: -5, y: -2 })).toEqual({ x: -5, y: -5 });
  });
});

describe("regions", () => {
  it("a single added shape fills as itself; anything else as combined steps", () => {
    const a = rect(0, 0, 10, 10);
    expect(selectionRegion([])).toBeNull();
    expect(selectionRegion([{ op: "add", shape: a }])).toEqual(a);
    const steps = [{ op: "add", shape: a }, { op: "invert" }] as const;
    expect(selectionRegion(steps)).toEqual({ kind: "combined", steps });
  });

  it("subtract and invert compose (pixel centres well inside or outside)", () => {
    // A 100×100 square with a 40×40 hole in the middle.
    let steps = combine([], "replace", rect(0, 0, 100, 100));
    steps = combine(steps, "subtract", rect(30, 30, 40, 40));
    const region = selectionRegion(steps)!;
    expect(regionCoverage(region, 10.5, 10.5)).toBe(1);
    expect(regionCoverage(region, 50.5, 50.5)).toBe(0);
    expect(regionCoverage(region, 150.5, 50.5)).toBe(0);
    const inverted = selectionRegion(invertSteps(steps))!;
    expect(regionCoverage(inverted, 10.5, 10.5)).toBe(0);
    expect(regionCoverage(inverted, 50.5, 50.5)).toBe(1);
    expect(regionCoverage(inverted, 150.5, 50.5)).toBe(1);
    // Adding after inverting: the outside, plus a square back inside the hole... of the original.
    const added = selectionRegion(combine(invertSteps(steps), "add", rect(0, 0, 20, 20)))!;
    expect(regionCoverage(added, 10.5, 10.5)).toBe(1);
    expect(regionCoverage(added, 25.5, 25.5)).toBe(0);
  });

  it("antialiases edges: half a pixel in is half covered", () => {
    const r = rect(10, 10, 20, 20);
    expect(regionCoverage(r, 10, 20)).toBeCloseTo(0.5);
    expect(regionCoverage(r, 10.5, 20)).toBeCloseTo(1);
    expect(regionCoverage(r, 9.5, 20)).toBeCloseTo(0);
  });

  it("fills a self-crossing lasso by the nonzero rule, with an antialiased edge", () => {
    // A square traced twice the same way round: the inside stays filled.
    const sq = [0, 0, 100, 0, 100, 100, 0, 100];
    const twice: ShapeRegion = { kind: "polygon", points: [...sq, ...sq] };
    expect(regionCoverage(twice, 50, 50)).toBe(1);
    const tri: ShapeRegion = { kind: "polygon", points: [0, 0, 100, 0, 0, 100] };
    expect(regionCoverage(tri, 10, 10)).toBe(1);
    expect(regionCoverage(tri, 80, 80)).toBe(0);
    expect(regionCoverage(tri, 50, 0.25)).toBeCloseTo(0.75);
    expect(regionCoverage(tri, 50, -0.25)).toBeCloseTo(0.25);
    // A star drawn in one stroke: its edges cross inside it, and leave no seam there.
    const r = 100;
    const star: number[] = [];
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * 4 * Math.PI) / 5;
      star.push(r * Math.cos(a), r * Math.sin(a));
    }
    let worst = 1;
    for (let y = -35; y <= 35; y += 0.5) {
      for (let x = -35; x <= 35; x += 0.5) {
        if (Math.hypot(x, y) <= 35) worst = Math.min(worst, regionCoverage({ kind: "polygon", points: star }, x, y));
      }
    }
    expect(worst).toBe(1);
    // Either winding direction.
    const reversed: ShapeRegion = { kind: "polygon", points: [0, 0, 0, 100, 100, 0] };
    expect(regionCoverage(reversed, 10, 10)).toBe(1);
  });
});

describe("marquee and lasso shapes", () => {
  const identity = (p: { x: number; y: number }) => p;

  it("a screen box is a canvas rect or ellipse when the view isn't straightened", () => {
    expect(marqueeRegion("rect", { x: 30, y: 40 }, { x: 10, y: 20 }, identity)).toEqual(rect(10, 20, 20, 20));
    // Turned a quarter: (x, y) on screen is (y, W − x) on the canvas.
    const turned = (p: { x: number; y: number }) => ({ x: p.y, y: 100 - p.x });
    expect(marqueeRegion("ellipse", { x: 10, y: 20 }, { x: 30, y: 60 }, turned)).toEqual({
      kind: "ellipse",
      x: 20,
      y: 70,
      width: 40,
      height: 20,
    });
    expect(marqueeRegion("rect", { x: 10, y: 20 }, { x: 10, y: 60 }, identity)).toBeNull();
  });

  it("a straightened view makes a polygon that matches the screen box", () => {
    const a = Math.PI / 12;
    const rot = (p: { x: number; y: number }) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });
    const r = marqueeRegion("rect", { x: 0, y: 0 }, { x: 100, y: 50 }, rot)!;
    expect(r.kind).toBe("polygon");
    const centre = rot({ x: 50, y: 25 });
    expect(regionCoverage(r, centre.x, centre.y)).toBe(1);
    const e = marqueeRegion("ellipse", { x: 0, y: 0 }, { x: 1000, y: 500 }, rot)!;
    expect(e.kind).toBe("polygon");
    // Within a tenth of a pixel of the true ellipse: its rightmost point is on the edge.
    const edge = rot({ x: 1000, y: 250 });
    expect(regionCoverage(e, edge.x, edge.y)).toBeGreaterThan(0.35);
    expect(regionCoverage(e, edge.x, edge.y)).toBeLessThan(0.65);
  });

  it("uses enough ellipse segments to stay within a tenth of a pixel", () => {
    for (const r of [5, 50, 500, 1500]) {
      const n = ellipseSegments(r);
      expect(r * (1 - Math.cos(Math.PI / n))).toBeLessThanOrEqual(0.1 + 1e-9);
    }
  });

  it("thins a lasso path while keeping its corners", () => {
    const pts = [];
    for (let i = 0; i <= 100; i++) pts.push({ x: i, y: 0 });
    for (let i = 1; i <= 100; i++) pts.push({ x: 100, y: i });
    for (let i = 1; i <= 100; i++) pts.push({ x: 100 - i, y: 100 });
    const thin = simplifyPath(pts, 0.25);
    expect(thin).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
    const region = lassoRegion(pts, 0.25)!;
    expect(region).toEqual({ kind: "polygon", points: [0, 0, 100, 0, 100, 100, 0, 100] });
    // A line encloses nothing.
    expect(lassoRegion(pts.slice(0, 100), 0.25)).toBeNull();
  });
});
