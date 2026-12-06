import { describe, expect, it } from "vitest";
import { nearestFace, weightOptions, type InstalledFace } from "./fonts";

const face = (weight: number, italic: boolean, style: string): InstalledFace => ({ weight, italic, style, path: null });

const poiret = [face(400, false, "Regular")];
const avenir = [
  face(300, false, "Light"),
  face(400, false, "Book"),
  face(500, false, "Medium"),
  face(800, false, "Heavy"),
  face(400, true, "Book Oblique"),
  face(800, true, "Heavy Oblique"),
];

describe("installed faces", () => {
  it("snaps to the only face of a one-face family", () => {
    expect(nearestFace(poiret, 100, false)).toEqual({ weight: 400, italic: false });
    expect(nearestFace(poiret, 700, true)).toEqual({ weight: 400, italic: false });
  });

  it("keeps the slant when the family has it, then takes the nearest weight", () => {
    expect(nearestFace(avenir, 700, true)).toEqual({ weight: 800, italic: true });
    expect(nearestFace(avenir, 600, false)).toEqual({ weight: 500, italic: false });
    expect(nearestFace(avenir, 350, false)).toEqual({ weight: 300, italic: false }); // tie → lighter
    expect(nearestFace(avenir, 500, false)).toEqual({ weight: 500, italic: false });
  });

  it("leaves the style alone when the faces aren't known", () => {
    expect(nearestFace([], 300, true)).toEqual({ weight: 300, italic: true });
  });

  it("offers only installed weights, named by their faces", () => {
    expect(weightOptions(poiret, 400)).toEqual([[400, "Regular"]]);
    expect(weightOptions(avenir, 400)).toEqual([
      [300, "Light"],
      [400, "Book"],
      [500, "Medium"],
      [800, "Heavy"],
    ]);
    // An italic-only weight is named without "Italic".
    expect(weightOptions([face(400, false, "Regular"), face(700, true, "Bold Italic")], 400)).toEqual([
      [400, "Regular"],
      [700, "Bold"],
    ]);
  });

  it("keeps a weight that isn't installed visible, and lists every weight when faces are unknown", () => {
    expect(weightOptions(poiret, 100)).toEqual([
      [100, "Thin (not installed)"],
      [400, "Regular"],
    ]);
    expect(weightOptions([], 400)).toHaveLength(9);
  });
});
