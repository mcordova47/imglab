import { describe, expect, it } from "vitest";
import { anchoredTransform, layerToCanvas } from "../app/textRaster";
import { apply } from "./geometry";
import { layerBox, provideTextSize } from "./transform";
import { canvasToLayer } from "../render/Renderer";
import {
  addLayer,
  blankDocument,
  duplicateLayers,
  translateLayers,
  findLayer,
  groupLayers,
  layerLabel,
  pixelSourceId,
  setTextProps,
  textLayer,
  type TextLayer,
  type TextStyle,
} from "./document";

const style: TextStyle = {
  text: "dova",
  fontFamily: "Times New Roman",
  fontWeight: 400,
  italic: false,
  fontSize: 100,
  tracking: 500,
  lineHeight: 1.2,
  align: "center",
  fill: { kind: "solid", color: "#ffffff" },
};

function withText() {
  const t = textLayer(style, 50, 60);
  return { doc: addLayer(blankDocument(200, 200), t), id: t.id };
}

const text = (doc: ReturnType<typeof withText>["doc"], id: string) => findLayer(doc.root, id) as TextLayer;

describe("text layers", () => {
  it("are plain JSON data", () => {
    const { doc } = withText();
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });

  it("have a transform like image layers, centred where given", () => {
    const { doc, id } = withText();
    expect(text(doc, id).transform).toEqual({ x: 50, y: 60, scaleX: 1, scaleY: 1, rotation: 0 });
  });

  it("setTextProps changes style and copies only the path", () => {
    const { doc: d0, id } = withText();
    const other = textLayer({ ...style, text: "other" }, 0, 0);
    const doc = addLayer(d0, other);
    const next = setTextProps(doc, id, { tracking: 800, fill: { kind: "gradient", from: "#000000", to: "#ff0000", angle: 90 } });
    expect(text(next, id).tracking).toBe(800);
    expect(text(next, id).fill).toEqual({ kind: "gradient", from: "#000000", to: "#ff0000", angle: 90 });
    expect(text(next, id).text).toBe("dova");
    expect(findLayer(next.root, other.id)).toBe(findLayer(doc.root, other.id));
  });

  it("setTextProps with no real change returns the same document (no undo step)", () => {
    const { doc, id } = withText();
    expect(setTextProps(doc, id, { tracking: 500, fill: { kind: "solid", color: "#ffffff" } })).toBe(doc);
    expect(setTextProps(doc, "missing", { text: "x" })).toBe(doc);
  });

  it("setTextProps can move the layer in the same edit", () => {
    const { doc, id } = withText();
    const t = { x: 10, y: 20, scaleX: 1, scaleY: 1, rotation: 0 };
    const next = setTextProps(doc, id, { text: "dovas" }, t);
    expect(text(next, id).transform).toEqual(t);
  });

  it("setTextProps finds text inside groups", () => {
    const { doc: d0, id } = withText();
    const { doc } = groupLayers(d0, [id]);
    expect(text(setTextProps(doc, id, { text: "x" }), id).text).toBe("x");
  });

  it("derives the raster id from the style only", () => {
    const { doc, id } = withText();
    const layer = text(doc, id);
    const moved = { ...layer, transform: { ...layer.transform, x: 99 }, opacity: 0.3, name: "n" };
    expect(pixelSourceId(moved)).toBe(pixelSourceId(layer));
    for (const change of [
      { text: "dovA" },
      { tracking: 501 },
      { fontWeight: 700 },
      { italic: true },
      { fill: { kind: "solid" as const, color: "#fffffe" } },
      { align: "left" as const },
    ]) {
      expect(pixelSourceId({ ...layer, ...change })).not.toBe(pixelSourceId(layer));
    }
  });

  it("is labelled by its text until renamed", () => {
    const layer = textLayer({ ...style, text: "red\ncedar and a very long title indeed" }, 0, 0);
    expect(layerLabel(layer)).toBe("red cedar and a very lo…");
    expect(layerLabel({ ...layer, text: "  " })).toBe("Text");
    expect(layerLabel({ ...layer, name: "Title" })).toBe("Title");
  });
});

describe("anchoring text while it changes size", () => {
  it("keeps the anchor point on the same canvas point, through rotation and scale", () => {
    const t = { x: 120.5, y: 80, scaleX: 1.5, scaleY: 1.5, rotation: 30 };
    const s1 = { width: 101, height: 40 };
    const s2 = { width: 180, height: 52 };
    const from = { x: 10, y: 6 };
    const to = { x: 14, y: 9 };
    const t2 = anchoredTransform(t, from, s1, to, s2);
    const p1 = apply(layerToCanvas(t, s1.width, s1.height), from);
    const p2 = apply(layerToCanvas(t2, s2.width, s2.height), to);
    expect(p2.x).toBeCloseTo(p1.x, 9);
    expect(p2.y).toBeCloseTo(p1.y, 9);
    expect(t2.rotation).toBe(30);
    expect(t2.scaleX).toBe(1.5);
  });

  it("layerToCanvas maps the raster centre to the transform's centre", () => {
    const t = { x: 7, y: 9, scaleX: -2, scaleY: 0.5, rotation: 77 };
    const p = apply(layerToCanvas(t, 40, 20), { x: 20, y: 10 });
    expect(p.x).toBeCloseTo(7, 9);
    expect(p.y).toBeCloseTo(9, 9);
  });

  it("layerToCanvas is the inverse of the renderer's canvasToLayer", () => {
    const t = { x: 300, y: 120, scaleX: 0.8, scaleY: 1.3, rotation: -40 };
    const q = { x: 33, y: 4 };
    const p = apply(layerToCanvas(t, 90, 30), q);
    const back = apply(canvasToLayer(t, 90, 30), p);
    expect(back.x).toBeCloseTo(q.x, 9);
    expect(back.y).toBeCloseTo(q.y, 9);
  });
});

describe("text layers and the move tool", () => {
  it("are boxed by their raster size", () => {
    provideTextSize(() => ({ width: 321, height: 87 }));
    const { doc, id } = withText();
    expect(layerBox(text(doc, id))).toEqual({ transform: text(doc, id).transform, width: 321, height: 87 });
  });

  it("duplicate with new ids, the same raster, and no name (so they're labelled by their text)", () => {
    const { doc, id } = withText();
    const { doc: next, ids } = duplicateLayers(doc, [id]);
    const copy = text(next, ids[0]);
    expect(copy.id).not.toBe(id);
    expect(copy.ops.map((o) => o.uid)).not.toEqual(text(doc, id).ops.map((o) => o.uid));
    expect(pixelSourceId(copy)).toBe(pixelSourceId(text(doc, id)));
    expect(copy.name).toBe("");
    expect(layerLabel(copy)).toBe("dova");
  });

  it("move with translateLayers", () => {
    const { doc, id } = withText();
    expect(text(translateLayers(doc, [id], 7, -3), id).transform).toMatchObject({ x: 57, y: 57 });
  });
});
