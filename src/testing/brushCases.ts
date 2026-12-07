import { addLayer, documentFromImage, imageLayer, paintLayer, type Document, type ImageRef } from "../doc/document";
import { addMask, appendPaintOp, extendStroke, strokeOp, type PaintOp, type PaintTarget, type StrokeStyle } from "../doc/paint";
import { greyOf, StrokeSmoother } from "../tools/brushCore";
import { chain, DEFAULT_STABILIZER, makeStabilizer, type StabilizerSettings } from "../tools/stabilizer";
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

/**
 * A hand-drawn-like line: dense samples (every ~3 px) along a gentle curve, with
 * deterministic jitter of a few px, as a shaky mouse or trackpad gives.
 */
function shakyPath(x0: number, x1: number, y: number, jitter: number): [number, number][] {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const n = Math.round((x1 - x0) / 3);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const wobble = i === 0 || i === n ? 0 : rand() * jitter;
    return [x0 + (x1 - x0) * t, y + Math.sin(t * Math.PI) * -24 + wobble];
  });
}

/**
 * The stroke the tools draw for these pointer samples (press at the first, lift at
 * the last), optionally stabilized (`canvasPerScreen` 2: as at half zoom).
 */
export function brushStroke(style: Partial<StrokeStyle>, samples: [number, number][], stabilizer: StabilizerSettings = DEFAULT_STABILIZER): PaintOp {
  const [x0, y0] = samples[0];
  const smoother = chain(makeStabilizer(stabilizer, { x: x0, y: y0 }, 2), new StrokeSmoother({ x: x0, y: y0 }));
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

  // The same shaky line without stabilization (top), with Rope (middle) and Window (bottom).
  {
    const style = { color: "#101010", size: 6, hardness: 1 };
    cases.push({
      name: "paint-brush-stabilizer",
      doc: onPaintLayer([
        brushStroke(style, shakyPath(16, 240, 50, 5)),
        brushStroke(style, shakyPath(16, 240, 110, 5), { on: true, mode: "rope", strength: 6 }),
        brushStroke(style, shakyPath(16, 240, 170, 5), { on: true, mode: "window", strength: 6 }),
      ]),
    });
  }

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
