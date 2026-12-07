import { combine, invertSteps, selectionRegion } from "../app/selection";
import { addLayer, blankDocument, documentFromImage, imageLayer, paintLayer, type Document, type ImageRef } from "../doc/document";
import { appendPaintOp, fillOp, type FillRegion, type RegionStep, type ShapeRegion } from "../doc/paint";
import { regionCoverage } from "../doc/region";
import { deleteRegion, maskFromRegion } from "../doc/selectionEdits";
import { log } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";

/** A golden case, with an optional check of its own result (run by golden.ts). */
type SelectionCase = { name: string; doc: Document; check?: (image: RGBAImage) => string | null };
import { STRIPES, stripes } from "./compositeCases";

/**
 * Selections applied as fills (src/app/selection.ts, src/doc/selectionEdits.ts)
 * over the 256×192 fixture: marquee rectangle and ellipse, a self-crossing lasso,
 * subtracting, an inverted selection, Delete on a paint layer and on a photo
 * (through its mask), and a mask from a selection. Plus `selection-coverage`:
 * white through a combined region over black, checked pixel by pixel against
 * the CPU's `regionCoverage` (see `checkSelectionCoverage`).
 */

const rect = (x: number, y: number, width: number, height: number): ShapeRegion => ({ kind: "rect", x, y, width, height });
const ellipse = (x: number, y: number, width: number, height: number): ShapeRegion => ({ kind: "ellipse", x, y, width, height });

/** A five-pointed star drawn in one stroke: its outline crosses itself; nonzero fills the middle. */
function star(cx: number, cy: number, r: number): ShapeRegion {
  const points: number[] = [];
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * 4 * Math.PI) / 5;
    points.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  return { kind: "polygon", points };
}

/** A wobbly freehand-like loop, as a lasso makes. */
function blob(cx: number, cy: number, r: number, n = 90): ShapeRegion {
  const points: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = r * (1 + 0.18 * Math.sin(a * 3) + 0.07 * Math.cos(a * 7));
    points.push(cx + rr * Math.cos(a), cy + rr * 0.8 * Math.sin(a));
  }
  return { kind: "polygon", points };
}

const steps = (...parts: [RegionStep["op"], ShapeRegion?][]): readonly RegionStep[] => {
  let s: readonly RegionStep[] = [];
  for (const [op, shape] of parts) s = op === "invert" ? invertSteps(s) : combine(s, op, shape!);
  return s;
};

/** The combined region the coverage check uses: a blob plus a rect, minus an ellipse and a star, inverted, plus a small rect. */
export const COVERAGE_REGION: FillRegion = selectionRegion(
  steps(["add", blob(90, 90, 60)], ["add", rect(150.3, 30.7, 70.4, 50.2)], ["subtract", ellipse(60, 60, 50, 40)], ["subtract", star(172, 70, 45)], ["invert"], ["add", rect(40.5, 105, 40, 20.5)]),
)!;

export function selectionCases(renderer: Renderer, fixture: ImageRef): SelectionCase[] {
  renderer.addSource(STRIPES.id, stripes());
  const base = () => documentFromImage(fixture);
  const filled = (region: FillRegion, color: string, opacity = 1) => {
    const layer = paintLayer();
    return appendPaintOp(addLayer(base(), layer), { layerId: layer.id, mask: false }, fillOp(region, color, opacity));
  };
  const cases: SelectionCase[] = [];

  cases.push({ name: "paint-select-rect", doc: filled(selectionRegion(steps(["add", rect(30.5, 20.25, 120.5, 80)]))!, "#ffd23f") });
  cases.push({ name: "paint-select-ellipse", doc: filled(selectionRegion(steps(["add", ellipse(60.3, 30.6, 150, 120)]))!, "#3050ff", 0.8) });
  cases.push({
    name: "paint-select-lasso",
    doc: filled(selectionRegion(steps(["add", star(90, 96, 80)], ["add", blob(195, 100, 45)]))!, "#e02040"),
  });
  // A rectangle with an ellipse taken out, and a lasso added back across the hole.
  cases.push({
    name: "paint-select-subtract",
    doc: filled(selectionRegion(steps(["add", rect(20, 20, 216, 150)], ["subtract", ellipse(60, 40, 136, 110)], ["add", blob(128, 95, 30)]))!, "#27ae60"),
  });
  // Everything but an ellipse (⌘⇧I).
  cases.push({ name: "paint-select-inverted", doc: filled(selectionRegion(steps(["add", ellipse(50, 30, 156, 130)], ["invert"]))!, "#111111", 0.75) });

  // Delete on a paint layer (erase) and on the photo (hidden through a new mask).
  {
    const layer = paintLayer();
    let doc = appendPaintOp(addLayer(base(), layer), { layerId: layer.id, mask: false }, fillOp({ kind: "all" }, "#f2c94c"));
    doc = deleteRegion(doc, layer.id, false, selectionRegion(steps(["add", blob(128, 96, 70)], ["subtract", rect(100, 70, 56, 52)]))!);
    cases.push({ name: "paint-select-delete", doc });
  }
  {
    const doc = base();
    const id = doc.root.children[0].id;
    cases.push({ name: "mask-select-delete", doc: deleteRegion(doc, id, false, selectionRegion(steps(["add", star(128, 100, 85)]))!) });
  }

  // Mask from selection on stripes over the photo: hidden except a lasso minus a rectangle; then an ellipse added to it.
  {
    const layer = { ...imageLayer(STRIPES, base().canvas!), transform: { x: 128, y: 96, scaleX: 2.6, scaleY: 2.6, rotation: 10 } };
    let doc = addLayer(base(), layer);
    doc = maskFromRegion(doc, layer.id, selectionRegion(steps(["add", blob(100, 96, 70)], ["subtract", rect(70, 80, 60, 30)]))!);
    cases.push({ name: "mask-from-selection", doc });
    cases.push({ name: "mask-from-selection-added", doc: maskFromRegion(doc, layer.id, selectionRegion(steps(["add", ellipse(170, 40, 70, 60)]))!) });
  }

  // White through the combined region over black: each pixel's grey is its coverage.
  {
    let doc = blankDocument(fixture.width, fixture.height);
    const layer = paintLayer();
    doc = addLayer(doc, layer);
    const t = { layerId: layer.id, mask: false };
    doc = appendPaintOp(appendPaintOp(doc, t, fillOp({ kind: "all" }, "#000000")), t, fillOp(COVERAGE_REGION, "#ffffff"));
    cases.push({ name: "paint-select-coverage", doc, check: coverageProblem });
  }
  return cases;
}

/** `paint-select-coverage`'s check: the GPU within 2/255 of the CPU at every pixel. */
function coverageProblem(image: RGBAImage): string | null {
  const { worst, at } = checkSelectionCoverage(image);
  if (worst > 2) return `GPU region coverage off from the CPU's by ${worst.toFixed(1)}/255 at ${at}`;
  log(`golden: paint-select-coverage: GPU region coverage within ${worst.toFixed(1)}/255 of the CPU's`);
  return null;
}

/**
 * The GPU's coverage (`paint-select-coverage`, red channel) against the CPU's
 * `regionCoverage` at every pixel centre. Returns the largest difference in
 * 1/255 steps and where.
 */
export function checkSelectionCoverage(image: { data: Uint8Array; width: number; height: number }) {
  let worst = 0;
  let at = "";
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const want = 255 * regionCoverage(COVERAGE_REGION, x + 0.5, y + 0.5);
      const diff = Math.abs(image.data[(y * image.width + x) * 4] - want);
      if (diff > worst) {
        worst = diff;
        at = `(${x}, ${y}): GPU ${image.data[(y * image.width + x) * 4]}, CPU ${want.toFixed(1)}`;
      }
    }
  }
  return { worst, at };
}
