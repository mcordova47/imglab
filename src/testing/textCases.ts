import { transformAt } from "../app/textRaster";
import { addLayer, documentFromImage, textLayer, type Document, type ImageRef, type TextStyle } from "../doc/document";

/**
 * Text over the fixture, in fonts every Mac has. Text pixels can differ a little
 * between macOS versions, so these are few: plain, widely tracked, gradient fill.
 */
export function textCases(fixture: ImageRef): { name: string; doc: Document }[] {
  const base: TextStyle = {
    text: "",
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: false,
    fontSize: 44,
    tracking: 0,
    lineHeight: 1.1,
    align: "center",
    fill: { kind: "solid", color: "#ffffff" },
  };
  const on = (style: TextStyle, x: number, baseline: number) => {
    const layer = textLayer(style, 0, 0);
    layer.transform = transformAt(style, { x, y: baseline }, 0);
    return addLayer(documentFromImage(fixture), layer);
  };
  return [
    { name: "text-plain", doc: on({ ...base, text: "red\ncedar" }, 128, 70) },
    { name: "text-tracked", doc: on({ ...base, text: "dova", fontSize: 40, tracking: 600 }, 128, 110) },
    {
      name: "text-gradient",
      doc: on(
        {
          ...base,
          text: "cedar",
          fontFamily: "Helvetica",
          fontWeight: 700,
          fontSize: 60,
          fill: { kind: "gradient", from: "#ffd23f", to: "#c0103a", angle: 0 },
        },
        128,
        170,
      ),
    },
  ];
}
