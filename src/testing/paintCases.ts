import { transformAt } from "../app/textRaster";
import {
  addLayer,
  documentFromImage,
  groupLayers,
  imageLayer,
  paintLayer,
  setParam,
  textLayer,
  type Document,
  type ImageRef,
  type Layer,
} from "../doc/document";
import { addEffect, updateEffect } from "../doc/effects";
import {
  addMask,
  appendPaintOp,
  extendStroke,
  fillOp,
  rasterOp,
  setMaskInverted,
  strokeOp,
  type MaskBase,
  type PaintOp,
  type PaintTarget,
  type StrokeStyle,
} from "../doc/paint";
import type { Renderer } from "../render/Renderer";
import { STRIPES, stripes } from "./compositeCases";

/** A stroke through `points` ([x, y] pairs), with `style`. */
export function stroke(style: Partial<StrokeStyle>, points: [number, number][]): PaintOp {
  let op = strokeOp(style, points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) op = extendStroke(op, x, y);
  return op;
}

/** `n` points along a sine wave from (x0, y) to (x1, y). */
export function wave(x0: number, x1: number, y: number, amplitude: number, n = 24): [number, number][] {
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [x0 + (x1 - x0) * t, y + Math.sin(t * Math.PI * 2) * amplitude];
  });
}

/** The pixel the overlap case checks, and the band it checks along (the fixture's 50% grey). */
export const OVERLAP_ROW = 144;

/** A soft round grey dab on black, opaque: what a subject cutout's mask looks like. */
export function softDisc(size: number): ImageData {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const v = Math.round(255 * Math.min(1, Math.max(0, (1 - d) * 3)));
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, size, size);
}

export const DISC: ImageRef = { id: "soft-disc", name: "soft-disc", width: 64, height: 64 };

/**
 * Paint layers and masks over the fixture: strokes at several hardnesses and
 * opacities, fills, an eraser, a self-overlapping stroke at 50% (which must not
 * build up), masks hiding part of an image layer (plain and inverted), a masked
 * group, a mask drawn from a raster (as a subject cutout will be), a masked text
 * layer with a drop shadow (the shadow follows the masked shape), and a paint
 * layer with an adjustment and with a shadow.
 */
export function paintCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  renderer.addSource(DISC.id, softDisc(DISC.width));
  const base = () => documentFromImage(fixture);
  const paintDoc = (ops: PaintOp[], props: Partial<Layer> = {}) => {
    const layer = { ...paintLayer(), ...props } as Layer;
    let doc = addLayer(base(), layer);
    for (const op of ops) doc = appendPaintOp(doc, { layerId: layer.id, mask: false }, op);
    return { doc, id: layer.id };
  };
  const masked = (doc: Document, layerId: string, maskBase: MaskBase, ops: PaintOp[]) => {
    let next = addMask(doc, layerId, maskBase);
    const target: PaintTarget = { layerId, mask: true };
    for (const op of ops) next = appendPaintOp(next, target, op);
    return next;
  };
  const stripesOver = (doc: Document, place = { x: 128, y: 96, scaleX: 2, scaleY: 2, rotation: 0 }) => {
    const layer = { ...imageLayer(STRIPES, doc.canvas!), transform: place };
    return { doc: addLayer(doc, layer), id: layer.id };
  };

  const strokes: PaintOp[] = [
    stroke({ color: "#101010", size: 14, hardness: 1, opacity: 1 }, wave(20, 236, 30, 12)),
    stroke({ color: "#ffffff", size: 36, hardness: 0, opacity: 0.8 }, [[30, 170], [128, 80], [230, 160]]),
    stroke({ color: "#e02040", size: 22, hardness: 0.5, opacity: 0.6 }, wave(30, 226, 110, 30)),
    // A single dab.
    stroke({ color: "#20c0ff", size: 40, hardness: 0.8, opacity: 1 }, [[200, 60]]),
  ];

  const cases: { name: string; doc: Document }[] = [];

  cases.push({ name: "paint-strokes", doc: paintDoc(strokes).doc });

  // Fills: a rectangle, an ellipse at half opacity, and an erased rectangle through both.
  cases.push({
    name: "paint-fill",
    doc: paintDoc([
      fillOp({ kind: "rect", x: 20.5, y: 20, width: 120, height: 90 }, "#ffd23f"),
      fillOp({ kind: "ellipse", x: 90, y: 50, width: 140, height: 110 }, "#3050ff", 0.5),
      fillOp({ kind: "rect", x: 60, y: 70, width: 100, height: 20 }, "#000000", 1, "erase"),
    ]).doc,
  });

  // A thick stroke, then a hard eraser across it, and a soft half-strength one.
  cases.push({
    name: "paint-erase",
    doc: paintDoc([
      stroke({ color: "#ffcc00", size: 50, hardness: 0.7 }, wave(20, 236, 90, 20)),
      stroke({ mode: "erase", size: 16, hardness: 1 }, [[60, 20], [80, 170]]),
      stroke({ mode: "erase", size: 30, hardness: 0, opacity: 0.5 }, [[170, 20], [150, 170]]),
    ]).doc,
  });

  // Back and forth over the same line, 50% black, hard: every overlapping stamp
  // stays at 50% (along the grey band it must be 64/255 throughout).
  {
    const pts: [number, number][] = [];
    for (let i = 0; i < 6; i++) pts.push([i % 2 ? 210 : 40, OVERLAP_ROW + (i % 3) - 1]);
    cases.push({
      name: "paint-overlap-50",
      doc: paintDoc([stroke({ color: "#000000", size: 24, hardness: 1, opacity: 0.5, spacing: 0.05 }, pts)]).doc,
    });
  }

  // The strokes desaturated by the paint layer's own adjustment.
  {
    const { doc, id } = paintDoc(strokes);
    const layer = doc.root.children.find((c) => c.id === id)!;
    const sat = layer.ops.find((o) => o.opId === "saturation")!;
    cases.push({ name: "paint-adjusted", doc: setParam(doc, sat.uid, "amount", -100) });
  }

  // A drop shadow on a paint layer: its shape is the paint.
  {
    const { doc, id } = paintDoc(strokes.slice(0, 1).concat(strokes.slice(3)));
    const { doc: withFx, id: fx } = addEffect(doc, id, "drop-shadow");
    cases.push({ name: "fx-paint-shadow", doc: updateEffect(withFx, id, fx, { opacity: 0.9 }, { distance: 8, size: 6 }) });
  }

  // Stripes (2×) with a mask: a black ellipse and a soft black stroke hide, a
  // grey stroke half-hides.
  const maskOps = (): PaintOp[] => [
    fillOp({ kind: "ellipse", x: 96, y: 60, width: 70, height: 60 }, "#000000"),
    stroke({ color: "#000000", size: 30, hardness: 0 }, [[50, 40], [90, 150]]),
    stroke({ color: "#808080", size: 20, hardness: 1 }, wave(40, 220, 140, 10)),
  ];
  {
    const { doc, id } = stripesOver(base());
    cases.push({ name: "mask-image", doc: masked(doc, id, "reveal", maskOps()) });
    cases.push({ name: "mask-inverted", doc: setMaskInverted(masked(doc, id, "reveal", maskOps()), id, true) });
  }

  // A group of two rotated stripes, hidden except a white ellipse and a soft white stroke.
  {
    const a = stripesOver(base(), { x: 100, y: 80, scaleX: 1.4, scaleY: 1.4, rotation: 15 });
    const b = stripesOver(a.doc, { x: 160, y: 120, scaleX: 1.2, scaleY: 1.2, rotation: -25 });
    const { doc, groupId } = groupLayers(b.doc, [a.id, b.id]);
    cases.push({
      name: "mask-group",
      doc: masked(doc, groupId!, "hide", [
        fillOp({ kind: "ellipse", x: 70, y: 50, width: 110, height: 90 }, "#ffffff"),
        stroke({ color: "#ffffff", size: 26, hardness: 0.3 }, wave(120, 230, 130, 15)),
      ]),
    });
  }

  // A mask made from pixels: hidden, except where a soft disc raster reveals.
  {
    const { doc, id } = stripesOver(base());
    cases.push({
      name: "mask-raster",
      doc: masked(doc, id, "hide", [
        rasterOp(DISC, { x: 100, y: 90, scaleX: 1.5, scaleY: 1.5, rotation: 0 }),
        rasterOp(DISC, { x: 170, y: 110, scaleX: 1, scaleY: 1, rotation: 0 }, 0.6),
      ]),
    });
  }

  // Text with a drop shadow, its right half masked off: the shadow follows the mask.
  {
    const style = {
      text: "cedar",
      fontFamily: "Helvetica",
      fontWeight: 700,
      italic: false,
      fontSize: 60,
      tracking: 0,
      lineHeight: 1.1,
      align: "center" as const,
      fill: { kind: "solid" as const, color: "#ffffff" },
    };
    const layer = textLayer(style, 0, 0);
    layer.transform = transformAt(style, { x: 128, y: 120 }, 0);
    const doc = addLayer(base(), layer);
    const { doc: withFx, id: fx } = addEffect(doc, layer.id, "drop-shadow");
    const shadowed = updateEffect(withFx, layer.id, fx, { opacity: 0.9 }, { distance: 6, size: 8 });
    cases.push({
      name: "fx-mask-text-shadow",
      doc: masked(shadowed, layer.id, "reveal", [fillOp({ kind: "rect", x: 140, y: 0, width: 116, height: 192 }, "#000000")]),
    });
  }

  return cases;
}
