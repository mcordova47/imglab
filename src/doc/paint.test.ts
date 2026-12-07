import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { SourceFile } from "../app/sources";
import { decodeProject, encodeProject, migrate, PROJECT_VERSION } from "../io/project";
import { addLayer, documentFromImage, duplicateLayers, findLayer, paintLayer, ROOT_ID, type Document } from "./document";
import {
  addMask,
  appendPaintOp,
  deleteMask,
  extendStroke,
  fillOp,
  normalizePaint,
  paintOpBounds,
  paintOpsOf,
  rasterOp,
  removePaintOp,
  replacePaintOp,
  setMaskEnabled,
  setMaskInverted,
  setPaintOps,
  strokeOp,
  strokeStamps,
  type PaintTarget,
  type StrokeOp,
} from "./paint";
import { docStore } from "./store";

const photo = { id: "src1", name: "photo.HEIC", width: 400, height: 300 };
const sources = new Map<string, SourceFile>([["src1", { name: "photo.HEIC", bytes: new Uint8Array([1, 2, 3]), mime: "image/heic" }]]);

function withPaint(): { doc: Document; target: PaintTarget } {
  const layer = paintLayer();
  return { doc: addLayer(documentFromImage(photo), layer), target: { layerId: layer.id, mask: false } };
}

describe("paint ops", () => {
  it("appends, replaces, removes and sets ops without touching other layers", () => {
    const { doc, target } = withPaint();
    const photoLayer = doc.root.children[0];
    const s = strokeOp({ color: "#ff0000" }, 10, 10);
    const a = appendPaintOp(doc, target, s);
    expect(paintOpsOf(a, target)).toEqual([s]);
    expect(a.root.children[0]).toBe(photoLayer);
    const longer = extendStroke(s, 20, 30);
    const b = replacePaintOp(a, target, longer);
    expect(paintOpsOf(b, target)).toEqual([longer]);
    expect(replacePaintOp(b, target, longer)).toBe(b); // no change, no new document
    expect(removePaintOp(b, target, s.id)).not.toBe(b);
    expect(paintOpsOf(removePaintOp(b, target, s.id), target)).toEqual([]);
    expect(removePaintOp(b, target, "nope")).toBe(b);
    const ops = paintOpsOf(b, target)!;
    expect(setPaintOps(b, target, ops)).toBe(b);
  });

  it("refuses targets that don't exist", () => {
    const { doc } = withPaint();
    const imageId = doc.root.children[0].id;
    // An image layer has no paint, and no mask until one is added.
    expect(appendPaintOp(doc, { layerId: imageId, mask: false }, fillOp({ kind: "all" }, "#fff"))).toBe(doc);
    expect(appendPaintOp(doc, { layerId: imageId, mask: true }, fillOp({ kind: "all" }, "#fff"))).toBe(doc);
  });

  it("grows a stroke as flat point arrays, rounded to 1/100 px, without changing the old one", () => {
    const s = strokeOp({}, 1.23456, 2);
    const t = extendStroke(s, 3.333333, 4);
    expect(s.points).toEqual([1.23, 2]);
    expect(t.points).toEqual([1.23, 2, 3.33, 4]);
    expect(t.pressure).toBeUndefined();
    expect(extendStroke(t, 5, 6, 0.5).pressure).toEqual([1, 1, 0.5]);
  });

  it("spaces stamps evenly along the path, carrying over between segments", () => {
    const s: StrokeOp = { ...strokeOp({ size: 10, spacing: 0.5 }, 0, 0), points: [0, 0, 7, 0, 7, 8] };
    // Every 5 px along a 15 px path: at 0, 5, 10 and 15.
    expect([...strokeStamps(s)]).toEqual([0, 0, 5, 0, 7, 3, 7, 8]);
    expect(strokeStamps({ ...s, points: [4, 4] }).length).toBe(2); // a dab
  });

  it("bounds an op by its brush, clipped to the canvas", () => {
    const canvas = { width: 100, height: 100 };
    const s = { ...strokeOp({ size: 10 }, 50, 50), points: [50, 50, 60, 52] };
    expect(paintOpBounds(s, canvas)).toEqual({ x: 43, y: 43, width: 24, height: 16 });
    expect(paintOpBounds(fillOp({ kind: "all" }, "#000"), canvas)).toEqual({ x: 0, y: 0, width: 100, height: 100 });
    expect(paintOpBounds(fillOp({ kind: "rect", x: 200, y: 0, width: 5, height: 5 }, "#000"), canvas)).toBeNull();
  });

  it("a stroke drawn as a grouped drag is one undo step", () => {
    const { doc, target } = withPaint();
    docStore.reset(doc);
    let s = strokeOp({}, 0, 0);
    docStore.update((d) => appendPaintOp(d, target, s), { group: "stroke" });
    for (let i = 1; i < 20; i++) {
      s = extendStroke(s, i, i);
      docStore.update((d) => replacePaintOp(d, target, s), { group: "stroke" });
    }
    docStore.endGroup();
    expect((paintOpsOf(docStore.get(), target)![0] as StrokeOp).points.length).toBe(40);
    docStore.undo();
    expect(docStore.get()).toBe(doc);
  });
});

describe("masks", () => {
  it("adds, toggles, inverts and deletes a mask, and paints on it", () => {
    const { doc, target } = withPaint();
    const id = target.layerId;
    const m = addMask(doc, id, "hide");
    expect(findLayer(m.root, id)!.mask).toEqual({ enabled: true, base: "hide", ops: [] });
    expect(addMask(m, id)).toBe(m); // already has one
    const off = setMaskEnabled(m, id, false);
    expect(findLayer(off.root, id)!.mask!.enabled).toBe(false);
    expect(setMaskEnabled(off, id, false)).toBe(off);
    const inv = setMaskInverted(m, id, true);
    expect(findLayer(inv.root, id)!.mask!.inverted).toBe(true);
    expect("inverted" in findLayer(setMaskInverted(inv, id, false).root, id)!.mask!).toBe(false);
    const fill = fillOp({ kind: "rect", x: 0, y: 0, width: 10, height: 10 }, "#ffffff");
    const painted = appendPaintOp(m, { layerId: id, mask: true }, fill);
    expect(findLayer(painted.root, id)!.mask!.ops).toEqual([fill]);
    // The layer's own paint is separate from its mask's.
    expect(paintOpsOf(painted, target)).toEqual([]);
    const gone = deleteMask(painted, id);
    expect("mask" in findLayer(gone.root, id)!).toBe(false);
    expect(deleteMask(gone, id)).toBe(gone);
  });

  it("never goes on the whole image", () => {
    const doc = documentFromImage(photo);
    expect(addMask(doc, ROOT_ID)).toBe(doc);
  });

  it("is copied with its layer", () => {
    const { doc, target } = withPaint();
    const m = addMask(doc, target.layerId);
    const { doc: dup, ids } = duplicateLayers(m, [target.layerId]);
    expect(findLayer(dup.root, ids[0])!.mask).toEqual(findLayer(m.root, target.layerId)!.mask);
  });
});

describe("paint in projects", () => {
  const cutout = { id: "src7", name: "cutout.png", width: 400, height: 300 };
  const cutoutFile: SourceFile = { name: "cutout.png", bytes: new Uint8Array([9, 9]), mime: "image/png" };

  function paintedDoc(): Document {
    const { doc, target } = withPaint();
    const imageId = doc.root.children[0].id;
    let d = appendPaintOp(doc, target, extendStroke(strokeOp({ color: "#123456", size: 12 }, 1, 2), 30, 40));
    d = appendPaintOp(d, target, fillOp({ kind: "ellipse", x: 5, y: 5, width: 50, height: 40 }, "#ffffff", 0.5, "erase"));
    d = setMaskInverted(addMask(d, imageId, "hide"), imageId, true);
    return appendPaintOp(d, { layerId: imageId, mask: true }, rasterOp(cutout, { x: 200, y: 150, scaleX: 1, scaleY: 1, rotation: 0 }));
  }

  it("round-trips paint layers and masks, saving a raster op's source like a photo's", () => {
    const doc = paintedDoc();
    const all = new Map([...sources, ["src7", cutoutFile]]);
    const bytes = encodeProject(doc, all);
    expect(Object.keys(unzipSync(bytes)).sort()).toEqual(["document.json", "sources/src1.heic", "sources/src7.png"]);
    const loaded = decodeProject(bytes);
    expect(loaded.doc).toEqual(doc);
    expect(loaded.sources.get("src7")?.mime).toBe("image/png");
  });

  it("refuses to save a raster op whose pixels aren't in the source store", () => {
    expect(() => encodeProject(paintedDoc(), sources)).toThrow(/cutout\.png/);
  });

  it("opens older documents (no paint layers or masks) unchanged", () => {
    const old = JSON.parse(JSON.stringify(documentFromImage(photo)));
    const doc = migrate({ format: "imglab", version: PROJECT_VERSION, document: old });
    expect(doc).toEqual(old);
    expect(doc.root).toBe(normalizePaint(doc.root));
  });

  it("repairs damaged paint data on load", () => {
    const json = JSON.parse(JSON.stringify(paintedDoc()));
    delete json.root.children[1].paint;
    json.root.children[0].mask = { enabled: true };
    const doc = migrate({ format: "imglab", version: PROJECT_VERSION, document: json });
    expect(doc.root.children[1]).toMatchObject({ kind: "paint", paint: [] });
    expect("mask" in doc.root.children[0]).toBe(false);
  });
});
