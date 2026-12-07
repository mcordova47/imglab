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
 * An inside-placement effect for tests only, from before any shipping effect was
 * "inside" (kept so fx-inside stays put): a red inner shadow, clipped to the layer.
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

  // Outer glow (defaults, a bit larger) around dark text, so the Screen halo shows.
  {
    const style = {
      text: "glow",
      fontFamily: "Helvetica",
      fontWeight: 700,
      italic: false,
      fontSize: 48,
      tracking: 0,
      lineHeight: 1.1,
      align: "center" as const,
      fill: { kind: "solid" as const, color: "#1a1030" },
    };
    const layer = textLayer(style, 0, 0);
    layer.transform = transformAt(style, { x: 96, y: 152 }, 0);
    const doc = addLayer(base(), layer);
    cases.push({ name: "fx-outer-glow-text", doc: withEffect(doc, layer.id, "outer-glow", { size: 20 }, { opacity: 1 }) });
  }

  // Inner shadow on the stripes, stronger than the defaults so it's easy to see:
  // along the top and left edges, and the transparent corner's, and only inside.
  {
    const { doc, id } = over(base());
    cases.push({
      name: "fx-inner-shadow",
      doc: withEffect(doc, id, "inner-shadow", { distance: 8, size: 10 }, { opacity: 0.85 }),
    });
  }

  // Inner glow on a rotated shape, from the edges and from the centre.
  for (const source of ["edge", "center"]) {
    const { doc, id } = over(base());
    const turned = setTransform(doc, id, { x: 128, y: 96, scaleX: 1.3, scaleY: 1.3, rotation: -20 });
    cases.push({
      name: `fx-inner-glow-${source}`,
      doc: withEffect(turned, id, "inner-glow", { size: 16, color: "#ffffff", source }, { opacity: 0.9 }),
    });
  }

  // All four on one layer: drop shadow and outer glow behind, inner glow then
  // inner shadow inside.
  {
    const { doc, id } = over(base());
    const turned = setTransform(doc, id, { x: 110, y: 130, scaleX: 1.2, scaleY: 1.2, rotation: 10 });
    let all = withEffect(turned, id, "drop-shadow", { distance: 12, size: 12 }, { opacity: 0.7 });
    all = withEffect(all, id, "outer-glow", { size: 24, color: "#80ffff" }, { opacity: 1 });
    all = withEffect(all, id, "inner-shadow", { distance: 6, size: 8 }, { opacity: 0.8 });
    all = withEffect(all, id, "inner-glow", { size: 12, color: "#ffffff" });
    cases.push({ name: "fx-all-four", doc: all });
  }

  return cases;
}
