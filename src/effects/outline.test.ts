import { describe, expect, it } from "vitest";
import outline, { outlineBand } from "./outline.effect";
import { effectDefs } from "./registry";
import { placementOf } from "./types";

describe("outline", () => {
  it("covers `width` px outside, centred on, or inside the edge", () => {
    expect(outlineBand("center", 6)).toEqual({ inner: -3, outer: 3 });
    expect(outlineBand("inside", 6)).toEqual({ inner: -6, outer: 0 });
    // Outside tucks 1 px under the layer, which hides it, to close the antialiased seam.
    expect(outlineBand("outside", 6)).toEqual({ inner: -1, outer: 6 });
  });

  it("sits behind the layer when outside and above it otherwise", () => {
    expect(placementOf(outline, { position: "outside" })).toBe("behind");
    expect(placementOf(outline, { position: "center" })).toBe("above");
    expect(placementOf(outline, { position: "inside" })).toBe("above");
    expect(placementOf(outline, {})).toBe("behind");
    expect(placementOf(outline, { position: "sideways" })).toBe("behind");
  });

  it("maps its params to a distance band with no offset or spread", () => {
    const fill = outline.fill({ color: "#ff0000", width: 4, position: "inside" });
    expect(fill.shape).toEqual({ kind: "distance", inner: -4, outer: 0 });
    expect(fill).toMatchObject({ invert: false, spread: 0, offset: { x: 0, y: 0 }, color: "#ff0000" });
  });

  it("stacks above every other effect and is listed after them", () => {
    const defs = effectDefs();
    expect(defs[defs.length - 1].kind).toBe("outline");
    expect(defs.filter((d) => d.kind !== "outline").every((d) => d.order < outline.order)).toBe(true);
  });
});
