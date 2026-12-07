import { describe, expect, it } from "vitest";
import { addLayer, documentFromImage, paintLayer, ROOT_ID } from "../doc/document";
import { addMask } from "../doc/paint";
import {
  cleanSettings,
  greyOf,
  loadSettings,
  planPaint,
  sizeToSlider,
  sliderToSize,
  stepHardness,
  stepSize,
  StrokeSmoother,
  swapBlackWhite,
} from "./brushCore";

const photoDoc = () => documentFromImage({ id: "src", name: "photo", width: 100, height: 100 });

describe("planPaint", () => {
  const doc = photoDoc();
  const photo = doc.root.children[0];
  const paint = paintLayer();
  const withPaint = addLayer(doc, paint);

  it("paints on the focused paint layer", () => {
    expect(planPaint(withPaint, null, paint, "paint")).toEqual({ kind: "target", target: { layerId: paint.id, mask: false } });
    expect(planPaint(withPaint, null, paint, "erase")).toEqual({ kind: "target", target: { layerId: paint.id, mask: false } });
  });

  it("makes a paint layer above a photo, or on top for the whole image", () => {
    expect(planPaint(doc, null, photo, "paint")).toEqual({ kind: "new-layer", anchorId: photo.id });
    expect(planPaint(doc, null, doc.root, "paint")).toEqual({ kind: "new-layer", anchorId: ROOT_ID });
  });

  it("erases a photo through its mask, and has nothing to erase on the whole image", () => {
    expect(planPaint(doc, null, photo, "erase")).toEqual({ kind: "hide", layerId: photo.id });
    expect(planPaint(doc, null, doc.root, "erase").kind).toBe("none");
  });

  it("uses an explicit mask target while it exists", () => {
    const masked = addMask(doc, photo.id);
    const target = { layerId: photo.id, mask: true };
    expect(planPaint(masked, target, doc.root, "paint")).toEqual({ kind: "target", target });
    expect(planPaint(masked, target, photo, "erase")).toEqual({ kind: "target", target });
    // No mask any more (deleted, or undone): back to the focused layer.
    expect(planPaint(doc, target, photo, "paint")).toEqual({ kind: "new-layer", anchorId: photo.id });
  });

  it("ignores a focused layer that no longer exists", () => {
    expect(planPaint(doc, null, paint, "paint")).toEqual({ kind: "new-layer", anchorId: ROOT_ID });
  });
});

describe("settings", () => {
  const defaults = { size: 20, hardness: 0.8, opacity: 1 };

  it("cleans and clamps", () => {
    expect(cleanSettings({ size: 0, hardness: 3, opacity: -1 }, defaults)).toEqual({ size: 1, hardness: 1, opacity: 0.01 });
    expect(cleanSettings({ size: "big" }, defaults)).toEqual(defaults);
    expect(cleanSettings(null, defaults)).toEqual(defaults);
  });

  it("loads from storage, falling back on bad data", () => {
    const store = (v: string | null) => ({ getItem: () => v });
    expect(loadSettings(store('{"size":55,"hardness":0.3,"opacity":0.5}'), "k", defaults)).toEqual({ size: 55, hardness: 0.3, opacity: 0.5 });
    expect(loadSettings(store("not json"), "k", defaults)).toEqual(defaults);
    expect(loadSettings(store(null), "k", defaults)).toEqual(defaults);
    expect(loadSettings(undefined, "k", defaults)).toEqual(defaults);
  });

  it("steps the size on a coarsening grid, and back", () => {
    expect(stepSize(1, -1)).toBe(1);
    expect(stepSize(9, 1)).toBe(10);
    expect(stepSize(10, 1)).toBe(15);
    expect(stepSize(12, 1)).toBe(15);
    expect(stepSize(10, -1)).toBe(9);
    expect(stepSize(50, -1)).toBe(45);
    expect(stepSize(50, 1)).toBe(60);
    expect(stepSize(2000, 1)).toBe(2000);
    for (let s = 1; s < 1500; s = stepSize(s, 1)) expect(stepSize(stepSize(s, 1), -1)).toBe(s);
  });

  it("steps hardness in quarters", () => {
    expect(stepHardness(0.8, 1)).toBe(1);
    expect(stepHardness(0.8, -1)).toBe(0.75);
    expect(stepHardness(0.75, -1)).toBe(0.5);
    expect(stepHardness(0, -1)).toBe(0);
    expect(stepHardness(1, 1)).toBe(1);
  });

  it("maps the size slider logarithmically, both ways", () => {
    expect(sliderToSize(0)).toBe(1);
    expect(sliderToSize(1)).toBe(2000);
    for (const s of [1, 7, 40, 300, 2000]) expect(sliderToSize(sizeToSlider(s))).toBe(s);
  });
});

describe("colours", () => {
  it("reads colours as the grey a mask sees", () => {
    expect(greyOf("#ffffff")).toBe("#ffffff");
    expect(greyOf("#000000")).toBe("#000000");
    expect(greyOf("#808080")).toBe("#808080");
    expect(greyOf("#ff0000")).toBe("#7f7f7f");
    expect(greyOf("#00ff00")).toBe("#dcdcdc");
  });

  it("swaps black and white", () => {
    expect(swapBlackWhite("#ffffff")).toBe("#000000");
    expect(swapBlackWhite("#000000")).toBe("#ffffff");
    expect(swapBlackWhite("#ff0000")).toBe("#ffffff");
  });
});

describe("StrokeSmoother", () => {
  it("adds nothing for a click, and skips jitter", () => {
    const s = new StrokeSmoother({ x: 10, y: 10 }, 0.5);
    expect(s.add({ x: 10.2, y: 10 })).toEqual([]);
    expect(s.finish({ x: 10.1, y: 10 })).toEqual([]);
  });

  it("follows a straight line exactly and ends at the pointer", () => {
    const s = new StrokeSmoother({ x: 0, y: 0 });
    const pts = [...s.add({ x: 10, y: 0 }), ...s.add({ x: 20, y: 0 }), ...s.finish({ x: 30, y: 0 })];
    expect(pts.every((p) => p.y === 0)).toBe(true);
    expect(pts.map((p) => p.x)).toEqual([...pts.map((p) => p.x)].sort((a, b) => a - b));
    expect(pts[pts.length - 1]).toEqual({ x: 30, y: 0 });
  });

  it("rounds off a corner, staying inside it", () => {
    const s = new StrokeSmoother({ x: 0, y: 0 });
    const pts = [...s.add({ x: 20, y: 0 }), ...s.add({ x: 20, y: 20 }), ...s.finish({ x: 20, y: 40 })];
    // Never through the raw corner itself, and never outside the corner's box.
    expect(pts.some((p) => p.x === 20 && p.y === 0)).toBe(false);
    expect(pts.every((p) => p.x <= 20 + 1e-9 && p.y >= -1e-9)).toBe(true);
    expect(pts[pts.length - 1]).toEqual({ x: 20, y: 40 });
  });

  it("trails the pointer by half a segment until it lifts", () => {
    const s = new StrokeSmoother({ x: 0, y: 0 });
    s.add({ x: 10, y: 0 });
    const pts = s.add({ x: 30, y: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 20, y: 0 });
  });
});
