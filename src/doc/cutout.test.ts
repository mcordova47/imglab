import { describe, expect, it } from "vitest";
import type { SourceFile } from "../app/sources";
import { decodeProject, encodeProject } from "../io/project";
import { setCutoutMask } from "./cutout";
import { addLayer, documentFromImage, findLayer, paintLayer, type ImageLayer } from "./document";
import { addMask, appendPaintOp, paintSources, setMaskInverted, strokeOp } from "./paint";
import { docStore } from "./store";

const photo = { id: "src1", name: "photo.HEIC", width: 400, height: 300 };
const cutout = { id: "src2", name: "photo cutout.png", width: 200, height: 150 };

function placed() {
  const doc = documentFromImage(photo);
  const layer = doc.root.children[0] as ImageLayer;
  const transform = { x: 120, y: 90, scaleX: 0.5, scaleY: -0.5, rotation: 30 };
  return { doc: { ...doc, root: { ...doc.root, children: [{ ...layer, transform }] } }, id: layer.id };
}

describe("subject cutout mask", () => {
  it("hides everything but a raster op placed exactly over the layer", () => {
    const { doc, id } = placed();
    const next = setCutoutMask(doc, id, cutout);
    const mask = findLayer(next.root, id)!.mask!;
    expect(mask.base).toBe("hide");
    expect(mask.enabled).toBe(true);
    expect(mask.ops).toHaveLength(1);
    const op = mask.ops[0];
    if (op.type !== "raster") throw new Error("expected a raster op");
    expect(op.source).toBe(cutout);
    expect(op.opacity).toBe(1);
    // In the layer's own space (linked): centred, half-size cutout pixels drawn at twice
    // the size, whatever the layer's placement, flip and rotation.
    expect(op.transform).toEqual({ x: 0, y: 0, scaleX: 2, scaleY: 2, rotation: 0 });
    expect(op.space).toBeUndefined();
  });

  it("replaces an existing mask (painted or inverted), and leaves other layers alone", () => {
    const { doc, id } = placed();
    let d = addMask(doc, id, "reveal");
    d = appendPaintOp(d, { layerId: id, mask: true }, strokeOp({}, 1, 1));
    d = setMaskInverted(d, id, true);
    const next = setCutoutMask(d, id, cutout);
    const mask = findLayer(next.root, id)!.mask!;
    expect(mask.inverted).toBeUndefined();
    expect(mask.ops.map((o) => o.type)).toEqual(["raster"]);
    const paint = paintLayer();
    const withPaint = addLayer(doc, paint);
    expect(setCutoutMask(withPaint, paint.id, cutout)).toBe(withPaint);
  });

  it("stays editable: brush strokes go on top of the cutout", () => {
    const { doc, id } = placed();
    const next = appendPaintOp(
      setCutoutMask(doc, id, cutout),
      { layerId: id, mask: true },
      strokeOp({ color: "#000000" }, 5, 5),
    );
    expect(findLayer(next.root, id)!.mask!.ops.map((o) => o.type)).toEqual(["raster", "stroke"]);
  });

  it("is one undo step", () => {
    const { doc, id } = placed();
    docStore.reset(doc);
    docStore.update((d) => setCutoutMask(d, id, cutout));
    expect(findLayer(docStore.get().root, id)!.mask).toBeDefined();
    docStore.undo();
    expect(findLayer(docStore.get().root, id)!.mask).toBeUndefined();
  });

  it("saves the cutout's pixels with the project", () => {
    const { doc, id } = placed();
    const next = setCutoutMask(doc, id, cutout);
    expect(paintSources(next.root)).toEqual([cutout]);
    const sources = new Map<string, SourceFile>([
      ["src1", { name: "photo.HEIC", bytes: new Uint8Array([1]), mime: "image/heic" }],
      ["src2", { name: "photo cutout.png", bytes: new Uint8Array([2]), mime: "image/png" }],
    ]);
    const loaded = decodeProject(encodeProject(next, sources));
    expect(loaded.doc).toEqual(next);
    expect(loaded.sources.get("src2")?.bytes).toEqual(new Uint8Array([2]));
  });
});
