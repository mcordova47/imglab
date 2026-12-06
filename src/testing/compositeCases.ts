import {
  addLayer,
  blankDocument,
  documentFromImage,
  groupLayers,
  imageLayer,
  setParam,
  type Document,
  type ImageLayer,
  type ImageRef,
} from "../doc/document";
import type { Renderer } from "../render/Renderer";

/** A small second image to layer over the fixture: diagonal stripes, with a transparent corner. */
function stripes(): ImageData {
  const W = 96;
  const H = 64;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const on = Math.floor((x + y) / 8) % 2 === 0;
      data[i] = on ? 230 : 30;
      data[i + 1] = on ? 120 : 60;
      data[i + 2] = on ? 40 : 200;
      data[i + 3] = x > W - 20 && y < 16 ? 0 : 255;
    }
  }
  return new ImageData(data, W, H);
}

const STRIPES: ImageRef = { id: "stripes", name: "stripes", width: 96, height: 64 };

/**
 * Documents that exercise compositing: opacity, blend modes, placement (scale,
 * rotation, offset), group adjustments, and transparency. The fixture must already
 * be loaded as source "test" (see useImage); this adds the stripes source.
 */
export function compositeCases(renderer: Renderer, fixture: ImageRef): { name: string; doc: Document }[] {
  renderer.addSource(STRIPES.id, stripes());
  const base = () => documentFromImage(fixture);
  const over = (doc: Document, props: Partial<ImageLayer> = {}) => {
    const layer = { ...imageLayer(STRIPES, doc.canvas!), ...props };
    return { doc: addLayer(doc, layer), layer };
  };

  const cases: { name: string; doc: Document }[] = [];

  // Half-opacity stripes centred over the photo.
  cases.push({ name: "layers-opacity", doc: over(base(), { opacity: 0.5 }).doc });

  // Multiply.
  cases.push({ name: "layers-multiply", doc: over(base(), { blend: "multiply" }).doc });

  // Scaled up 1.5×, rotated 30°, moved off-centre: bilinear placement with antialiased edges.
  {
    const { doc, layer } = over(base());
    const placed = {
      ...doc,
      root: {
        ...doc.root,
        children: doc.root.children.map((c) =>
          c.id === layer.id && c.kind === "image"
            ? { ...c, transform: { x: 90, y: 70, scaleX: 1.5, scaleY: 1.5, rotation: 30 } }
            : c,
        ),
      },
    };
    cases.push({ name: "layers-transform", doc: placed });
  }

  // A group's adjustment applies only inside it: the photo, grouped and
  // desaturated, with colourful stripes on top outside the group.
  {
    const start = base();
    const { doc: grouped, groupId } = groupLayers(start, [start.root.children[0].id]);
    const group = grouped.root.children.find((c) => c.id === groupId)!;
    const sat = group.ops.find((o) => o.opId === "saturation")!;
    const desaturated = setParam(grouped, sat.uid, "amount", -100);
    cases.push({ name: "layers-group-adjustment", doc: over(desaturated, { opacity: 0.8 }).doc });
  }

  // A transparent canvas with a small rotated layer: the export keeps the alpha.
  {
    const blank = blankDocument(160, 120);
    const { doc, layer } = over(blank);
    const placed = {
      ...doc,
      root: {
        ...doc.root,
        children: [{ ...layer, transform: { x: 80, y: 60, scaleX: 0.75, scaleY: 0.75, rotation: -20 } }],
      },
    };
    cases.push({ name: "layers-transparent", doc: placed });
  }

  return cases;
}
