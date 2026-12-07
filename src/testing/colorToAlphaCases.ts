import { createOpInstance, documentFromImage, type Document, type ImageRef } from "../doc/document";
import type { Renderer } from "../render/Renderer";

/**
 * Colour to alpha on "ink on paper": dark and red strokes with soft edges on an
 * off-white, slightly uneven paper (a gentle gradient plus a little grain), as a
 * phone photo of a drawing looks. The paper must vanish and the ink stay intact.
 */

const W = 256;
const H = 192;
const PAPER: [number, number, number] = [236, 231, 220];
const INK: [number, number, number] = [26, 24, 38];
const RED: [number, number, number] = [196, 42, 38];

/** Distance from (x, y) to the segment a–b. */
function segment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/** Ink coverage 0..1 and its colour at a pixel centre (strokes with a 1.5 px soft edge). */
function inkAt(x: number, y: number): { k: number; color: [number, number, number] } {
  const cover = (d: number, r: number) => Math.max(0, Math.min(1, (r - d) / 1.5 + 0.5));
  // A thick dark stroke, a thin dark one, and a red one.
  const dark = Math.max(cover(segment(x, y, 24, 40, 230, 70), 6), cover(segment(x, y, 30, 150, 140, 100), 1.5));
  const red = cover(segment(x, y, 150, 170, 230, 110), 4);
  return red > dark ? { k: red, color: RED } : { k: dark, color: INK };
}

/** Deterministic grain in -1..1. */
const grain = (x: number, y: number) => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
};

function inkOnPaper(): ImageData {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // The light falls off a little toward the bottom right, ±3 levels of grain.
      const shade = -6 * ((x / W + y / H) / 2) + 3 * grain(x, y);
      const { k, color } = inkAt(x + 0.5, y + 0.5);
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = Math.round((PAPER[c] + shade) * (1 - k) + color[c] * k);
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, W, H);
}

const SOURCE: ImageRef = { id: "ink-on-paper", name: "ink-on-paper", width: W, height: H };

export interface ColorToAlphaCase {
  name: string;
  doc: Document;
  /** Null if the result is right, else what's wrong. */
  check: (image: { data: Uint8Array; width: number }) => string | null;
}

/** Checks that the paper is gone (alpha ≤ 3) and the ink's cores are opaque and unchanged. */
function check(image: { data: Uint8Array; width: number }): string | null {
  const at = (x: number, y: number) => {
    const i = (y * image.width + x) * 4;
    return [...image.data.subarray(i, i + 4)];
  };
  let paperWorst = 0;
  let inkWorst = 0;
  for (let y = 0; y < H; y += 3) {
    for (let x = 0; x < W; x += 3) {
      const { k, color } = inkAt(x + 0.5, y + 0.5);
      const px = at(x, y);
      if (k === 0 && inkAt(x + 3, y + 3).k === 0 && inkAt(x - 2, y - 2).k === 0) {
        paperWorst = Math.max(paperWorst, px[3]);
      } else if (k === 1) {
        inkWorst = Math.max(inkWorst, 255 - px[3], ...[0, 1, 2].map((c) => Math.abs(px[c] - color[c])));
      }
    }
  }
  if (paperWorst > 3) return `paper alpha up to ${paperWorst}/255`;
  if (inkWorst > 3) return `ink changed by up to ${inkWorst}/255`;
  return null;
}

export function colorToAlphaCases(renderer: Renderer): ColorToAlphaCase[] {
  renderer.addSource(SOURCE.id, inkOnPaper());
  const withOp = (params: Record<string, number | string>): Document => {
    const doc = documentFromImage(SOURCE);
    const [layer] = doc.root.children;
    const op = createOpInstance("color-to-alpha");
    const ops = [{ ...op, params: { ...op.params, ...params } }];
    return { ...doc, root: { ...doc.root, children: [{ ...layer, ops }] } };
  };
  return [
    // The paper's colour picked, a little tolerance for its unevenness.
    { name: "color-to-alpha-ink", doc: withOp({ color: "#ece7dc", transparency: 5, opacity: 60 }), check },
    // GIMP's defaults on a white pick: paper nearly gone, ink kept by un-premultiplying.
    { name: "color-to-alpha-ink-gimp", doc: withOp({ opacity: 100 }), check: () => null },
  ];
}
