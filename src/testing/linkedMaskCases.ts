import { scaleTextLayer, scaleTextLayerBy, transformAt } from "../app/textRaster";
import { setCutoutMask } from "../doc/cutout";
import {
  addLayer,
  documentFromImage,
  findLayer,
  imageLayer,
  setTransform,
  textLayer,
  translateLayers,
  type Document,
  type ImageRef,
  type Transform,
} from "../doc/document";
import { addEffect, updateEffect } from "../doc/effects";
import { addMask, appendPaintOp, fillOp, type PaintOp } from "../doc/paint";
import { deleteRegion, maskFromRegion } from "../doc/selectionEdits";
import { flipTransform } from "../doc/transform";
import { migrate } from "../io/project";
import type { Renderer } from "../render/Renderer";
import v1Project from "../../tests/fixtures/mask-v1-document.json?raw";
import { STRIPES, stripes } from "./compositeCases";
import { DISC, softDisc, stroke, wave } from "./paintCases";

/**
 * Linked masks (src/doc/paint.ts): a mask is painted on an image or text layer
 * where it starts, then the layer is moved, scaled, turned and flipped with the
 * document's edits, and the mask must follow exactly (the same shapes over the
 * same stripes as in `mask-linked-start`, wherever the layer went).
 */
export function linkedMaskCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  renderer.addSource(DISC.id, softDisc(DISC.width));
  const start: Transform = { x: 128, y: 96, scaleX: 2, scaleY: 2, rotation: 0 };
  // Hidden by a black ellipse and a soft stroke, half-hidden by a grey one (in canvas px at `start`).
  const maskOps = (): PaintOp[] => [
    fillOp({ kind: "ellipse", x: 96, y: 60, width: 70, height: 60 }, "#000000"),
    stroke({ color: "#000000", size: 30, hardness: 0 }, [[50, 40], [90, 150]]),
    stroke({ color: "#808080", size: 20, hardness: 1 }, wave(40, 220, 140, 10)),
  ];
  const painted = () => {
    const layer = { ...imageLayer(STRIPES, fixture), transform: start };
    let doc = addMask(addLayer(documentFromImage(fixture), layer), layer.id);
    for (const op of maskOps()) doc = appendPaintOp(doc, { layerId: layer.id, mask: true }, op);
    return { doc, id: layer.id };
  };

  const cases: { name: string; doc: Document }[] = [];
  const { doc, id } = painted();
  cases.push({ name: "mask-linked-start", doc });
  cases.push({ name: "mask-linked-moved", doc: translateLayers(doc, [id], -40, 22) });
  // Scaled unevenly (the round strokes squash with it) and turned.
  const scaled = setTransform(doc, id, { x: 140, y: 100, scaleX: 1.4, scaleY: 2.3, rotation: 0 });
  cases.push({ name: "mask-linked-scaled", doc: scaled });
  const turned = setTransform(doc, id, { x: 120, y: 100, scaleX: 1.5, scaleY: 1.5, rotation: 35 });
  cases.push({ name: "mask-linked-turned-flipped", doc: setTransform(turned, id, flipTransform({ x: 120, y: 100, scaleX: 1.5, scaleY: 1.5, rotation: 35 }, "horizontal")) });

  // A subject cutout (the soft disc stands in for Vision's mask), then the layer moved and turned.
  {
    const layer = { ...imageLayer(STRIPES, fixture), transform: start };
    const cut = setCutoutMask(addLayer(documentFromImage(fixture), layer), layer.id, DISC);
    cases.push({ name: "mask-linked-cutout-moved", doc: setTransform(cut, layer.id, { x: 90, y: 120, scaleX: 1.2, scaleY: 1.2, rotation: -20 }) });
  }

  // Selections (canvas px) applied to a turned, squashed layer's mask: a combined
  // region (a rect minus an ellipse) as "mask from selection", then a lasso polygon
  // hidden with Delete. Each must land exactly where it was drawn on the canvas,
  // and then follow the layer when it moves.
  {
    const layer = { ...imageLayer(STRIPES, fixture), transform: { x: 130, y: 95, scaleX: 1.6, scaleY: 2.2, rotation: 20 } };
    let d = addLayer(documentFromImage(fixture), layer);
    d = maskFromRegion(d, layer.id, {
      kind: "combined",
      steps: [
        { op: "add", shape: { kind: "rect", x: 60, y: 40, width: 150, height: 110 } },
        { op: "subtract", shape: { kind: "ellipse", x: 100, y: 60, width: 60, height: 50 } },
      ],
    });
    d = deleteRegion(d, layer.id, true, { kind: "polygon", points: [70, 120, 110, 90, 150, 140, 90, 150] });
    cases.push({ name: "mask-linked-selection", doc: d });
    cases.push({ name: "mask-linked-selection-moved", doc: translateLayers(d, [layer.id], 30, -20) });
  }

  // Text with its right half masked off and a dot hidden, then scaled from its
  // top-left corner by the move tool (which changes the font size): the mask scales with it.
  {
    const style = {
      text: "cedar",
      fontFamily: "Helvetica",
      fontWeight: 700,
      italic: false,
      fontSize: 40,
      tracking: 0,
      lineHeight: 1.1,
      align: "center" as const,
      fill: { kind: "solid" as const, color: "#ffffff" },
    };
    const layer = textLayer(style, 0, 0);
    layer.transform = transformAt(style, { x: 110, y: 70 }, 0);
    let d = addMask(addLayer(documentFromImage(fixture), layer), layer.id);
    for (const op of [
      fillOp({ kind: "rect", x: 110, y: 0, width: 146, height: 192 }, "#000000"),
      stroke({ color: "#000000", size: 10, hardness: 1 }, [[60, 50], [100, 80]]),
    ]) {
      d = appendPaintOp(d, { layerId: layer.id, mask: true }, op);
    }
    const before = findLayer(d.root, layer.id);
    if (before?.kind !== "text") throw new Error("expected a text layer");
    // The bottom-right handle dragged out: the text doubles, its top-left corner stays.
    const scaled = scaleTextLayer(d, before, { hx: 1, hy: 1 }, { x: 250, y: 180 });
    cases.push({ name: "mask-linked-text-scaled", doc: scaled });
    // Scaled with other layers through the move tool's shared box (by 1.5, centre moved): the mask scales with it.
    const t0 = before.transform;
    cases.push({ name: "mask-linked-text-shared-box", doc: scaleTextLayerBy(d, before, 1.5, { x: t0.x + 20, y: t0.y + 40 }) });

    // A drop shadow follows the masked shape after the layer is moved and turned.
    const { doc: withFx, id: fx } = addEffect(d, layer.id, "drop-shadow");
    const shadowed = updateEffect(withFx, layer.id, fx, { opacity: 0.9 }, { distance: 6, size: 6 });
    const t = (findLayer(shadowed.root, layer.id) as { transform: Transform }).transform;
    cases.push({ name: "fx-mask-linked-shadow", doc: setTransform(shadowed, layer.id, { ...t, x: t.x + 30, y: t.y + 50, rotation: -15 }) });
  }
  // A format-1 document saved by the code before linked masks (canvas-space masks
  // on a flipped, turned, squashed photo, a turned one with a raster mask, and
  // turned text at a fractional position), opened through `migrate`: the
  // reference image was rendered by that older code, so this must look identical.
  cases.push({ name: "mask-v1-migrated", doc: migrate(JSON.parse(v1Project)) });
  return cases;
}
