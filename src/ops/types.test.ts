import { describe, expect, it } from "vitest";
import { defineOp, hexToLinear, packParams, uniformSlots } from "./types";

const wgsl = "fn apply(px: vec2i) -> vec4f { return load(px); }";

describe("op params", () => {
  it("packs numbers and colours in declaration order, colours as three linear floats", () => {
    const def = defineOp({
      id: "t",
      name: "T",
      params: [
        { key: "a", label: "A", min: 0, max: 1, default: 0.25 },
        { kind: "color", key: "c", label: "C", default: "#ffffff" },
        { key: "b", label: "B", min: 0, max: 9, default: 3 },
      ],
      wgsl,
    });
    expect(uniformSlots(def).map((s) => [s.param.key, s.offset, s.size])).toEqual([
      ["a", 0, 1],
      ["c", 1, 3],
      ["b", 4, 1],
    ]);
    const packed = packParams(def, { a: 0.5, c: "#808080" });
    expect(packed.length).toBe(16);
    expect(packed[0]).toBe(0.5);
    expect(packed[1]).toBeCloseTo(0.2159, 4); // sRGB 128 in linear light
    expect(packed[2]).toBeCloseTo(packed[1]);
    expect(packed[4]).toBe(3); // the default
  });

  it("reads hex colours as linear light", () => {
    expect(hexToLinear("#ffffff")).toEqual([1, 1, 1]);
    expect(hexToLinear("#000000")).toEqual([0, 0, 0]);
    expect(hexToLinear("nonsense")).toEqual([0, 0, 0]);
  });

  it("refuses more than 16 uniform floats", () => {
    const colors = Array.from({ length: 6 }, (_, i) => ({
      kind: "color" as const,
      key: `c${i}`,
      label: "C",
      default: "#000000",
    }));
    expect(() => defineOp({ id: "t", name: "T", params: colors, wgsl })).toThrow(/16 uniform floats/);
  });
});
