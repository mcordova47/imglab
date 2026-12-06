import { describe, expect, it } from "vitest";
import {
  addLayer,
  allLayers,
  blankDocument,
  duplicateLayers,
  findLayer,
  groupLayers,
  imageLayer,
  ROOT_ID,
  setTransform,
  translateLayers,
  type Document,
  type GroupLayer,
  type ImageLayer,
} from "./document";
import { apply, cropOutput, rotateGeometry } from "./geometry";
import {
  corners,
  fitTransform,
  flipTransform,
  handlePoint,
  hitsBox,
  invert,
  layerAt,
  layerToCanvas,
  resizeCursor,
  rotateTransform,
  scaleTransform,
} from "./transform";
import type { Transform } from "./layers";

const src = (name: string, width = 10, height = 10) => ({ id: name, name, width, height });

function threeLayers(): Document {
  let doc = blankDocument(100, 100);
  for (const n of ["a", "b", "c"]) doc = addLayer(doc, imageLayer(src(n), doc.canvas!));
  return doc;
}

const names = (g: GroupLayer): string[] =>
  g.children.map((c) => (c.kind === "group" ? `[${names(c).join(" ")}]` : c.name));
const id = (doc: Document, name: string) => allLayers(doc.root).find((c) => c.name === name)!.id;
const image = (doc: Document, name: string) => findLayer(doc.root, id(doc, name)) as ImageLayer;

const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("placement edits", () => {
  it("sets a transform, and leaves the document alone when it's the same", () => {
    const doc = threeLayers();
    const t: Transform = { x: 10, y: 20, scaleX: 2, scaleY: 2, rotation: 30 };
    const next = setTransform(doc, id(doc, "b"), t);
    expect(image(next, "b").transform).toEqual(t);
    expect(next.root.children[0]).toBe(doc.root.children[0]); // untouched layers keep identity
    expect(setTransform(next, id(next, "b"), { ...t })).toBe(next);
    expect(setTransform(doc, ROOT_ID, t)).toBe(doc); // groups have no transform
  });

  it("translates layers, and every layer inside a selected group once", () => {
    const doc = threeLayers();
    const moved = translateLayers(doc, [id(doc, "a")], 5, -3);
    expect(image(moved, "a").transform).toMatchObject({ x: 55, y: 47 });
    expect(image(moved, "b")).toBe(image(doc, "b"));

    const { doc: grouped, groupId } = groupLayers(doc, [id(doc, "b"), id(doc, "c")]);
    // The group and a layer inside it both selected: still moved once.
    const g = translateLayers(grouped, [groupId!, id(grouped, "c")], 1, 2);
    expect(image(g, "b").transform).toMatchObject({ x: 51, y: 52 });
    expect(image(g, "c").transform).toMatchObject({ x: 51, y: 52 });
    expect(image(g, "a")).toBe(image(grouped, "a"));
    expect(translateLayers(doc, [id(doc, "a")], 0, 0)).toBe(doc);
  });

  it("duplicates directly above each original, with new ids and op uids", () => {
    const doc = threeLayers();
    const { doc: dup, ids } = duplicateLayers(doc, [id(doc, "a"), id(doc, "c")]);
    expect(names(dup.root)).toEqual(["a", "a copy", "b", "c", "c copy"]);
    expect(ids).toEqual([id(dup, "a copy"), id(dup, "c copy")]);
    const a = image(dup, "a");
    const copy = image(dup, "a copy");
    expect(copy.id).not.toBe(a.id);
    expect(copy.source).toEqual(a.source);
    expect(copy.transform).toEqual(a.transform);
    expect(copy.ops.map((o) => o.opId)).toEqual(a.ops.map((o) => o.opId));
    const uids = new Set(allLayers(dup.root).flatMap((l) => l.ops.map((o) => o.uid)));
    expect(uids.size).toBe(allLayers(dup.root).reduce((n, l) => n + l.ops.length, 0));
  });

  it("duplicates groups deeply, and the whole image not at all", () => {
    const doc = threeLayers();
    const { doc: grouped, groupId } = groupLayers(doc, [id(doc, "b"), id(doc, "c")]);
    // A child selected along with its group isn't copied separately.
    const { doc: dup, ids } = duplicateLayers(grouped, [groupId!, id(grouped, "b"), ROOT_ID]);
    expect(names(dup.root)).toEqual(["a", "[b c]", "[b c]"]);
    expect(ids).toHaveLength(1);
    const copy = findLayer(dup.root, ids[0]) as GroupLayer;
    expect(copy.name).toBe("Group copy");
    const original = findLayer(dup.root, groupId!) as GroupLayer;
    copy.children.forEach((c, i) => expect(c.id).not.toBe(original.children[i].id));
    expect(new Set(allLayers(dup.root).map((l) => l.id)).size).toBe(allLayers(dup.root).length);
    expect(duplicateLayers(doc, [ROOT_ID]).doc).toBe(doc);
  });
});

describe("hit-testing", () => {
  it("finds the topmost visible layer under a point, inside groups", () => {
    let doc = threeLayers();
    doc = setTransform(doc, id(doc, "a"), { x: 20, y: 20, scaleX: 2, scaleY: 2, rotation: 0 }); // 10..30
    const { doc: grouped, groupId } = groupLayers(doc, [id(doc, "b")]);
    // b (in a group) and c both at the centre; c is on top.
    expect(layerAt(grouped.root, { x: 50, y: 50 })?.layer.name).toBe("c");
    const hiddenC = { ...grouped, root: { ...grouped.root, children: grouped.root.children.map((l) => (l.name === "c" ? { ...l, visible: false } : l)) } };
    const hit = layerAt(hiddenC.root, { x: 50, y: 50 });
    expect(hit?.layer.name).toBe("b");
    expect(hit?.ancestors.map((g) => g.id)).toEqual([groupId]);
    expect(layerAt(grouped.root, { x: 12, y: 28 })?.layer.name).toBe("a");
    expect(layerAt(grouped.root, { x: 90, y: 90 })).toBeNull();
  });
});

describe("transform math", () => {
  const t: Transform = { x: 50, y: 40, scaleX: 2, scaleY: 1, rotation: 90 };

  it("maps layer pixels to the canvas and back", () => {
    const m = layerToCanvas(t, 10, 20);
    close(apply(m, { x: 5, y: 10 }), { x: 50, y: 40 }); // centre
    // Turned 90° clockwise: the layer's +x (scaled ×2) points down the canvas.
    close(apply(m, { x: 10, y: 10 }), { x: 50, y: 50 });
    close(apply(invert(m), apply(m, { x: 3, y: 7 })), { x: 3, y: 7 });
    expect(hitsBox(t, 10, 20, { x: 41, y: 49 })).toBe(true); // box spans x 40..60, y 30..50
    expect(hitsBox(t, 10, 20, { x: 50, y: 52 })).toBe(false);
    expect(corners(t, 10, 20)).toHaveLength(4);
  });

  it("scales from the opposite corner, proportionally unless free", () => {
    const s: Transform = { x: 50, y: 50, scaleX: 1, scaleY: 1, rotation: 0 };
    // 10×10 at (45..55). Drag the bottom-right corner to (65, 60).
    const prop = scaleTransform(s, 10, 10, { hx: 1, hy: 1 }, { x: 65, y: 60 }, false);
    expect(prop.scaleX).toBeCloseTo(prop.scaleY, 9);
    close(handlePoint(prop, 10, 10, { hx: -1, hy: -1 }), { x: 45, y: 45 }); // anchor fixed
    const free = scaleTransform(s, 10, 10, { hx: 1, hy: 1 }, { x: 65, y: 60 }, true);
    expect(free).toMatchObject({ scaleX: 2, scaleY: 1.5, x: 55, y: 52.5 });
    // An edge scales one axis.
    const edge = scaleTransform(s, 10, 10, { hx: 0, hy: -1 }, { x: 99, y: 35 }, false);
    expect(edge).toMatchObject({ scaleX: 1, scaleY: 2, x: 50, y: 45 });
    // With Shift, an edge keeps the aspect: the other axis grows too, centred.
    const locked = scaleTransform(s, 10, 10, { hx: 0, hy: -1 }, { x: 99, y: 35 }, true);
    expect(locked).toMatchObject({ scaleX: 2, scaleY: 2, x: 50, y: 45 });
    const wide = scaleTransform({ ...s, scaleX: 2 }, 10, 10, { hx: 1, hy: 0 }, { x: 80, y: 0 }, true);
    // 20×10 from x 40..60 → right edge to 80: 40 wide, so 20 tall, left edge fixed, y centred.
    expect(wide).toMatchObject({ scaleX: 4, scaleY: 2, x: 60, y: 50 });
  });

  it("picks resize cursors by the handle's nominal direction", () => {
    const corners = [
      { hx: -1, hy: -1 },
      { hx: 1, hy: -1 },
      { hx: 1, hy: 1 },
      { hx: -1, hy: 1 },
    ] as const;
    const upright = ["nwse-resize", "nesw-resize", "nwse-resize", "nesw-resize"];
    // Upright corners are diagonal whatever the layer's shape (the cursor doesn't depend on size at all).
    expect(corners.map((c) => resizeCursor(c, 0))).toEqual(upright);
    expect(resizeCursor({ hx: 1, hy: 0 }, 0)).toBe("ew-resize");
    expect(resizeCursor({ hx: 0, hy: -1 }, 0)).toBe("ns-resize");
    // Wide and tall layers: the corner's position is nearly horizontal or vertical from the centre, yet the cursor is diagonal.
    for (const [w, h] of [[400, 20], [20, 400]]) {
      const t: Transform = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 };
      const tr = handlePoint(t, w, h, { hx: 1, hy: -1 });
      expect(Math.abs(tr.x) / Math.abs(tr.y)).not.toBeCloseTo(1); // far from 45°…
      expect(resizeCursor({ hx: 1, hy: -1 }, t.rotation)).toBe("nesw-resize"); // …but still diagonal
    }
    // Rotated 45°: the right edge points down-right, the top-right corner straight right.
    expect(resizeCursor({ hx: 1, hy: 0 }, 45)).toBe("nwse-resize");
    expect(resizeCursor({ hx: 1, hy: -1 }, 45)).toBe("ew-resize");
    expect(resizeCursor({ hx: 1, hy: 0 }, 90)).toBe("ns-resize");
    // A document turned 90°: an upright layer's right edge shows as vertical.
    const g = rotateGeometry({ quarterTurns: 0, straighten: 0, crop: null }, 1, 100, 50);
    const canvasToScreen = invert(cropOutput(g, 100, 50).toSource);
    expect(resizeCursor({ hx: 1, hy: 0 }, 0, canvasToScreen)).toBe("ns-resize");
    expect(resizeCursor({ hx: 1, hy: -1 }, 0, canvasToScreen)).toBe("nwse-resize");
  });

  it("scales a rotated, flipped layer along its own axes and keeps the flip", () => {
    const s: Transform = { x: 50, y: 50, scaleX: -1, scaleY: 1, rotation: 90 };
    // Its "right" (+x of the rotated box) points down the canvas.
    const right = handlePoint(s, 10, 10, { hx: 1, hy: 0 });
    close(right, { x: 50, y: 55 });
    const next = scaleTransform(s, 10, 10, { hx: 1, hy: 0 }, { x: 50, y: 65 }, false);
    expect(next.scaleX).toBeCloseTo(-2, 9);
    close(handlePoint(next, 10, 10, { hx: -1, hy: 0 }), { x: 50, y: 45 });
  });

  it("rotates by the swept angle and snaps", () => {
    const s: Transform = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 10 };
    expect(rotateTransform(s, { x: 10, y: 0 }, { x: 0, y: 10 }).rotation).toBeCloseTo(100, 9);
    expect(rotateTransform(s, { x: 10, y: 0 }, { x: 10, y: 1 }, 15).rotation).toBe(15);
    expect(rotateTransform({ ...s, rotation: 170 }, { x: 10, y: 0 }, { x: 0, y: 10 }).rotation).toBeCloseTo(-100, 9);
  });

  it("flips in canvas space and fits the canvas on reset", () => {
    const r: Transform = { x: 50, y: 50, scaleX: 1, scaleY: 1, rotation: 30 };
    const flipped = flipTransform(r, "horizontal");
    // Mirror image about the vertical through the centre: corners swap x around 50.
    const a = corners(r, 10, 10).map((p) => ({ x: 100 - p.x, y: p.y }));
    const b = corners(flipped, 10, 10);
    for (const p of a) expect(b.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-9)).toBe(true);
    expect(fitTransform(200, 100, { width: 100, height: 100 })).toEqual({
      x: 50,
      y: 50,
      scaleX: 0.5,
      scaleY: 0.5,
      rotation: 0,
    });
  });

  it("goes from output to canvas pixels through a turned crop", () => {
    // 100×50 canvas turned 90° clockwise: output (0, 0) is the canvas's bottom-left.
    const g = rotateGeometry({ quarterTurns: 0, straighten: 0, crop: null }, 1, 100, 50);
    const out = cropOutput(g, 100, 50);
    close(apply(out.toSource, { x: 0, y: 0 }), { x: 0, y: 50 });
    close(apply(invert(out.toSource), { x: 0, y: 50 }), { x: 0, y: 0 });
  });
});
