import { describe, expect, it } from "vitest";
import { BLEND_GROUPS, BLEND_MODES } from "../render/blendModes";
import { blendRef, compositeRef, REFERENCE_MODE_IDS, type RGB } from "./blendReference";

const grey = (v: number): RGB => [v, v, v];
const one = (mode: string, b: number, s: number) => blendRef(mode, grey(b), grey(s))[0];

describe("blend mode table", () => {
  it("has a CPU reference for every mode, and nothing extra", () => {
    expect([...REFERENCE_MODE_IDS].sort()).toEqual(BLEND_MODES.map((m) => m.id).sort());
  });

  it("keeps the ids stored in existing documents", () => {
    const ids = BLEND_MODES.map((m) => m.id);
    for (const id of ["normal", "multiply", "screen"]) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("lists each group's modes together, in menu order", () => {
    const order = BLEND_GROUPS.map((g) => g.id);
    const seen = BLEND_MODES.map((m) => order.indexOf(m.group));
    expect(seen.every((g) => g >= 0)).toBe(true);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });
});

describe("CPU blend reference (W3C formulas)", () => {
  it("matches hand-computed values", () => {
    const cases: [string, number, number, number][] = [
      ["multiply", 0.5, 0.5, 0.25],
      ["screen", 0.5, 0.5, 0.75],
      ["darken", 0.3, 0.6, 0.3],
      ["lighten", 0.3, 0.6, 0.6],
      ["overlay", 0.25, 0.8, 0.4],
      ["overlay", 0.75, 0.2, 0.6],
      ["hard-light", 0.8, 0.25, 0.4],
      ["soft-light", 0.25, 1, 0.5],
      ["soft-light", 0.64, 1, 0.8],
      ["soft-light", 0.5, 0, 0.25],
      ["soft-light", 0.37, 0.5, 0.37],
      ["color-dodge", 0.5, 0.5, 1],
      ["color-dodge", 0.25, 0.5, 0.5],
      ["color-dodge", 0, 1, 0],
      ["color-dodge", 0.1, 1, 1],
      ["color-burn", 0.5, 0.5, 0],
      ["color-burn", 0.75, 0.5, 0.5],
      ["color-burn", 1, 0, 1],
      ["color-burn", 0.9, 0, 0],
      ["linear-burn", 0.7, 0.6, 0.3],
      ["linear-burn", 0.2, 0.3, 0],
      ["linear-dodge", 0.2, 0.3, 0.5],
      ["linear-dodge", 0.7, 0.6, 1],
      ["vivid-light", 0.37, 0.5, 0.37],
      ["vivid-light", 0.75, 0.25, 0.5],
      ["vivid-light", 0.25, 0.75, 0.5],
      ["linear-light", 0.5, 0.75, 1],
      ["linear-light", 0.5, 0.25, 0],
      ["pin-light", 0.8, 0.2, 0.4],
      ["pin-light", 0.2, 0.8, 0.6],
      ["hard-mix", 0.4, 0.6, 1],
      ["hard-mix", 0.4, 0.5, 0],
      ["difference", 0.2, 0.7, 0.5],
      ["exclusion", 0.5, 0.5, 0.5],
      ["subtract", 0.7, 0.2, 0.5],
      ["subtract", 0.2, 0.7, 0],
      ["divide", 0.25, 0.5, 0.5],
      ["divide", 0.2, 0, 1],
      ["divide", 0, 0, 0],
    ];
    for (const [mode, b, s, want] of cases) {
      expect(one(mode, b, s), `${mode}(${b}, ${s})`).toBeCloseTo(want, 6);
    }
  });

  it("component modes keep the expected hue, saturation and luminosity", () => {
    const lum = ([r, g, b]: RGB) => 0.3 * r + 0.59 * g + 0.11 * b;
    const red: RGB = [1, 0, 0];
    // Colour of red onto mid grey: red's hue and saturation at grey's luminosity.
    const c = blendRef("color", grey(0.5), red);
    expect(lum(c)).toBeCloseTo(0.5, 6);
    expect(c[0]).toBeCloseTo(1, 6);
    expect(c[1]).toBeCloseTo(c[2], 6);
    expect(c[1]).toBeCloseTo(0.2857142857, 6);
    // Hue onto a grey backdrop (no saturation) stays grey.
    expect(blendRef("hue", grey(0.5), red)).toEqual(grey(0.5).map((v) => expect.closeTo(v, 6)));
    // Saturation from a grey layer removes the backdrop's colour, keeping its luminosity.
    const desat = blendRef("saturation", [0.8, 0.4, 0.2], grey(0.3));
    expect(desat[0]).toBeCloseTo(desat[1], 6);
    expect(desat[0]).toBeCloseTo(lum([0.8, 0.4, 0.2]), 6);
    // Luminosity takes the layer's luminosity.
    expect(lum(blendRef("luminosity", [0.8, 0.4, 0.2], [0.1, 0.9, 0.3]))).toBeCloseTo(lum([0.1, 0.9, 0.3]), 6);
  });

  it("never gives NaN, Inf or values outside 0..1", () => {
    const steps = [0, 1e-6, 0.1, 0.25, 0.5, 0.75, 0.9, 1 - 1e-6, 1];
    const colours: RGB[] = [];
    for (const r of steps) for (const g of [0, 0.5, 1]) for (const b of [0, 0.3, 1]) colours.push([r, g, b]);
    // Collected in plain loops with one expect at the end: ~1M expect calls are too slow for CI.
    const bad: string[] = [];
    for (const mode of REFERENCE_MODE_IDS) {
      for (const b of colours) {
        for (const s of colours) {
          const out = blendRef(mode, b, s);
          if (out.some((v) => !Number.isFinite(v) || v < -1e-9 || v > 1 + 1e-9)) {
            bad.push(`${mode}(${b}; ${s}) = ${out}`);
          }
        }
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });

  it("composites with straight alpha (W3C source-over)", () => {
    const half = compositeRef("normal", grey(0.2), 1, grey(0.8), 0.5);
    expect(half.a).toBe(1);
    expect(half.rgb[0]).toBeCloseTo(0.5, 9);
    // Over a transparent backdrop the layer shows unblended.
    const bare = compositeRef("multiply", grey(0.2), 0, grey(0.8), 1);
    expect(bare.rgb[0]).toBeCloseTo(0.8, 9);
  });
});
