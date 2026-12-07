import { transformAt } from "../app/textRaster";
import { addLayer, documentFromImage, imageLayer, setTransform, textLayer, type Document, type ImageRef, type Layer } from "../doc/document";
import { addEffect, updateEffect } from "../doc/effects";
import type { Renderer } from "../render/Renderer";
import { STRIPES, stripes } from "./compositeCases";

/**
 * The Outline effect over the fixture: Outside, Center and Inside on text; a
 * thick outline on the stripes (which have a transparent notch); on a rotated
 * layer; and together with a drop shadow.
 */
export function outlineCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  const base = () => documentFromImage(fixture);
  const withEffect = (doc: Document, layerId: string, kind: string, params: Record<string, number | string> = {}, props = {}) => {
    const { doc: next, id } = addEffect(doc, layerId, kind);
    return updateEffect(next, layerId, id, props, params);
  };
  const text = () => {
    const style = {
      text: "cedar",
      fontFamily: "Helvetica",
      fontWeight: 700,
      italic: false,
      fontSize: 64,
      tracking: 0,
      lineHeight: 1.1,
      align: "center" as const,
      fill: { kind: "solid" as const, color: "#ffffff" },
    };
    const layer = textLayer(style, 0, 0);
    layer.transform = transformAt(style, { x: 128, y: 100 }, 0);
    return { doc: addLayer(base(), layer), id: layer.id };
  };
  const stripesOver = (place?: Partial<Layer>) => {
    const doc = base();
    const layer = { ...imageLayer(STRIPES, doc.canvas!), ...place } as Layer;
    return { doc: addLayer(doc, layer), id: layer.id };
  };

  const cases: { name: string; doc: Document }[] = [];

  for (const position of ["outside", "center", "inside"]) {
    const { doc, id } = text();
    cases.push({ name: `fx-outline-${position}`, doc: withEffect(doc, id, "outline", { position, width: 4, color: "#1030c0" }) });
  }

  // Thick, around the notch and the canvas-facing corners.
  {
    const { doc, id } = stripesOver();
    cases.push({ name: "fx-outline-thick", doc: withEffect(doc, id, "outline", { width: 14, color: "#ffe020" }) });
  }

  // Rotated and scaled: the outline follows the placed (antialiased) edge.
  {
    const { doc, id } = stripesOver();
    const turned = setTransform(doc, id, { x: 120, y: 95, scaleX: 1.2, scaleY: 1.2, rotation: 30 });
    cases.push({ name: "fx-outline-rotated", doc: withEffect(turned, id, "outline", { width: 6, position: "center", color: "#ffffff" }, { opacity: 0.9 }) });
  }

  // With a drop shadow: the shadow is cast by the layer alone and sits below the outline.
  {
    const { doc, id } = text();
    const outlined = withEffect(doc, id, "outline", { width: 3, color: "#000000" });
    cases.push({ name: "fx-outline-shadow", doc: withEffect(outlined, id, "drop-shadow", { distance: 8, size: 6 }, { opacity: 0.9 }) });
  }

  return cases;
}
