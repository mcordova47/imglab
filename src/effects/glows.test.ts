import { describe, expect, it } from "vitest";
import { createEffect } from "../doc/effects";
import { effectDefs, findEffect } from "./registry";
import { offsetFor } from "./types";

const fill = (kind: string, params: Record<string, number | string> = {}) => {
  const e = createEffect(kind);
  return findEffect(kind)!.fill({ ...e.params, ...params });
};

describe("glows and inner shadow", () => {
  it("are listed shadow, then glow, outside before inside", () => {
    const kinds = effectDefs().map((d) => d.kind);
    const mine = ["drop-shadow", "inner-shadow", "outer-glow", "inner-glow"];
    expect(kinds.filter((k) => mine.includes(k))).toEqual(mine);
  });

  it("stack as in Photoshop: outer glow over drop shadow, inner shadow over inner glow", () => {
    const order = (k: string) => findEffect(k)!.order;
    expect(order("outer-glow")).toBeGreaterThan(order("drop-shadow"));
    expect(order("inner-shadow")).toBeGreaterThan(order("inner-glow"));
  });

  it("start with Photoshop-like defaults", () => {
    expect(createEffect("outer-glow")).toMatchObject({ opacity: 0.75, blend: "screen", params: { size: 15, spread: 0 } });
    expect(createEffect("inner-shadow")).toMatchObject({
      opacity: 0.5,
      blend: "multiply",
      params: { color: "#000000", angle: 120, distance: 5, size: 5, choke: 0 },
    });
    expect(createEffect("inner-glow")).toMatchObject({ opacity: 0.75, blend: "screen", params: { size: 10, choke: 0, source: "edge" } });
  });

  it("map to the alpha-fill pipeline", () => {
    expect(fill("outer-glow", { size: 30, spread: 50 })).toMatchObject({ invert: false, spread: 0.5, offset: { x: 0, y: 0 }, shape: { sigma: 10 } });
    const inner = fill("inner-shadow", { choke: 20 });
    expect(inner).toMatchObject({ invert: true, spread: 0.2 });
    expect(inner.offset).toEqual(offsetFor(120, 5));
    expect(fill("inner-glow")).toMatchObject({ invert: true, offset: { x: 0, y: 0 } });
    // Center glows from the middle: the soft shape itself, not inverted.
    expect(fill("inner-glow", { source: "center" }).invert).toBe(false);
  });
});
