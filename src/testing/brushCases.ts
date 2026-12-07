import { addLayer, documentFromImage, imageLayer, paintLayer, type Document, type ImageRef } from "../doc/document";
import { addMask, appendPaintOp, extendStroke, strokeOp, type PaintOp, type PaintTarget, type StrokeStyle } from "../doc/paint";
import { greyOf, StrokeSmoother } from "../tools/brushCore";
import type { Renderer } from "../render/Renderer";
import { STRIPES, stripes } from "./compositeCases";

/**
 * Strokes as the brush and eraser tools make them (src/tools/brushTool.tsx):
 * coarse, mouse-like samples through the tools' smoothing, on a paint layer and
 * on a mask in the mask's grey levels.
 */

/** A sine wave sampled like a mouse at half zoom: every ~14 px, on whole screen pixels (2 canvas px). */
function mousePath(x0: number, x1: number, y: number, amplitude: number): [number, number][] {
  const n = Math.max(2, Math.round((x1 - x0) / 14));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const snap = (v: number) => Math.round(v / 2) * 2;
    return [snap(x0 + (x1 - x0) * t), snap(y + Math.sin(t * Math.PI * 2) * amplitude)];
  });
}

/** The stroke the tools draw for these pointer samples (press at the first, lift at the last). */
export function brushStroke(style: Partial<StrokeStyle>, samples: [number, number][]): PaintOp {
  const [x0, y0] = samples[0];
  const smoother = new StrokeSmoother({ x: x0, y: y0 });
  let op = strokeOp(style, x0, y0);
  const [xn, yn] = samples[samples.length - 1];
  const points = [...samples.slice(1, -1).flatMap(([x, y]) => smoother.add({ x, y })), ...smoother.finish({ x: xn, y: yn })];
  for (const p of points) op = extendStroke(op, p.x, p.y);
  return op;
}

export function brushCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  const onPaintLayer = (ops: PaintOp[]) => {
    const layer = paintLayer();
    const target: PaintTarget = { layerId: layer.id, mask: false };
    return ops.reduce((d, op) => appendPaintOp(d, target, op), addLayer(documentFromImage(fixture), layer));
  };
  const cases: { name: string; doc: Document }[] = [];

  // The same 18 px line at hardness 0, 0.5 and 1.
  cases.push({
    name: "paint-brush-hardness",
    doc: onPaintLayer([
      brushStroke({ color: "#ffffff", size: 18, hardness: 0 }, mousePath(20, 236, 40, 18)),
      brushStroke({ color: "#e02040", size: 18, hardness: 0.5 }, mousePath(20, 236, 96, 18)),
      brushStroke({ color: "#101010", size: 18, hardness: 1 }, mousePath(20, 236, 152, 18)),
    ]),
  });

  // A thick stroke, then the eraser across it: hard, then soft at half opacity.
  cases.push({
    name: "paint-brush-eraser",
    doc: onPaintLayer([
      brushStroke({ color: "#ffcc00", size: 56, hardness: 0.8 }, mousePath(16, 240, 96, 30)),
      brushStroke({ mode: "erase", size: 14, hardness: 1 }, [[50, 20], [62, 60], [70, 110], [74, 176]]),
      brushStroke({ mode: "erase", size: 36, hardness: 0, opacity: 0.5 }, [[200, 20], [186, 80], [180, 176]]),
    ]),
  });

  // Stripes with a mask painted by the brush: black hides, red reads as its grey
  // (half-hides), and the eraser takes part of the black stroke back to the mask's
  // starting state (shown).
  {
    let doc = documentFromImage(fixture);
    const layer = { ...imageLayer(STRIPES, doc.canvas!), transform: { x: 128, y: 96, scaleX: 2, scaleY: 2, rotation: 0 } };
    doc = addMask(addLayer(doc, layer), layer.id);
    const target: PaintTarget = { layerId: layer.id, mask: true };
    const ops = [
      brushStroke({ color: "#000000", size: 30, hardness: 0.7 }, mousePath(20, 236, 60, 20)),
      brushStroke({ color: greyOf("#e02040"), size: 24, hardness: 1 }, mousePath(20, 236, 140, 14)),
      brushStroke({ mode: "erase", size: 20, hardness: 0.5 }, [[128, 10], [124, 60], [128, 110]]),
    ];
    cases.push({ name: "mask-brush", doc: ops.reduce((d, op) => appendPaintOp(d, target, op), doc) });
  }
  return cases;
}
