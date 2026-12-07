import { describe, expect, it } from "vitest";
import {
  cropPixels,
  layerSources,
  layersToCopy,
  opaqueBounds,
  pastedLayer,
  pastedPixelsTransform,
  pasteLayers,
  selectionRect,
  useInternalClipboard,
} from "./clipboard";
import {
  addLayer,
  allLayers,
  blankDocument,
  documentFromImage,
  findLayer,
  groupLayers,
  paintLayer,
  ROOT_ID,
  type Document,
  type ImageLayer,
  type PaintLayer,
} from "./document";
import { addMask, appendPaintOp, rasterOp } from "./paint";

const photo = { id: "src1", name: "photo.HEIC", width: 400, height: 300 };
const cutout = { id: "src2", name: "mask.png", width: 400, height: 300 };
const canvas = { width: 400, height: 300 };
const at = { x: 200, y: 150, scaleX: 1, scaleY: 1, rotation: 0 };

/** A photo with a cutout mask (a raster op), then a paint layer, then a group of a paint layer. */
function sample(): Document {
  let doc = documentFromImage(photo);
  const photoId = doc.root.children[0].id;
  doc = addMask(doc, photoId);
  doc = appendPaintOp(doc, { layerId: photoId, mask: true }, rasterOp(cutout, at));
  doc = addLayer(doc, paintLayer("A"));
  doc = addLayer(doc, paintLayer("B"));
  return groupLayers(doc, [doc.root.children[2].id]).doc;
}

describe("selectionRect", () => {
  it("rounds a selection's box out to whole pixels and clips it to the canvas", () => {
    expect(selectionRect({ kind: "rect", x: 10.4, y: 20.6, width: 50, height: 30 }, canvas)).toEqual({ x: 10, y: 20, width: 51, height: 31 });
    expect(selectionRect({ kind: "ellipse", x: -20, y: 250, width: 100, height: 100 }, canvas)).toEqual({ x: 0, y: 250, width: 80, height: 50 });
    expect(selectionRect({ kind: "all" }, canvas)).toEqual({ x: 0, y: 0, ...canvas });
  });

  it("is null for a selection off the canvas, and covers everything once inverted", () => {
    expect(selectionRect({ kind: "rect", x: 500, y: 10, width: 20, height: 20 }, canvas)).toBeNull();
    const inverted = { kind: "combined" as const, steps: [{ op: "add" as const, shape: { kind: "rect" as const, x: 1, y: 1, width: 2, height: 2 } }, { op: "invert" as const }] };
    expect(selectionRect(inverted, canvas)).toEqual({ x: 0, y: 0, ...canvas });
  });
});

describe("pixels", () => {
  it("finds the box of pixels with any alpha, and crops to it", () => {
    const w = 5;
    const data = new Uint8Array(w * 4 * 4);
    data[(1 * w + 2) * 4 + 3] = 9;
    data[(2 * w + 3) * 4 + 3] = 255;
    data[(2 * w + 3) * 4] = 77;
    const box = opaqueBounds(data, w, 4)!;
    expect(box).toEqual({ x: 2, y: 1, width: 2, height: 2 });
    const cropped = cropPixels(data, w, box);
    expect(cropped.length).toBe(16);
    expect([cropped[3], cropped[12], cropped[15]]).toEqual([9, 77, 255]);
    expect(opaqueBounds(new Uint8Array(16), 2, 2)).toBeNull();
  });

  it("pastes pixels where they were copied, centring them only if that's off this canvas (not in place)", () => {
    const rect = { x: 100, y: 50, width: 40, height: 21 };
    expect(pastedPixelsTransform(rect, canvas, false)).toEqual({ x: 120, y: 60.5, scaleX: 1, scaleY: 1, rotation: 0 });
    const far = { x: 900, y: 700, width: 40, height: 21 };
    // Centred on whole pixels: its left edge at 180, its top at 140.
    expect(pastedPixelsTransform(far, canvas, false)).toMatchObject({ x: 200, y: 150.5 });
    expect(pastedPixelsTransform(far, canvas, true)).toMatchObject({ x: 920, y: 710.5 });
  });
});

describe("layer copies", () => {
  it("takes the selected layers bottom to top, without the whole image or layers inside a copied group", () => {
    const doc = sample();
    const [p, a, group] = doc.root.children;
    const b = group.kind === "group" ? group.children[0] : group;
    expect(layersToCopy(doc, [group.id, ROOT_ID, p.id, b.id, "gone"]).map((l) => l.id)).toEqual([p.id, group.id]);
    expect(layersToCopy(doc, [b.id, a.id]).map((l) => l.id)).toEqual([a.id, b.id]);
  });

  it("lists the image sources they need: photos and raster ops in paint layers and masks", () => {
    const doc = sample();
    expect(layerSources(doc.root.children).map((s) => s.id)).toEqual(["src1", "src2"]);
    expect(layerSources([doc.root.children[1]])).toEqual([]);
  });

  it("pastes copies with new ids above the anchor, in order, keeping everything else", () => {
    const doc = sample();
    const [p, a] = doc.root.children;
    const { doc: next, ids } = pasteLayers(doc, [p, a], p.id);
    expect(next.root.children.map((l) => l.id)).toEqual([p.id, ...ids, a.id, doc.root.children[2].id]);
    const copy = findLayer(next.root, ids[0]) as ImageLayer;
    expect(copy.id).not.toBe(p.id);
    expect(copy.source).toBe((p as ImageLayer).source);
    expect(copy.mask).toEqual(p.mask);
    expect(copy.ops.map((o) => o.opId)).toEqual(p.ops.map((o) => o.opId));
    expect(copy.ops.every((o, i) => o.uid !== p.ops[i].uid)).toBe(true);
    // Every id in a pasted group is new too.
    const { doc: withGroup, ids: groupIds } = pasteLayers(doc, [doc.root.children[2]], "missing");
    const pasted = findLayer(withGroup.root, groupIds[0])!;
    expect(withGroup.root.children[withGroup.root.children.length - 1].id).toBe(pasted.id); // a missing anchor: on top
    const oldIds = new Set(allLayers(doc.root).map((l) => l.id));
    expect(allLayers(pasted).some((l) => oldIds.has(l.id))).toBe(false);
  });

  it("swaps in sources added again for another document", () => {
    const doc = sample();
    const map = new Map([
      ["src1", { ...photo, id: "src9" }],
      ["src2", { ...cutout, id: "src10" }],
    ]);
    const copy = pastedLayer(doc.root.children[0], map) as ImageLayer;
    expect(copy.source.id).toBe("src9");
    const raster = copy.mask!.ops[0];
    expect(raster.type === "raster" && raster.source.id).toBe("src10");
    // Into a blank document, as the only layer.
    const { doc: other } = pasteLayers(blankDocument(400, 300), [doc.root.children[0]], ROOT_ID, map);
    expect((other.root.children[0] as ImageLayer).source.id).toBe("src9");
    // A paint layer's own raster ops are remapped too.
    const p: PaintLayer = { ...paintLayer(), paint: [rasterOp(cutout, at)] };
    const op = (pastedLayer(p, map) as PaintLayer).paint[0];
    expect(op.type === "raster" && op.source.id).toBe("src10");
  });
});

describe("which clipboard ⌘V uses", () => {
  it("ours while the pasteboard hasn't changed since our copy", () => {
    expect(useInternalClipboard(12, 12)).toBe(true);
    expect(useInternalClipboard(12, 13)).toBe(false); // copied in another app since
    expect(useInternalClipboard(undefined, 12)).toBe(false); // nothing of ours
    expect(useInternalClipboard(12, null)).toBe(true); // the pasteboard can't be asked
    expect(useInternalClipboard(null, 12)).toBe(true); // our write failed
  });
});
