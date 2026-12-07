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
import { duplicateLayers, findLayer, setLayerProps, setTransform, translateLayers } from "../doc/document";
import { flipTransform } from "../doc/transform";
import { BLEND_MODES } from "../render/blendModes";
import type { Renderer } from "../render/Renderer";

/** A small second image to layer over the fixture: diagonal stripes, with a transparent corner. */
export function stripes(): ImageData {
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

export const STRIPES: ImageRef = { id: "stripes", name: "stripes", width: 96, height: 64 };

/**
 * A layer for the blend-mode cases, the fixture's size (so it's placed exactly):
 * lightness from black (left column) to white (right column), hue sweeping top to
 * bottom. Over the fixture (hue across, lightness down) that covers most pairs of
 * backdrop and layer lightness, including exact 0 and 1.
 */
export function blendGradient(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const h = y / height;
    for (let x = 0; x < width; x++) {
      const l = x / (width - 1);
      const a = 0.7 * Math.min(l, 1 - l);
      const f = (n: number) => {
        const k = (n + h * 12) % 12;
        return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      };
      const i = (y * width + x) * 4;
      data[i] = Math.round(f(0) * 255);
      data[i + 1] = Math.round(f(8) * 255);
      data[i + 2] = Math.round(f(4) * 255);
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, width, height);
}

/**
 * Documents that exercise compositing: opacity, blend modes, placement (scale,
 * rotation, offset), group adjustments, and transparency. The fixture must already
 * be loaded as source "test" (see useImage); this adds the stripes source.
 */
export function compositeCases(
  renderer: Renderer,
  fixture: ImageRef,
): { name: string; doc: Document; blend?: string; gradient?: ImageData }[] {
  renderer.addSource(STRIPES.id, stripes());
  const base = () => documentFromImage(fixture);
  const over = (doc: Document, props: Partial<ImageLayer> = {}) => {
    const layer = { ...imageLayer(STRIPES, doc.canvas!), ...props };
    return { doc: addLayer(doc, layer), layer };
  };

  const cases: { name: string; doc: Document; blend?: string; gradient?: ImageData }[] = [];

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

  // Every blend mode: the gradient layer over the photo. `blend` and `gradient`
  // let the golden run also check each result against the CPU reference.
  {
    const gradient = blendGradient(fixture.width, fixture.height);
    const ref: ImageRef = { id: "blend-gradient", name: "gradient", width: gradient.width, height: gradient.height };
    renderer.addSource(ref.id, gradient);
    for (const mode of BLEND_MODES) {
      const doc = base();
      const layer = { ...imageLayer(ref, doc.canvas!), blend: mode.id };
      cases.push({ name: `blend-${mode.id}`, doc: addLayer(doc, layer), blend: mode.id, gradient });
    }
  }

  // Move tool edits: the stripes rotated and scaled, then duplicated, moved down,
  // faded and flipped horizontally (the "echo").
  {
    const { doc, layer } = over(base());
    const placed = setTransform(doc, layer.id, { x: 70, y: 40, scaleX: 0.8, scaleY: 0.8, rotation: 20 });
    const { doc: dup, ids } = duplicateLayers(placed, [layer.id]);
    const echoed = setLayerProps(translateLayers(dup, ids, 10, 40), ids[0], { opacity: 0.5 });
    const copy = findLayer(echoed.root, ids[0]) as ImageLayer;
    const flipped = setTransform(echoed, ids[0], flipTransform(copy.transform, "horizontal"));
    cases.push({ name: "layers-duplicate-flip", doc: flipped });
  }

  return cases;
}
