import { useImage, useOps } from "./scene";
import type { OpInstance } from "../doc/document";
import { createOpInstance } from "../doc/document";
import {
  apply,
  constrainAspect,
  cropOutput,
  fitCrop,
  fitsInside,
  frameOf,
  frameToSource,
  largestCentered,
  moveCrop,
  normalizeGeometry,
  resizeCrop,
  rotateGeometry,
  roundCrop,
  type Geometry,
  type Rect,
} from "../doc/geometry";
import { exportSize } from "../app/exportSize";
import { downsampleTaps, type Renderer, type RGBAImage } from "../render/Renderer";

/**
 * Crop and rotation tests. There's no unit-test runner, so the pure geometry
 * assertions run inside the golden suite, alongside GPU checks and golden cases.
 */

export interface GeometryCase {
  name: string;
  ops: OpInstance[];
  geometry: Geometry;
  /** Export size, if resized. */
  size?: { width: number; height: number };
}

/** Golden cases on the fixture (width × height). */
export function geometryCases(width: number, height: number): GeometryCase[] {
  const brightness = createOpInstance("brightness");
  const norm = (g: Geometry) => normalizeGeometry(g, width, height);
  return [
    { name: "geometry-rotate90", ops: [], geometry: norm({ quarterTurns: 1, straighten: 0, crop: null }) },
    {
      name: "geometry-crop-rotate",
      // Ops run on the full source first; the crop and turn come after.
      ops: [{ ...brightness, params: { amount: 40 } }],
      geometry: norm({ quarterTurns: 3, straighten: 0, crop: { x: 24, y: 40, width: 120, height: 100 } }),
    },
    { name: "geometry-straighten", ops: [], geometry: norm({ quarterTurns: 0, straighten: 10, crop: null }) },
    {
      // Turned, then exported with its long edge at 100 px (box-filtered down from 256).
      name: "geometry-resize",
      ops: [],
      geometry: norm({ quarterTurns: 1, straighten: 0, crop: null }),
      size: exportSize({ mode: "longEdge", longEdge: 100 }, { width: height, height: width }),
    },
  ];
}

/**
 * GPU check: shrinking by exactly 4× must average each 4×4 block in linear light
 * (a box filter), not take one bilinear tap per pixel. Uses its own image of thin
 * lines (one tap per pixel would miss them entirely), so it replaces the
 * renderer's image: set the fixture again afterwards.
 */
export async function checkBoxDownsample(renderer: Renderer): Promise<string[]> {
  const W = 64;
  const H = 48;
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      pixels[i] = x % 4 === 0 ? 255 : 0; // red: one column in four
      pixels[i + 1] = y % 4 === 1 ? 255 : 0; // green: one row in four
      pixels[i + 2] = Math.round((x / (W - 1)) * 255); // blue: smooth ramp
      pixels[i + 3] = 255;
    }
  }
  const bitmap = await createImageBitmap(new ImageData(pixels, W, H), { premultiplyAlpha: "none" });
  useImage(renderer, bitmap);
  useOps(renderer, []);
  const source = await renderer.exportRGBA();
  const k = 4;
  const img = await renderer.exportRGBA({ width: W / k, height: H / k });
  const fixture = source;
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const enc = (l: number) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
  let worst = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < k; j++) {
          for (let i = 0; i < k; i++) sum += lin(fixture.data[((y * k + j) * W + x * k + i) * 4 + c]);
        }
        const expected = enc(sum / (k * k));
        worst = Math.max(worst, Math.abs(img.data[(y * img.width + x) * 4 + c] - expected));
      }
    }
  }
  return worst > 2 ? [`4× downsample differs from a 4×4 box average by up to ${worst}/255`] : [];
}

/** Pure geometry assertions. Returns failure messages. */
export function checkGeometry(): string[] {
  const fails: string[] = [];
  const expect = (ok: boolean, what: string) => ok || fails.push(what);
  const W = 4032;
  const H = 3024;

  // Quarter turns map frame corners to the right source corners.
  const corner = (qt: number) => apply(frameToSource({ quarterTurns: qt, straighten: 0, crop: null }, W, H), { x: 0, y: 0 });
  const eq = (p: { x: number; y: number }, x: number, y: number) => p.x === x && p.y === y;
  expect(eq(corner(0), 0, 0), "qt0: frame top-left is source top-left");
  expect(eq(corner(1), 0, H), "qt1 (clockwise): frame top-left is source bottom-left");
  expect(eq(corner(2), W, H), "qt2: frame top-left is source bottom-right");
  expect(eq(corner(3), W, 0), "qt3: frame top-left is source top-right");

  // Four clockwise turns, or a turn there and back, are the identity; the crop follows.
  const g0: Geometry = { quarterTurns: 0, straighten: 0, crop: { x: 100, y: 200, width: 1500, height: 900 } };
  let g = g0;
  for (let i = 0; i < 4; i++) g = rotateGeometry(g, 1, W, H);
  expect(JSON.stringify(g) === JSON.stringify(g0), "four clockwise turns are the identity");
  const there = rotateGeometry(g0, 1, W, H);
  expect(JSON.stringify(rotateGeometry(there, -1, W, H)) === JSON.stringify(g0), "turn and back is the identity");
  expect(
    JSON.stringify(there.crop) === JSON.stringify({ x: H - 200 - 900, y: 100, width: 900, height: 1500 }),
    "clockwise turn moves the crop with the image",
  );

  // The output transform turns the crop with the image: the crop's source pixels are unchanged.
  const srcRect = (geo: Geometry) => {
    const o = cropOutput(geo, W, H);
    const a = apply(o.toSource, { x: 0, y: 0 });
    const b = apply(o.toSource, { x: o.width, y: o.height });
    return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)].join(",");
  };
  expect(srcRect(g0) === srcRect(there), "a turned crop covers the same source pixels");

  for (const deg of [-45, -30, -7.5, 0.3, 3, 12, 45]) {
    const f = frameOf({ quarterTurns: 0, straighten: deg, crop: null }, W, H);
    const big = largestCentered(1, f);
    expect(fitsInside(big, f), `largest square fits at ${deg}°`);
    expect(!fitsInside({ ...big, width: big.width * 1.01, height: big.height * 1.01 }, f), `largest square is tight at ${deg}°`);
    const fitted = fitCrop({ x: 0, y: 0, width: W, height: H }, f);
    expect(fitsInside(fitted, f), `full crop refits at ${deg}°`);
    expect(Math.abs(fitted.width / fitted.height - W / H) < 1e-9, `refit keeps the aspect at ${deg}°`);
    const moved = moveCrop(fitted, 5000, -5000, f);
    expect(fitsInside(moved, f), `moved crop stays inside at ${deg}°`);
    const sq = resizeCrop(big, { hx: 1, hy: 1 }, { x: 1e5, y: 1e5 }, 1, f);
    expect(fitsInside(sq, f) && Math.abs(sq.width - sq.height) < 1e-9, `square resize stays square and inside at ${deg}°`);
    const free = resizeCrop(fitted, { hx: -1, hy: 0 }, { x: -1e5, y: 0 }, null, f);
    expect(fitsInside(free, f) && free.width >= fitted.width, `edge drag grows but stays inside at ${deg}°`);
    const rounded = roundCrop(sq, f);
    expect(rounded.width === rounded.height, `rounding keeps a square square at ${deg}°`);
    expect(fitsInside(rounded, f, 0.5), `rounded crop is inside at ${deg}°`);
  }

  // Unstraightened: dragging a corner past the image clamps to its edge.
  const f0 = frameOf({ quarterTurns: 0, straighten: 0, crop: null }, W, H);
  const r = resizeCrop({ x: 10, y: 10, width: 100, height: 100 }, { hx: 1, hy: 1 }, { x: 9999, y: 500 }, null, f0);
  expect(Math.abs(r.x + r.width - W) < 1e-3 && Math.abs(r.y + r.height - 500) < 1e-9, "free corner drag clamps one side only");
  expect(
    JSON.stringify(constrainAspect({ x: 0, y: 0, width: W, height: H }, 1)) ===
      JSON.stringify({ x: (W - H) / 2, y: 0, width: H, height: H }),
    "square from a landscape photo is the centred full-height square",
  );
  // Export sizes.
  const same = (a: { width: number; height: number }, w: number, h: number) => a.width === w && a.height === h;
  expect(same(exportSize({ mode: "longEdge", longEdge: 3000 }, { width: W, height: H }), 3000, 2250), "long edge, landscape");
  expect(same(exportSize({ mode: "longEdge", longEdge: 3000 }, { width: H, height: W }), 2250, 3000), "long edge, portrait");
  expect(same(exportSize({ mode: "exact", width: 3000 }, { width: 3024, height: 3024 }), 3000, 3000), "exact keeps a square square");
  expect(same(exportSize({ mode: "original" }, { width: 3024, height: 3024 }), 3024, 3024), "original size");
  const t1 = downsampleTaps(8064 / 3000, 13);
  const t2 = downsampleTaps(40, 13);
  expect(t1.taps === 3 && t1.level === 0, "2.7× shrink: 3×3 taps from full size");
  expect(t2.level === 3 && t2.taps === 5, "40× shrink: 5×5 taps from mip 3");
  expect(downsampleTaps(1, 13).taps === 1, "1:1 export is one tap");

  expect(normalizeGeometry({ quarterTurns: 0, straighten: 0, crop: { x: 0, y: 0, width: W, height: H } }, W, H).crop === null, "a whole-image crop normalises to no crop");
  return fails;
}

/**
 * GPU check: without straightening, every quarter turn with a crop must copy the
 * fixture's pixels exactly (no blur, no half-pixel shift). `fixture` is the
 * untransformed export.
 */
export async function checkExactTurns(renderer: Renderer, fixture: RGBAImage): Promise<string[]> {
  const fails: string[] = [];
  const { width: W, height: H } = fixture;
  for (let qt = 0; qt < 4; qt++) {
    const crop: Rect = { x: 13, y: 7, width: 101, height: 67 };
    const g = normalizeGeometry({ quarterTurns: qt, straighten: 0, crop }, W, H);
    const out = cropOutput(g, W, H);
    renderer.setOutput(out);
    const img = await renderer.exportRGBA();
    if (img.width !== crop.width || img.height !== crop.height) {
      fails.push(`turn ${qt}: output is ${img.width}×${img.height}, expected ${crop.width}×${crop.height}`);
      continue;
    }
    let bad = 0;
    for (let v = 0; v < img.height; v++) {
      for (let u = 0; u < img.width; u++) {
        const s = apply(out.toSource, { x: u + 0.5, y: v + 0.5 });
        const si = (Math.floor(s.y) * W + Math.floor(s.x)) * 4;
        const oi = (v * img.width + u) * 4;
        for (let c = 0; c < 4; c++) if (img.data[oi + c] !== fixture.data[si + c]) bad++;
      }
    }
    if (bad) fails.push(`turn ${qt}: ${bad} channel values differ from the fixture's pixels`);
  }
  // Leave the renderer as it was found.
  renderer.setOutput(cropOutput({ quarterTurns: 0, straighten: 0, crop: null }, W, H));
  return fails;
}
