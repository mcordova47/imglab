import { documentFromImage, setParam, type Document, type ImageRef } from "../doc/document";
import type { Renderer, RGBAImage } from "../render/Renderer";

const W = 256;
const H = 192;

/** Distance from (x, y) to the segment a–b. */
function segment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/** Distance from a pixel centre to the nearest ink line's centre, minus its half-width. */
function inkDistance(x: number, y: number): number {
  const px = x + 0.5;
  const py = y + 0.5;
  const ring = Math.abs(Math.hypot(px - 80, py - 90) - 45) - 3;
  const line = segment(px, py, 140, 30, 230, 160) - 2;
  // A thin wavy hatch line.
  let wave = Infinity;
  for (let i = 0; i < 40; i++) {
    const x0 = 140 + i * 2.5;
    const x1 = x0 + 2.5;
    const f = (u: number) => 40 + 8 * Math.sin(u / 9);
    wave = Math.min(wave, segment(px, py, x0, f(x0), x1, f(x1)));
  }
  return Math.min(ring, line, wave - 1.2);
}

/**
 * A synthetic phone photo of an ink drawing: warm off-white paper, lit unevenly
 * (darker toward the bottom-right corner, as under a phone's shadow), a little
 * grain, and dark grey ink lines with soft edges.
 */
export function inkOnPaper(): ImageData {
  const data = new Uint8ClampedArray(W * H * 4);
  let seed = 7;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 - 0.5;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const shade = 232 - 45 * ((x / W) * 0.5 + (y / H) * 0.5) ** 2;
      const paper = [shade + 4, shade, shade - 12];
      const ink = [52, 50, 58];
      // Soft edge: fully ink 1 px inside the line, fully paper 1 px outside.
      const t = Math.max(0, Math.min(1, (inkDistance(x, y) + 1) / 2));
      const n = noise() * 10;
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(ink[c] + (paper[c] - ink[c]) * t + n);
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, W, H);
}

const INK: ImageRef = { id: "ink", name: "ink", width: W, height: H };

/**
 * Levels then threshold on the ink photo should give pure black ink on pure white
 * paper: every pixel well inside a line is 0, every pixel well clear of one is 255.
 * Returns a description of what's wrong, or null.
 */
function cleanInk(image: RGBAImage): string | null {
  let inkWrong = 0;
  let paperWrong = 0;
  let grey = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = inkDistance(x, y);
      const i = (y * W + x) * 4;
      const v = [image.data[i], image.data[i + 1], image.data[i + 2]];
      if (d < -1.5 && v.some((c) => c !== 0)) inkWrong++;
      if (d > 2.5 && v.some((c) => c !== 255)) paperWrong++;
      if (v.some((c) => c !== 0 && c !== 255)) grey++;
    }
  }
  const edges = (grey / (W * H)) * 100;
  if (inkWrong || paperWrong || edges > 5) {
    return `${inkWrong} ink pixels not black, ${paperWrong} paper pixels not white, ${edges.toFixed(1)}% grey`;
  }
  return null;
}

/** Cleaning up a photographed ink drawing: levels alone, then with a soft threshold. */
export function inkCases(
  renderer: Renderer,
): { name: string; doc: Document; check?: (image: RGBAImage) => string | null }[] {
  renderer.addSource(INK.id, inkOnPaper());
  const base = documentFromImage(INK);
  const opOf = (doc: Document, id: string) => doc.root.children[0].ops.find((o) => o.opId === id)!.uid;
  const set = (doc: Document, id: string, params: Record<string, number>) =>
    Object.entries(params).reduce((d, [k, v]) => setParam(d, opOf(d, id), k, v), doc);

  const levels = set(base, "levels", { in_black: 75, in_white: 175 });
  const threshold = set(levels, "threshold", { level: 128, softness: 6 });
  return [
    { name: "ink-photo", doc: base },
    { name: "ink-levels", doc: levels },
    { name: "ink-levels-threshold", doc: threshold, check: cleanInk },
  ];
}
