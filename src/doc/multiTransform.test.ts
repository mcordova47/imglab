import { describe, expect, it } from "vitest";
import {
  addLayer,
  allLayers,
  blankDocument,
  findLayer,
  groupLayers,
  imageLayer,
  ROOT_ID,
  setLayerProps,
  setTextProps,
  setTransform,
  textLayer,
  type Document,
  type ImageLayer,
  type TextLayer,
  type TextStyle,
  type Transform,
} from "./document";
import {
  alignLayers,
  boundsBox,
  distributeLayers,
  layersInRect,
  placedLayers,
  rotateLayers,
  scaleBounds,
  scaledTransform,
  scaleLayers,
  selectionUnits,
  type ScaleText,
} from "./multiTransform";
import { layerBounds, selectionBounds, type Bounds } from "./snap";
import { handlePoint, provideTextSize } from "./transform";

// Text is 10 px wide per 1 px of font size / 10 and a fifth as tall, without the DOM.
provideTextSize((l) => ({ width: l.fontSize, height: l.fontSize / 5 }));
const scaleText: ScaleText = (doc, start, k, centre) =>
  setTextProps(doc, start.id, { fontSize: start.fontSize * k }, { ...start.transform, x: centre.x, y: centre.y });

const style: TextStyle = {
  text: "dova",
  fontFamily: "Times New Roman",
  fontWeight: 400,
  italic: false,
  fontSize: 100,
  tracking: 0,
  lineHeight: 1.2,
  align: "center",
  fill: { kind: "solid", color: "#ffffff" },
};

const at = (x: number, y: number, s = 1, rotation = 0): Transform => ({ x, y, scaleX: s, scaleY: s, rotation });

/** A 1000×1000 canvas with three 100×100 images a, b, c, placed by `places`. */
function doc3(places: Transform[]): Document {
  let doc = blankDocument(1000, 1000);
  ["a", "b", "c"].forEach((n, i) => {
    doc = addLayer(doc, imageLayer({ id: n, name: n, width: 100, height: 100 }, doc.canvas!));
    doc = setTransform(doc, doc.root.children[i].id, places[i]);
  });
  return doc;
}
const id = (doc: Document, name: string) => allLayers(doc.root).find((l) => l.name === name)!.id;
const bounds = (doc: Document, name: string) => layerBounds(findLayer(doc.root, id(doc, name))!)!;
const ids = (doc: Document, ...names: string[]) => names.map((n) => id(doc, n));
const closeBounds = (a: Bounds, b: Bounds) => {
  for (const k of ["minX", "minY", "maxX", "maxY"] as const) expect(a[k]).toBeCloseTo(b[k], 6);
};

describe("the shared box", () => {
  it("acts on selected layers once: not the whole image, not layers inside a selected group", () => {
    const doc = doc3([at(100, 100), at(300, 100), at(500, 100)]);
    const { doc: g, groupId } = groupLayers(doc, ids(doc, "b", "c"));
    const units = selectionUnits(g.root, [ROOT_ID, groupId!, id(g, "c"), id(g, "a")]);
    expect(units.map((l) => l.id)).toEqual([groupId, id(g, "a")]);
    expect(placedLayers(g.root, [groupId!, id(g, "c"), id(g, "a")]).map((l) => l.name)).toEqual(["b", "c", "a"]);
    closeBounds(selectionBounds(units)!, { minX: 50, minY: 50, maxX: 550, maxY: 150 });
  });

  it("scales from a corner proportionally, the opposite corner fixed", () => {
    const from = { minX: 0, minY: 0, maxX: 200, maxY: 100 };
    const to = scaleBounds(from, { hx: 1, hy: 1 }, { x: 400, y: 150 }, false);
    expect(to.minX).toBeCloseTo(0);
    expect(to.minY).toBeCloseTo(0);
    expect((to.maxX - to.minX) / (to.maxY - to.minY)).toBeCloseTo(2);
    // An edge scales one axis; with text (proportional) it keeps the aspect, about the centre line.
    const edge = scaleBounds(from, { hx: 1, hy: 0 }, { x: 300, y: 999 }, false);
    closeBounds(edge, { minX: 0, minY: 0, maxX: 300, maxY: 100 });
    const kept = scaleBounds(from, { hx: 1, hy: 0 }, { x: 300, y: 999 }, false, true);
    closeBounds(kept, { minX: 0, minY: -25, maxX: 300, maxY: 125 });
  });

  it("scales several layers' positions and sizes with the box, in one edit", () => {
    const doc = doc3([at(100, 100), at(300, 200, 0.5), at(500, 400, 1, 90)]);
    const layers = placedLayers(doc.root, ids(doc, "a", "b", "c"));
    const from = selectionBounds(layers)!;
    const box = boundsBox(from);
    const grip = handlePoint(box.transform, box.width, box.height, { hx: 1, hy: 1 });
    // Free scaling (Shift on a corner): 2× wide, 1.5× tall about the top-left.
    const k = { x: 2, y: 1.5 };
    const p = { x: from.minX + (grip.x - from.minX) * k.x, y: from.minY + (grip.y - from.minY) * k.y };
    const to = scaleBounds(from, { hx: 1, hy: 1 }, p, true);
    const next = scaleLayers(doc, layers, from, to, scaleText);
    // Upright and quarter-turned layers fill the scaled box exactly.
    closeBounds(selectionBounds(placedLayers(next.root, ids(next, "a", "b", "c")))!, to);
    const a = findLayer(next.root, id(next, "a")) as ImageLayer;
    expect(a.transform.scaleX).toBeCloseTo(2);
    expect(a.transform.scaleY).toBeCloseTo(1.5);
    // The 90° layer's own x axis lies along the canvas's y: it takes the y factor.
    const c = findLayer(next.root, id(next, "c")) as ImageLayer;
    expect(c.transform.scaleX).toBeCloseTo(1.5);
    expect(c.transform.scaleY).toBeCloseTo(2);
    expect(c.transform.rotation).toBe(90);
    // Undoing in one step: the layers came from the start document, so nothing accumulates.
    expect(scaleLayers(next, layers, from, from, scaleText).root).toEqual(doc.root);
  });

  it("keeps rotation and flips when stretching a turned layer", () => {
    const t = { x: 50, y: 50, scaleX: -1, scaleY: 1, rotation: 30 };
    const from = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const same = scaledTransform(t, from, { minX: 0, minY: 0, maxX: 200, maxY: 200 });
    expect(same).toMatchObject({ x: 100, y: 100, rotation: 30 });
    expect(same.scaleX).toBeCloseTo(-2);
    expect(same.scaleY).toBeCloseTo(2);
  });

  it("scales text by its font size, about the mapped centre", () => {
    let doc = doc3([at(100, 100), at(300, 100), at(500, 100)]);
    const text = textLayer(style, 0, 0);
    text.transform = at(300, 300);
    doc = addLayer(doc, text);
    const layers = placedLayers(doc.root, [id(doc, "a"), text.id]);
    const from = selectionBounds(layers)!;
    const to = scaleBounds(from, { hx: 1, hy: 1 }, { x: from.maxX * 2 - from.minX, y: from.maxY * 2 - from.minY }, false, true);
    const next = scaleLayers(doc, layers, from, to, scaleText);
    const t = findLayer(next.root, text.id) as TextLayer;
    expect(t.fontSize).toBeCloseTo(200);
    expect(t.transform.scaleX).toBe(1);
    expect(t.transform.x).toBeCloseTo(from.minX + (300 - from.minX) * 2);
  });

  it("rotates several layers about a centre", () => {
    const doc = doc3([at(100, 100), at(300, 100, 1, 10), at(500, 100)]);
    const layers = placedLayers(doc.root, ids(doc, "a", "b"));
    const next = rotateLayers(doc, layers, { x: 200, y: 100 }, 90);
    const a = (findLayer(next.root, id(next, "a")) as ImageLayer).transform;
    const b = (findLayer(next.root, id(next, "b")) as ImageLayer).transform;
    expect(a.x).toBeCloseTo(200);
    expect(a.y).toBeCloseTo(0);
    expect(a.rotation).toBe(90);
    expect(b.x).toBeCloseTo(200);
    expect(b.y).toBeCloseTo(200);
    expect(b.rotation).toBe(100);
    expect(findLayer(next.root, id(next, "c"))).toBe(findLayer(doc.root, id(doc, "c")));
    expect(rotateLayers(doc, layers, { x: 0, y: 0 }, 180 + 180).root).toEqual(doc.root);
  });
});

describe("align and distribute", () => {
  const frame = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };

  it("aligns two or more to the selection's bounds", () => {
    const doc = doc3([at(100, 100), at(300.5, 400, 2), at(700, 250, 0.5)]);
    const all = ids(doc, "a", "b", "c");
    const left = alignLayers(doc, all, "left", frame);
    for (const n of ["a", "b", "c"]) expect(bounds(left, n).minX).toBe(50);
    const right = alignLayers(doc, all, "right", frame);
    for (const n of ["a", "b", "c"]) expect(bounds(right, n).maxX).toBeCloseTo(725);
    const centre = alignLayers(doc, all, "centre", frame);
    for (const n of ["a", "b", "c"]) expect((bounds(centre, n).minX + bounds(centre, n).maxX) / 2).toBeCloseTo(387.5);
    const bottom = alignLayers(doc, all, "bottom", frame);
    for (const n of ["a", "b", "c"]) expect(bounds(bottom, n).maxY).toBeCloseTo(500);
    // Only the moved axis changes; the others' y stays.
    expect(bounds(left, "b").minY).toBe(bounds(doc, "b").minY);
  });

  it("aligns a single layer to the frame, and rotated layers by their bounding boxes", () => {
    const doc = doc3([at(400, 400, 1, 45), at(300, 100), at(500, 100)]);
    const one = [id(doc, "a")];
    const top = alignLayers(doc, one, "top", frame);
    expect(bounds(top, "a").minY).toBeCloseTo(0);
    const middle = alignLayers(doc, one, "middle", { minX: 0, minY: 200, maxX: 1000, maxY: 600 });
    expect((findLayer(middle.root, id(middle, "a")) as ImageLayer).transform.y).toBeCloseTo(400);
    expect(alignLayers(doc, one, "top", null)).toBe(doc);
    expect(alignLayers(doc, [ROOT_ID], "top", frame)).toBe(doc);
  });

  it("moves a selected group as one", () => {
    const doc = doc3([at(100, 100), at(300, 300), at(600, 500)]);
    const { doc: g, groupId } = groupLayers(doc, ids(doc, "a", "b"));
    const next = alignLayers(g, [groupId!, id(g, "c")], "right", frame);
    // The group's right edge (b's) meets c's; a keeps its place relative to b.
    expect(bounds(next, "b").maxX).toBe(650);
    expect(bounds(next, "a").maxX).toBe(450);
    expect(bounds(next, "c").maxX).toBe(650);
  });

  it("distributes with equal gaps, the outermost staying put", () => {
    const doc = doc3([at(100, 100), at(260, 300, 0.5), at(900, 500, 2)]);
    const next = distributeLayers(doc, ids(doc, "c", "a", "b"), "x");
    const [a, b, c] = ["a", "b", "c"].map((n) => bounds(next, n));
    expect(a).toEqual(bounds(doc, "a"));
    expect(c).toEqual(bounds(doc, "c"));
    expect(b.minX - a.maxX).toBeCloseTo(c.minX - b.maxX);
    expect(b.minY).toBe(bounds(doc, "b").minY);
    // Vertically: by their centres' order.
    const v = distributeLayers(doc, ids(doc, "a", "b", "c"), "y");
    const [va, vb, vc] = ["a", "b", "c"].map((n) => bounds(v, n));
    expect(vb.minY - va.maxY).toBeCloseTo(vc.minY - vb.maxY);
    expect(distributeLayers(doc, ids(doc, "a", "b"), "x")).toBe(doc);
  });
});

describe("selection rectangle", () => {
  const identity = (p: { x: number; y: number }) => p;

  it("picks layers wholly inside, or any it touches", () => {
    let doc = doc3([at(100, 100), at(300, 100, 1, 45), at(500, 100)]);
    const rect = { minX: 40, minY: 40, maxX: 340, maxY: 160 };
    // a is inside; b's turned corners poke out; c is outside.
    expect(layersInRect(doc.root, rect, identity, "contain")).toEqual([id(doc, "a")]);
    expect(layersInRect(doc.root, rect, identity, "intersect")).toEqual(ids(doc, "a", "b"));
    // A rectangle in b's bounding box corner but off its turned shape doesn't touch it.
    expect(layersInRect(doc.root, { minX: 232, minY: 32, maxX: 245, maxY: 45 }, identity, "intersect")).toEqual([]);
    doc = setLayerProps(doc, id(doc, "a"), { visible: false });
    expect(layersInRect(doc.root, rect, identity, "contain")).toEqual([]);
  });

  it("goes through the view mapping, and picks layers inside groups, not hidden groups", () => {
    const doc = doc3([at(100, 100), at(300, 100), at(500, 100)]);
    const { doc: g, groupId } = groupLayers(doc, ids(doc, "b", "c"));
    // A view turned a quarter: canvas (x, y) shows at (−y, x).
    const turned = (p: { x: number; y: number }) => ({ x: -p.y, y: p.x });
    expect(layersInRect(g.root, { minX: -160, minY: 240, maxX: -40, maxY: 560 }, turned, "contain")).toEqual(ids(g, "b", "c"));
    const hidden = setLayerProps(g, groupId!, { visible: false });
    expect(layersInRect(hidden.root, { minX: -160, minY: 0, maxX: -40, maxY: 600 }, turned, "contain")).toEqual([id(g, "a")]);
  });
});
