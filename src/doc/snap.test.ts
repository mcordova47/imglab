import { describe, expect, it } from "vitest";
import { addLayer, blankDocument, groupLayers, imageLayer, setLayerProps, setTransform, type Document } from "./document";
import type { Transform } from "./layers";
import {
  draggedSides,
  guidesFor,
  layerBounds,
  scaleGuides,
  selectionBounds,
  snapCandidates,
  snapMove,
  snapRotation,
  snapScalePointer,
  type Bounds,
  type SnapCandidates,
} from "./snap";
import { corners, handlePoint, scaleTransform, type ScaleHandle } from "./transform";

const src = (name: string, width = 100, height = 50) => ({ id: name, name, width, height });
const frame: Bounds = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
const T = (x: number, y: number, scaleX = 1, scaleY = 1, rotation = 0): Transform => ({ x, y, scaleX, scaleY, rotation });

/** A 1000×1000 canvas with layer a (100×50 at 200,300) and b (100×50 at 700,600). */
function twoLayers(): { doc: Document; a: string; b: string } {
  let doc = blankDocument(1000, 1000);
  const a = imageLayer(src("a"), doc.canvas!);
  const b = imageLayer(src("b"), doc.canvas!);
  doc = addLayer(addLayer(doc, a), b);
  doc = setTransform(setTransform(doc, a.id, T(200, 300)), b.id, T(700, 600));
  return { doc, a: a.id, b: b.id };
}

const only = (frameOnly = frame): SnapCandidates => snapCandidates(blankDocument(1, 1).root, frameOnly, []);

describe("snapCandidates", () => {
  it("offers the frame's edges and centre lines, spanning the frame", () => {
    const c = only();
    expect(c.x.map((l) => l.value)).toEqual([0, 500, 1000]);
    expect(c.y.map((l) => l.value)).toEqual([0, 500, 1000]);
    expect(c.x[1]).toEqual({ value: 500, from: 0, to: 1000 });
  });

  it("adds other visible layers' lines, but not the moving ones or hidden ones", () => {
    const { doc, a, b } = twoLayers();
    const c = snapCandidates(doc.root, frame, [a]);
    expect(c.x.map((l) => l.value)).toEqual([0, 500, 1000, 650, 700, 750]);
    expect(c.y.map((l) => l.value)).toEqual([0, 500, 1000, 575, 600, 625]);
    const hidden = setLayerProps(doc, b, { visible: false });
    expect(snapCandidates(hidden.root, frame, [a]).x).toHaveLength(3);
  });

  it("excludes a moving group's children, and a hidden group hides its contents", () => {
    const { doc, a, b } = twoLayers();
    const { doc: grouped, groupId } = groupLayers(doc, [a, b]);
    expect(snapCandidates(grouped.root, frame, [groupId!]).x).toHaveLength(3);
    expect(snapCandidates(grouped.root, frame, []).x).toHaveLength(9);
    const hidden = setLayerProps(grouped, groupId!, { visible: false });
    expect(snapCandidates(hidden.root, frame, []).x).toHaveLength(3);
  });

  it("uses a rotated layer's axis-aligned bounds", () => {
    const { doc, a, b } = twoLayers();
    const turned = setTransform(doc, b, T(700, 600, 1, 1, 90));
    const c = snapCandidates(turned.root, frame, [a]);
    expect(c.x.slice(3).map((l) => l.value)).toEqual([675, 700, 725]);
    expect(c.y.slice(3).map((l) => l.value)).toEqual([550, 600, 650]);
  });
});

describe("selectionBounds", () => {
  it("is the union of the selected layers' bounds", () => {
    const { doc } = twoLayers();
    expect(selectionBounds(doc.root.children)).toEqual({ minX: 150, minY: 275, maxX: 750, maxY: 625 });
    expect(selectionBounds([doc.root])).toEqual({ minX: 150, minY: 275, maxX: 750, maxY: 625 });
  });
});

describe("snapMove", () => {
  const box: Bounds = { minX: 100, minY: 100, maxX: 200, maxY: 150 }; // centre (150, 125)

  it("puts the nearest line exactly on a candidate within the threshold, per axis", () => {
    // The centre would land at 497, 3 px from the canvas centre: it snaps to 500.
    const r = snapMove(box, 347, 40, only(), 6);
    expect(r.dx).toBe(350);
    expect(r.dy).toBe(40);
    expect(r.snappedX).toBe(true);
    expect(r.snappedY).toBe(false);
    expect(r.guides).toEqual([{ axis: "x", value: 500, from: 0, to: 1000 }]);
  });

  it("snaps edges as well as centres, and both axes independently", () => {
    // Left edge 100 + (-96) = 4 → 0; bottom 150 + 846 = 996 → 1000.
    const r = snapMove(box, -96, 846, only(), 6);
    expect([r.dx, r.dy]).toEqual([-100, 850]);
    expect(r.guides.map((g) => [g.axis, g.value])).toEqual([
      ["x", 0],
      ["y", 1000],
    ]);
  });

  it("leaves the offset alone outside the threshold", () => {
    const r = snapMove(box, 340, 40, only(), 6);
    expect([r.dx, r.dy, r.guides.length]).toEqual([340, 40, 0]);
  });

  it("stays exactly on the line while the pointer stays within the threshold (no drift)", () => {
    const results = [345, 346.5, 348, 350, 352.2, 355].map((dx) => snapMove(box, dx, 0, only(), 6).dx);
    expect(new Set(results)).toEqual(new Set([350]));
  });

  it("picks the closest of several candidates", () => {
    const c = only();
    c.x.push({ value: 502, from: 600, to: 700 });
    expect(snapMove(box, 351.5, 0, c, 6).dx).toBe(352); // centre 501.5: 502 is nearer than 500
  });

  it("spans a guide over both the moving box and the layer it matched", () => {
    const c: SnapCandidates = { x: [{ value: 300, from: 600, to: 700 }], y: [] };
    const r = snapMove(box, 98, 0, c, 6); // right edge 298 → 300
    expect(r.dx).toBe(100);
    expect(r.guides).toEqual([{ axis: "x", value: 300, from: 100, to: 700 }]);
  });
});

describe("snapScalePointer", () => {
  const w = 100;
  const h = 50;
  const start = T(500, 500, 2, 2); // box 400..600 × 450..550
  const cands: SnapCandidates = {
    x: [{ value: 700, from: 0, to: 100 }],
    y: [{ value: 620, from: 0, to: 100 }],
  };
  const box = (t: Transform) => {
    const ps = corners(t, w, h);
    return { minX: Math.min(...ps.map((p) => p.x)), maxX: Math.max(...ps.map((p) => p.x)), minY: Math.min(...ps.map((p) => p.y)), maxY: Math.max(...ps.map((p) => p.y)) };
  };

  it("snaps a dragged edge (no Shift) exactly", () => {
    const hd: ScaleHandle = { hx: 1, hy: 0 };
    const r = snapScalePointer(start, w, h, hd, { x: 696, y: 510 }, false, false, cands, 6);
    const t = scaleTransform(start, w, h, hd, r.p, false);
    expect(box(t).maxX).toBeCloseTo(700, 9);
    expect(box(t).minX).toBeCloseTo(400, 9);
    expect(r.sides).toEqual({ x: 1, y: 0 });
    expect(scaleGuides(box(t), r.sides, cands)).toEqual([{ axis: "x", value: 700, from: 0, to: 550 }]);
  });

  it("snaps a free corner (Shift) on each axis within the threshold", () => {
    const hd: ScaleHandle = { hx: 1, hy: 1 };
    const r = snapScalePointer(start, w, h, hd, { x: 703, y: 616 }, true, false, cands, 6);
    const t = scaleTransform(start, w, h, hd, r.p, true);
    expect(box(t).maxX).toBeCloseTo(700, 9);
    expect(box(t).maxY).toBeCloseTo(620, 9);
  });

  it("keeps a proportional corner proportional, snapping the closer side", () => {
    const hd: ScaleHandle = { hx: 1, hy: 1 };
    // Unsnapped this lands near (698, 599); x is 2 away from 700, y is 21 away from 620.
    const p = { x: 698, y: 599 };
    const r = snapScalePointer(start, w, h, hd, p, false, true, cands, 6);
    const t = scaleTransform(start, w, h, hd, r.p, false);
    expect(box(t).maxX).toBeCloseTo(700, 9);
    expect(t.scaleX).toBeCloseTo(t.scaleY, 12);
    expect(box(t).minX).toBeCloseTo(400, 9); // the opposite corner stays
    expect(box(t).minY).toBeCloseTo(450, 9);
    expect(r.sides).toEqual({ x: 1, y: 0 });
  });

  it("keeps an edge with Shift proportional, snapping the dragged edge", () => {
    const hd: ScaleHandle = { hx: 0, hy: 1 };
    const r = snapScalePointer(start, w, h, hd, { x: 500, y: 617 }, true, true, cands, 6);
    const t = scaleTransform(start, w, h, hd, r.p, true);
    expect(box(t).maxY).toBeCloseTo(620, 9);
    expect(t.scaleX).toBeCloseTo(t.scaleY, 12);
  });

  it("follows the layer's quarter turns and flips", () => {
    // Turned 90°: the layer's right edge (hx = 1) is the canvas's bottom.
    const turned = T(500, 500, -2, 2, 90);
    expect(draggedSides(turned, { hx: 1, hy: 0 })).toEqual({ x: 0, y: 1 });
    expect(draggedSides(turned, { hx: 1, hy: 1 })).toEqual({ x: -1, y: 1 });
    const hd: ScaleHandle = { hx: 1, hy: 0 };
    const grip = handlePoint(turned, w, h, hd); // (500, 600)
    const r = snapScalePointer(turned, w, h, hd, { x: grip.x, y: 616 }, false, false, cands, 6);
    const t = scaleTransform(turned, w, h, hd, r.p, false);
    expect(box(t).maxY).toBeCloseTo(620, 9);
  });

  it("doesn't snap layers at other angles", () => {
    const tilted = T(500, 500, 2, 2, 20);
    expect(draggedSides(tilted, { hx: 1, hy: 0 })).toBeNull();
    const p = { x: 696, y: 510 };
    expect(snapScalePointer(tilted, w, h, { hx: 1, hy: 0 }, p, false, false, cands, 6).p).toBe(p);
  });
});

describe("guidesFor", () => {
  it("merges candidates on the same line into one guide", () => {
    const c: SnapCandidates = {
      x: [
        { value: 10, from: 0, to: 5 },
        { value: 10, from: 50, to: 80 },
      ],
      y: [],
    };
    expect(guidesFor({ minX: 10, minY: 20, maxX: 30, maxY: 40 }, c)).toEqual([{ axis: "x", value: 10, from: 0, to: 80 }]);
  });
});

describe("snapRotation", () => {
  it("pulls to the nearest quarter turn within 2°", () => {
    expect(snapRotation(1.5)).toBe(0);
    expect(snapRotation(-1.9)).toBe(0);
    expect(snapRotation(88.5)).toBe(90);
    expect(snapRotation(181)).toBe(180);
    expect(snapRotation(-91)).toBe(-90);
    expect(snapRotation(2.5)).toBe(2.5);
    expect(snapRotation(45)).toBe(45);
  });
});

it("layerBounds is null for groups", () => {
  expect(layerBounds(blankDocument(10, 10).root)).toBeNull();
});
