import { transformAt } from "../app/textRaster";
import {
  addLayer,
  documentFromImage,
  groupLayers,
  imageLayer,
  setTransform,
  textLayer,
  type Document,
  type ImageRef,
  type Layer,
  type TextStyle,
} from "../doc/document";
import { addEffect, updateEffect } from "../doc/effects";
import type { EffectParamValue } from "../effects/types";
import type { Renderer } from "../render/Renderer";
import { STRIPES, stripes } from "./compositeCases";

/**
 * Colour and gradient overlays over the fixture: exact antialiased text edges,
 * a Multiply overlay, gradients at 0° and 45° across text, a gradient aligned to a
 * rotated layer's bounds, a radial gradient across a group, and an overlay with a
 * drop shadow.
 */
export function overlayCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  const base = () => documentFromImage(fixture);
  const withEffect = (doc: Document, layerId: string, kind: string, params: Record<string, EffectParamValue> = {}, props = {}) => {
    const { doc: next, id } = addEffect(doc, layerId, kind);
    return updateEffect(next, layerId, id, props, params);
  };
  const over = (doc: Document, place?: Partial<Layer>) => {
    const layer = { ...imageLayer(STRIPES, doc.canvas!), ...place } as Layer;
    return { doc: addLayer(doc, layer), id: layer.id };
  };
  const text = (doc: Document) => {
    const style: TextStyle = {
      text: "cedar",
      fontFamily: "Helvetica",
      fontWeight: 700,
      italic: false,
      fontSize: 60,
      tracking: 0,
      lineHeight: 1.1,
      align: "center",
      fill: { kind: "solid", color: "#ffffff" },
    };
    const layer = textLayer(style, 0, 0);
    layer.transform = transformAt(style, { x: 128, y: 120 }, 0);
    return { doc: addLayer(doc, layer), id: layer.id };
  };
  const stops = { from: "#ffd23f", fromOpacity: 1, to: "#c0103a", toOpacity: 1 };

  const cases: { name: string; doc: Document }[] = [];

  // White text, red overlay: must look exactly like red text (no white fringe).
  {
    const { doc, id } = text(base());
    cases.push({ name: "fx-color-overlay-text", doc: withEffect(doc, id, "color-overlay", { color: "#e01020" }) });
  }

  // Multiply over the stripes (and their transparent corner stays transparent).
  {
    const { doc, id } = over(base());
    cases.push({
      name: "fx-color-overlay-multiply",
      doc: withEffect(doc, id, "color-overlay", { color: "#40a0ff" }, { blend: "multiply" }),
    });
  }

  // Gradients across the text's bounds: left to right, then 45° (bottom left to top right).
  for (const angle of [0, 45]) {
    const { doc, id } = text(base());
    cases.push({ name: `fx-gradient-text-${angle}`, doc: withEffect(doc, id, "gradient-overlay", { gradient: stops, angle }) });
  }

  // A rotated, scaled layer: the gradient spans its bounds on the canvas, not the
  // canvas; the end stop is half transparent.
  {
    const { doc, id } = over(base());
    const turned = setTransform(doc, id, { x: 120, y: 90, scaleX: 1.2, scaleY: 1.2, rotation: 30 });
    cases.push({
      name: "fx-gradient-rotated",
      doc: withEffect(turned, id, "gradient-overlay", { gradient: { ...stops, toOpacity: 0.5 }, angle: 0 }),
    });
  }

  // Radial, across a group's two layers together, at 80% scale.
  {
    const start = over(base(), { transform: { x: 100, y: 80, scaleX: 1, scaleY: 1, rotation: 0 } } as Partial<Layer>);
    const second = over(start.doc, { transform: { x: 150, y: 110, scaleX: 0.8, scaleY: 0.8, rotation: -15 } } as Partial<Layer>);
    const { doc, groupId } = groupLayers(second.doc, [start.id, second.id]);
    cases.push({
      name: "fx-gradient-radial-group",
      doc: withEffect(doc, groupId!, "gradient-overlay", { gradient: { ...stops, from: "#ffffff" }, style: "radial", scale: 80 }),
    });
  }

  // A colour overlay at 70% with a drop shadow on the same text.
  {
    const { doc, id } = text(base());
    const overlaid = withEffect(doc, id, "color-overlay", { color: "#20a0ff" }, { opacity: 0.7 });
    cases.push({ name: "fx-overlay-shadow", doc: withEffect(overlaid, id, "drop-shadow", { distance: 6, size: 8 }, { opacity: 0.9 }) });
  }

  return cases;
}
