import { describe, expect, it } from "vitest";
import { addLayer, documentFromImage, findLayer, paintLayer, ROOT_ID } from "./document";
import { paintOpBounds, setMaskInverted, type FillOp, type FillRegion } from "./paint";
import { regionBounds } from "./region";
import { deleteRegion, fillRegion, maskFromRegion } from "./selectionEdits";

const photo = () => documentFromImage({ id: "src", name: "photo", width: 400, height: 300 });
const region: FillRegion = { kind: "rect", x: 10, y: 20, width: 100, height: 50 };

describe("applying a selection", () => {
  it("deletes from a paint layer by erasing", () => {
    const p = paintLayer();
    const doc = deleteRegion(addLayer(photo(), p), p.id, false, region);
    const ops = (findLayer(doc.root, p.id) as typeof p).paint as FillOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: "fill", mode: "erase", region });
  });

  it("deletes from a photo by hiding through a mask (added if needed)", () => {
    const doc0 = photo();
    const id = doc0.root.children[0].id;
    const doc = deleteRegion(doc0, id, false, region);
    const mask = findLayer(doc.root, id)!.mask!;
    expect(mask.base).toBe("reveal");
    expect(mask.ops[0]).toMatchObject({ type: "fill", mode: "paint", color: "#000000", region });
    // On an inverted mask, hiding is white.
    const inv = deleteRegion(setMaskInverted(doc, id, true), id, true, region);
    expect(findLayer(inv.root, id)!.mask!.ops[1]).toMatchObject({ color: "#ffffff" });
  });

  it("deletes on a paint layer's mask when that's the target", () => {
    const p = paintLayer();
    let doc = maskFromRegion(addLayer(photo(), p), p.id, region);
    doc = deleteRegion(doc, p.id, true, { kind: "all" });
    const layer = findLayer(doc.root, p.id) as typeof p;
    expect(layer.paint).toHaveLength(0);
    expect(layer.mask!.ops).toHaveLength(2);
  });

  it("never touches the whole image", () => {
    const doc = photo();
    expect(deleteRegion(doc, ROOT_ID, false, region)).toBe(doc);
    expect(maskFromRegion(doc, ROOT_ID, region)).toBe(doc);
  });

  it("fills a paint layer or mask, or adds a paint layer above anything else", () => {
    const p = paintLayer();
    const doc = addLayer(photo(), p);
    const onPaint = fillRegion(doc, p.id, false, region, "#ff0000");
    expect(onPaint.added).toBeNull();
    expect((findLayer(onPaint.doc.root, p.id) as typeof p).paint[0]).toMatchObject({ color: "#ff0000", mode: "paint" });
    const photoId = doc.root.children[0].id;
    const onPhoto = fillRegion(doc, photoId, false, region, "#ff0000");
    expect(onPhoto.added).toBeTruthy();
    const ids = onPhoto.doc.root.children.map((c) => c.id);
    expect(ids.indexOf(onPhoto.added!)).toBe(ids.indexOf(photoId) + 1);
  });

  it("makes a hide-all mask revealing the selection, or adds it to an existing mask", () => {
    const doc0 = photo();
    const id = doc0.root.children[0].id;
    const doc = maskFromRegion(doc0, id, region);
    const mask = findLayer(doc.root, id)!.mask!;
    expect(mask.base).toBe("hide");
    expect(mask.ops[0]).toMatchObject({ color: "#ffffff", region });
    const again = maskFromRegion(doc, id, { kind: "ellipse", x: 0, y: 0, width: 10, height: 10 });
    expect(findLayer(again.root, id)!.mask!.ops).toHaveLength(2);
    expect(findLayer(again.root, id)!.mask!.base).toBe("hide");
  });
});

describe("region bounds", () => {
  const canvas = { width: 400, height: 300 };
  it("bounds shapes, polygons and combinations", () => {
    expect(regionBounds({ kind: "polygon", points: [10, 20, 50, 5, 30, 80] }, canvas)).toEqual({ x0: 10, y0: 5, x1: 50, y1: 80 });
    const steps = [
      { op: "add", shape: region },
      { op: "add", shape: { kind: "ellipse", x: 200, y: 100, width: 20, height: 20 } },
      { op: "subtract", shape: { kind: "rect", x: 0, y: 0, width: 400, height: 300 } },
    ] as const;
    expect(regionBounds({ kind: "combined", steps }, canvas)).toEqual({ x0: 10, y0: 20, x1: 220, y1: 120 });
    expect(regionBounds({ kind: "combined", steps: [...steps, { op: "invert" }] }, canvas)).toEqual({ x0: 0, y0: 0, x1: 400, y1: 300 });
    expect(regionBounds({ kind: "combined", steps: [] }, canvas)).toBeNull();
  });

  it("a fill op's box is its region's, a pixel wider, clipped to the canvas", () => {
    const op: FillOp = { type: "fill", id: "f", mode: "paint", color: "#000000", opacity: 1, region: { kind: "polygon", points: [-20, 10, 50, 10, 50, 60] } };
    expect(paintOpBounds(op, canvas)).toEqual({ x: 0, y: 9, width: 51, height: 52 });
  });
});
