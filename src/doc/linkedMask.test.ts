import { describe, expect, it } from "vitest";
import { migrate, PROJECT_VERSION } from "../io/project";
import { setCutoutMask } from "./cutout";
import {
  addLayer,
  documentFromImage,
  duplicateLayers,
  findLayer,
  groupLayers,
  paintLayer,
  setTextProps,
  setTransform,
  textLayer,
  translateLayers,
  type Document,
  type ImageLayer,
  type Layer,
  type TextLayer,
  type TextStyle,
} from "./document";
import { apply, compose, IDENTITY, type Affine, type Point } from "./geometry";
import {
  addMask,
  appendPaintOp,
  fillOp,
  linkCanvasMasks,
  paintOpBounds,
  rasterOp,
  replacePaintOp,
  strokeOp,
  extendStroke,
  type PaintOp,
  type StrokeOp,
} from "./paint";
import { flipTransform, invert, layerFrame, maskFrame, scaleTransform, stretch } from "./transform";
import { placedLayers, rotateLayers, scaleLayers } from "./multiTransform";
import { layersToCopy, pasteLayers } from "./clipboard";

const photo = { id: "src1", name: "photo.HEIC", width: 400, height: 300 };
const cutout = { id: "src2", name: "photo cutout.png", width: 200, height: 150 };

/** A photo placed off-centre, shrunk, squashed and turned, with an empty reveal mask. */
function placed(): { doc: Document; id: string } {
  const doc = documentFromImage({ ...photo });
  const layer = doc.root.children[0] as ImageLayer;
  const transform = { x: 150, y: 120, scaleX: 0.5, scaleY: 0.4, rotation: 30 };
  const moved = { ...doc, root: { ...doc.root, children: [{ ...layer, transform }] } };
  return { doc: addMask(moved, layer.id), id: layer.id };
}

const maskOps = (doc: Document, id: string) => findLayer(doc.root, id)!.mask!.ops;

/** Where an op's own point lands on the canvas, through its space and its layer's frame. */
function onCanvas(doc: Document, id: string, op: PaintOp, p: Point): Point {
  const frame = maskFrame(findLayer(doc.root, id)!) ?? IDENTITY;
  return apply(op.space ? compose(op.space, frame) : frame, p);
}

const close = (a: Point, b: Point) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("linked masks", () => {
  it("store a stroke drawn in canvas pixels so it lands under the pointer", () => {
    const { doc, id } = placed();
    const target = { layerId: id, mask: true };
    let s = strokeOp({ size: 20 }, 140, 110);
    let d = appendPaintOp(doc, target, s);
    s = extendStroke(s, 160, 125);
    d = replacePaintOp(d, target, s);
    const [stored] = maskOps(d, id) as StrokeOp[];
    expect(stored.points).toEqual(s.points);
    expect(stored.space).toBeDefined();
    close(onCanvas(d, id, stored, { x: 140, y: 110 }), { x: 140, y: 110 });
    close(onCanvas(d, id, stored, { x: 160, y: 125 }), { x: 160, y: 125 });
  });

  it("move, scale, rotate and flip with the layer, unchanged in the document", () => {
    const { doc, id } = placed();
    const d = appendPaintOp(doc, { layerId: id, mask: true }, strokeOp({}, 140, 110));
    const op = maskOps(d, id)[0];
    const start = (findLayer(d.root, id) as ImageLayer).transform;
    // The canvas point under layer pixel `q`, before and after an edit, is where the mask point goes.
    const follows = (next: Document) => {
      expect(maskOps(next, id)[0]).toBe(op);
      const t = (findLayer(next.root, id) as ImageLayer).transform;
      const q = apply(invert(layerFrame(start)), { x: 140, y: 110 });
      close(onCanvas(next, id, op, { x: 140, y: 110 }), apply(layerFrame(t), q));
    };
    follows(translateLayers(d, [id], 37, -12));
    follows(setTransform(d, id, scaleTransform(start, 400, 300, { hx: 1, hy: 1 }, { x: 300, y: 260 }, false)));
    follows(setTransform(d, id, { ...start, rotation: -75 }));
    follows(setTransform(d, id, flipTransform(start, "horizontal")));
    follows(setTransform(d, id, flipTransform(start, "vertical")));
  });

  it("follow a group's move, and are copied with a duplicate", () => {
    const { doc, id } = placed();
    const d = appendPaintOp(doc, { layerId: id, mask: true }, strokeOp({}, 140, 110));
    const { doc: grouped, groupId } = groupLayers(d, [id]);
    const moved = translateLayers(grouped!, [groupId!], 10, 20);
    const op = maskOps(moved, id)[0];
    close(onCanvas(moved, id, op, { x: 140, y: 110 }), { x: 150, y: 130 });
    const dup = duplicateLayers(d, [id]);
    const copy = findLayer(dup.doc.root, dup.ids[0])!;
    expect(copy.mask).toEqual(findLayer(d.root, id)!.mask);
  });

  it("stay in canvas pixels on paint layers and groups", () => {
    const paint = paintLayer();
    let d = addMask(addLayer(documentFromImage(photo), paint), paint.id);
    d = appendPaintOp(d, { layerId: paint.id, mask: true }, strokeOp({}, 5, 6));
    expect(maskOps(d, paint.id)[0].space).toBeUndefined();
    const { doc: grouped, groupId } = groupLayers(d, [paint.id]);
    const g = appendPaintOp(addMask(grouped!, groupId!), { layerId: groupId!, mask: true }, fillOp({ kind: "all" }, "#000000"));
    expect(maskOps(g, groupId!)[0].space).toBeUndefined();
  });

  it("store nothing on a layer scaled to nothing", () => {
    const { doc, id } = placed();
    const flat = setTransform(doc, id, { x: 10, y: 10, scaleX: 0, scaleY: 1, rotation: 0 });
    expect(appendPaintOp(flat, { layerId: id, mask: true }, strokeOp({}, 1, 1))).toBe(flat);
  });

  it("place a cutout over the layer wherever it is", () => {
    const { doc, id } = placed();
    const d = setCutoutMask(doc, id, cutout);
    const op = maskOps(d, id)[0];
    if (op.type !== "raster") throw new Error("expected a raster op");
    // The cutout's corner pixel lands on the layer's corner.
    const t = (findLayer(d.root, id) as ImageLayer).transform;
    const cornerOfCutout = { x: op.transform.x - (cutout.width / 2) * op.transform.scaleX, y: op.transform.y - (cutout.height / 2) * op.transform.scaleY };
    close(onCanvas(d, id, op, cornerOfCutout), apply(layerFrame(t), { x: -photo.width / 2, y: -photo.height / 2 }));
  });

  it("bound ops on the canvas through the layer's placement", () => {
    const { doc, id } = placed();
    const d = appendPaintOp(doc, { layerId: id, mask: true }, fillOp({ kind: "rect", x: 100, y: 100, width: 20, height: 10 }, "#000000"));
    const op = maskOps(d, id)[0];
    const frame = maskFrame(findLayer(d.root, id)!)!;
    // The rect plus a pixel of margin (and up to a pixel more from rounding through the map).
    const near = (b: ReturnType<typeof paintOpBounds>, x: number, y: number) => {
      expect([b!.x, b!.y]).toEqual([x, y]);
      expect(b!.width - 22).toBeGreaterThanOrEqual(0);
      expect(b!.width - 22).toBeLessThanOrEqual(1);
      expect(b!.height - 12).toBeGreaterThanOrEqual(0);
      expect(b!.height - 12).toBeLessThanOrEqual(1);
    };
    near(paintOpBounds(op, { width: 400, height: 300 }, frame), 99, 99);
    // After a move, the box moves with it.
    const moved = translateLayers(d, [id], 50, 30);
    near(paintOpBounds(op, { width: 400, height: 300 }, maskFrame(findLayer(moved.root, id)!)!), 149, 129);
  });

  it("stretch measures the least and most a map stretches", () => {
    const s = stretch(layerFrame({ x: 0, y: 0, scaleX: -0.5, scaleY: 3, rotation: 40 }));
    expect(s.min).toBeCloseTo(0.5, 9);
    expect(s.max).toBeCloseTo(3, 9);
    expect(stretch(IDENTITY)).toEqual({ min: 1, max: 1 });
  });
});

describe("linked masks with several layers and the clipboard", () => {
  /** Two masked photos, unrotated so the shared box's stretch is exact for both. */
  function two() {
    let doc = documentFromImage({ ...photo });
    const ids: string[] = [];
    for (const [x, y] of [[100, 80], [260, 200]]) {
      const l = { ...(doc.root.children[0] as ImageLayer), id: `p${x}`, transform: { x, y, scaleX: 0.3, scaleY: 0.3, rotation: 0 } };
      doc = addMask(addLayer(doc, l), l.id);
      doc = appendPaintOp(doc, { layerId: l.id, mask: true }, strokeOp({}, x + 10, y - 5));
      ids.push(l.id);
    }
    return { doc, ids };
  }
  const layerPoint = (d: Document, id: string, canvas: Point, from: Document) =>
    apply(layerFrame((findLayer(d.root, id) as ImageLayer).transform), apply(invert(layerFrame((findLayer(from.root, id) as ImageLayer).transform)), canvas));

  it("follow each layer through a shared-box scale and rotate", () => {
    const { doc, ids } = two();
    const layers = placedLayers(doc.root, ids);
    const from = { minX: 40, minY: 35, maxX: 320, maxY: 245 };
    const to = { minX: 40, minY: 35, maxX: 600, maxY: 350 };
    const noText = (d: Document) => d;
    for (const next of [scaleLayers(doc, layers, from, to, noText), rotateLayers(doc, layers, { x: 180, y: 140 }, 50)]) {
      for (const [i, id] of ids.entries()) {
        const op = maskOps(next, id)[0];
        const p = { x: [110, 270][i], y: [75, 195][i] };
        expect(maskOps(next, id)).toBe(maskOps(doc, id));
        close(onCanvas(next, id, op, p), layerPoint(next, id, p, doc));
      }
    }
  });

  it("are copied and pasted with their layer, still linked", () => {
    const { doc, ids } = two();
    const pasted = pasteLayers(doc, layersToCopy(doc, [ids[0]]), ids[1]);
    const copy = findLayer(pasted.doc.root, pasted.ids[0])!;
    expect(copy.mask).toEqual(findLayer(doc.root, ids[0])!.mask);
    const moved = translateLayers(pasted.doc, pasted.ids, 25, 0);
    close(onCanvas(moved, copy.id, maskOps(moved, copy.id)[0], { x: 110, y: 75 }), { x: 135, y: 75 });
  });
});

describe("text layer masks", () => {
  const style: TextStyle = {
    text: "Hi",
    fontFamily: "Helvetica",
    fontWeight: 400,
    italic: false,
    fontSize: 40,
    tracking: 0,
    lineHeight: 1.2,
    align: "left",
    fill: { kind: "solid", color: "#ffffff" },
  };
  function withText() {
    const text = textLayer(style, 100, 80);
    let d = addMask(addLayer(documentFromImage(photo), text), text.id);
    d = appendPaintOp(d, { layerId: text.id, mask: true }, strokeOp({}, 90, 70));
    return { doc: d, id: text.id };
  }

  it("keep the mask where it is when an edit only re-anchors the text", () => {
    const { doc, id } = withText();
    const t = (findLayer(doc.root, id) as TextLayer).transform;
    const next = setTextProps(doc, id, { text: "Hello" }, { ...t, x: 130 });
    const op = maskOps(next, id)[0];
    close(onCanvas(next, id, op, { x: 90, y: 70 }), { x: 90, y: 70 });
  });

  it("scale the mask with the text about the fixed point when the move tool scales it", () => {
    const { doc, id } = withText();
    const start = findLayer(doc.root, id)!;
    if (start.kind !== "text") throw new Error("expected text");
    const fixed = { x: 60, y: 50 };
    const k = 2;
    const map: Affine = [k, 0, 0, k, fixed.x * (1 - k), fixed.y * (1 - k)];
    const next = setTextProps(doc, id, { fontSize: 80 }, { ...start.transform, x: 140, y: 110 }, { from: start, map });
    const op = maskOps(next, id)[0];
    close(onCanvas(next, id, op, { x: 90, y: 70 }), { x: 120, y: 90 });
    // From the drag's start each time: a second step doesn't compound.
    const again = setTextProps(next, id, { fontSize: 80.5 }, { ...start.transform, x: 141, y: 110 }, { from: start, map });
    close(onCanvas(again, id, maskOps(again, id)[0], { x: 90, y: 70 }), { x: 120, y: 90 });
  });
});

describe("project migration to linked masks", () => {
  /** A format-1 document: canvas-space mask ops on a moved photo, a paint layer and a group. */
  function v1(): Document {
    const { doc, id } = placed();
    const paint = paintLayer();
    const ops: PaintOp[] = [
      strokeOp({ size: 12 }, 140, 110),
      fillOp({ kind: "ellipse", x: 120, y: 100, width: 40, height: 20 }, "#000000"),
      rasterOp(cutout, { x: 150, y: 120, scaleX: 1, scaleY: 0.8, rotation: 30 }),
    ];
    const set = (l: Layer): Layer => ({ ...l, mask: { enabled: true, base: "hide", ops } });
    const children = [set(findLayer(doc.root, id)!), set(paint)];
    return JSON.parse(JSON.stringify({ ...doc, root: { ...doc.root, children } }));
  }

  it("puts image and text masks into the layer's space, unchanged on the canvas", () => {
    const old = v1();
    const doc = migrate({ format: "imglab", version: 1, document: old });
    const [image, paint] = doc.root.children;
    const frame = maskFrame(image)!;
    for (const op of image.mask!.ops) {
      const m = compose(op.space!, frame);
      m.forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i], 9));
    }
    expect(paint.mask).toEqual(old.root.children[1].mask);
  });

  it("leaves current documents alone", () => {
    const now = v1();
    expect(migrate({ format: "imglab", version: PROJECT_VERSION, document: now })).toEqual(now);
    expect(linkCanvasMasks(documentFromImage(photo).root).children).toHaveLength(1);
  });
});
