import { describe, expect, it } from "vitest";
import { bandCoverage, DISTANCE_REACH, edgeDistance, jumpSteps } from "./distanceField";

/** The area of the unit pixel (centre at 0) on the inside of a straight edge n·p ≥ df (n: unit normal into the shape). */
function coverage(nx: number, ny: number, df: number): number {
  const N = 400;
  let inside = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x = (i + 0.5) / N - 0.5;
      const y = (j + 0.5) / N - 0.5;
      if (nx * x + ny * y >= df) inside++;
    }
  }
  return inside / (N * N);
}

describe("band coverage", () => {
  it("adds up to the band's width across a row of pixels, at any sub-pixel phase", () => {
    for (const [inner, outer] of [
      [0, 1],
      [-1, 3],
      [-2.25, 2.25],
      [-4, 0],
      [0.3, 0.8],
      [-1, 100],
    ]) {
      for (const phase of [0, 0.25, 0.5, 0.9]) {
        let sum = 0;
        for (let k = -200; k <= 200; k++) sum += bandCoverage(k + phase, inner, outer);
        expect(sum).toBeCloseTo(outer - inner, 6);
      }
    }
  });

  it("is full inside the band, empty a pixel beyond it, and a 1 px ramp at each edge", () => {
    expect(bandCoverage(1.5, 0, 3)).toBe(1);
    expect(bandCoverage(-0.5, 0, 3)).toBe(0);
    expect(bandCoverage(3.5, 0, 3)).toBe(0);
    expect(bandCoverage(0, 0, 3)).toBeCloseTo(0.5);
    expect(bandCoverage(3.25, 0, 3)).toBeCloseTo(0.25);
    // A band thinner than a pixel never covers more than its width.
    expect(bandCoverage(0.5, 0.3, 0.8)).toBeCloseTo(0.5);
  });
});

describe("edge distance from antialiased alpha", () => {
  it("puts a hard edge half a pixel from the centres on either side", () => {
    expect(edgeDistance(1, 0, 1)).toBeCloseTo(-0.5);
    expect(edgeDistance(1, 0, 0)).toBeCloseTo(0.5);
    expect(edgeDistance(0, 1, 0.5)).toBeCloseTo(0);
    expect(edgeDistance(1, 1, 0.5)).toBeCloseTo(0);
  });

  it("is symmetric in coverage and decreases as coverage grows", () => {
    for (const [gx, gy] of [
      [1, 0],
      [1, 1],
      [2, 1],
      [-0.3, 1],
    ]) {
      let last = Infinity;
      for (let a = 0; a <= 1.0001; a += 0.05) {
        const d = edgeDistance(gx, gy, a);
        expect(d).toBeCloseTo(-edgeDistance(gx, gy, 1 - a), 9);
        expect(d).toBeLessThanOrEqual(last + 1e-12);
        last = d;
      }
    }
  });

  it("recovers the edge's offset from the area it covers, at any angle", () => {
    for (const angle of [0, 10, 30, 45, 60, 80, 135, 200]) {
      const r = (angle * Math.PI) / 180;
      const nx = Math.cos(r);
      const ny = Math.sin(r);
      for (const df of [-0.6, -0.3, -0.05, 0, 0.2, 0.45]) {
        const a = coverage(nx, ny, df);
        if (a <= 0.001 || a >= 0.999) continue;
        expect(Math.abs(edgeDistance(nx, ny, a) - df)).toBeLessThan(0.01);
      }
    }
  });
});

describe("jump flood steps", () => {
  it("halve from the reach (or the canvas) down to 1, then repeat 2 and 1", () => {
    expect(jumpSteps(3000)).toEqual([128, 64, 32, 16, 8, 4, 2, 1, 2, 1]);
    expect(jumpSteps(3000)[0]).toBe(DISTANCE_REACH);
    expect(jumpSteps(100)).toEqual([64, 32, 16, 8, 4, 2, 1, 2, 1]);
    expect(jumpSteps(2)).toEqual([1, 1]);
  });
});
