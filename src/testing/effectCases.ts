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
} from "../doc/document";
import { addEffect, updateEffect } from "../doc/effects";
import { registerTestEffect } from "../effects/registry";
import { defineEffect, offsetFor, sigmaForSize } from "../effects/types";
import type { Renderer } from "../render/Renderer";
import { STRIPES, stripes } from "./compositeCases";

/**
 * An inside-placement effect for tests only (no shipping effect is "inside" yet):
 * an inner shadow, red so it's easy to see, clipped to the layer.
 */
const INSIDE_TEST = defineEffect({
  kind: "test-inside",
  name: "Inside (test)",
  placement: "inside",
  order: 0,
  opacity: 0.9,
  blend: "normal",
  params: [],
  fill: () => ({
    shape: { kind: "blur", sigma: sigmaForSize(9) },
    invert: true,
    spread: 0.2,
    offset: offsetFor(120, 6),
    color: "#e01020",
  }),
});

/**
 * Layer effects over the fixture: a drop shadow on an image layer, on a rotated
 * layer (the shadow keeps its canvas angle), on text, on a group, a hard shadow,
 * and the inside placement.
 */
export function effectCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  registerTestEffect(INSIDE_TEST);
  const base = () => documentFromImage(fixture);
  const withEffect = (doc: Document, layerId: string, kind: string, params: Record<string, number | string> = {}, props = {}) => {
    const { doc: next, id } = addEffect(doc, layerId, kind);
    return updateEffect(next, layerId, id, props, params);
  };
  const over = (doc: Document, place?: Partial<Layer>) => {
    const layer = { ...imageLayer(STRIPES, doc.canvas!), ...place } as Layer;
    return { doc: addLayer(doc, layer), id: layer.id };
  };

  const cases: { name: string; doc: Document }[] = [];

  // The defaults: black, 50%, Multiply, 120°, 10 px away, size 10.
  {
    const { doc, id } = over(base());
    cases.push({ name: "fx-shadow", doc: withEffect(doc, id, "drop-shadow") });
  }

  // Rotated 30°: the shadow still falls down and to the right.
  {
    const { doc, id } = over(base());
    const turned = setTransform(doc, id, { x: 120, y: 90, scaleX: 1.2, scaleY: 1.2, rotation: 30 });
    cases.push({
      name: "fx-shadow-rotated",
      doc: withEffect(turned, id, "drop-shadow", { distance: 14, size: 12 }, { opacity: 0.8 }),
    });
  }

  // Hard (size 0), coloured, Normal blend, with spread: an offset flat copy.
  {
    const { doc, id } = over(base());
    cases.push({
      name: "fx-shadow-hard",
      doc: withEffect(doc, id, "drop-shadow", { size: 0, distance: 8, angle: 45, color: "#20e0ff" }, { blend: "normal", opacity: 1 }),
    });
  }

  // Text.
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
    cases.push({ name: "fx-shadow-text", doc: withEffect(doc, layer.id, "drop-shadow", { distance: 6, size: 8 }, { opacity: 0.9 }) });
  }

  // A group of two layers: one shadow of their combined shape.
  {
    const start = over(base(), { transform: { x: 100, y: 80, scaleX: 1, scaleY: 1, rotation: 0 } } as Partial<Layer>);
    const second = over(start.doc, { transform: { x: 150, y: 110, scaleX: 0.8, scaleY: 0.8, rotation: -15 } } as Partial<Layer>);
    const { doc, groupId } = groupLayers(second.doc, [start.id, second.id]);
    cases.push({ name: "fx-shadow-group", doc: withEffect(doc, groupId!, "drop-shadow", { distance: 12, size: 15 }, { opacity: 0.85 }) });
  }

  // Inside placement, together with a drop shadow on the same layer.
  {
    const { doc, id } = over(base());
    const inside = withEffect(doc, id, INSIDE_TEST.kind);
    cases.push({ name: "fx-inside", doc: withEffect(inside, id, "drop-shadow") });
  }

  return cases;
}
