import { editor } from "../app/editor";
import { runCommand } from "../commands/registry";
import { findLayer, type Document } from "../doc/document";
import {
  appendPaintOp,
  extendStroke,
  fillOp,
  paintOpsOf,
  rasterOp,
  removePaintOp,
  replacePaintOp,
  strokeOp,
  type PaintTarget,
  type StrokeOp,
} from "../doc/paint";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";

/**
 * Paint layers and masks on the 3000×3000 cover, through the real commands and
 * layers panel: add a paint layer (the panel's button), give it a history of 50
 * strokes, then draw one more long stroke point by point as a grouped drag and
 * time every update (the incremental cache must keep these cheap); one stroke is
 * one undo step, and undoing it is fast. Then a mask on the photo, painted
 * through the document edits plus a raster op from pixels made in the app, the
 * mask indicator and its on/off checkbox, and a project save/open with
 * identical pixels. Writes `<name>-paint.<ext>`.
 */
export async function paintSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL paint: ${msg}`);
    return false;
  };
  const frame = () =>
    new Promise((r) => {
      requestAnimationFrame(() => r(null));
      setTimeout(() => r(null), 100);
    });
  const frames = async (n: number) => {
    for (let i = 0; i < n; i++) await frame();
  };
  const stats = (times: number[]) => {
    const s = [...times].sort((a, b) => a - b);
    return { median: s[Math.floor(s.length / 2)], worst: s[s.length - 1] };
  };

  await editor.openPath(input);
  const photo = docStore.get().root.children[0];
  const { width, height } = docStore.get().canvas!;
  if (width !== 3000 || height !== 3000) log(`selftest: paint steps on a ${width}×${height} image (expected 3000×3000)`);
  await frames(2);

  // The layers panel's button adds a paint layer above the selection and selects it.
  const addButton = [...document.querySelectorAll<HTMLButtonElement>(".layers .sidebar-header button")].find((b) =>
    b.textContent?.includes("Paint layer"),
  );
  if (!addButton) return fail("no “+ Paint layer” button in the layers panel");
  addButton.click();
  await frames(2);
  const paint = docStore.get().root.children[1];
  if (paint?.kind !== "paint" || editor.selection.get()[0] !== paint.id) {
    return fail("the button should add a paint layer on top and select it");
  }
  if (!document.querySelector(".layer-row .layer-kind-paint")) return fail("the paint layer's row should show its icon");
  const target: PaintTarget = { layerId: paint.id, mask: false };

  // A history of 50 strokes, each its own undo step.
  const colours = ["#f2c94c", "#eb5757", "#2f80ed", "#27ae60", "#ffffff", "#111111"];
  for (let i = 0; i < 50; i++) {
    let s = strokeOp(
      { color: colours[i % colours.length], size: 30 + (i % 5) * 20, hardness: (i % 4) / 3, opacity: 0.5 + (i % 3) * 0.25 },
      100 + ((i * 263) % 2800),
      100 + ((i * 541) % 2800),
    );
    for (let k = 1; k < 60; k++) {
      s = extendStroke(s, s.points[0] + k * 25 * Math.cos(i), s.points[1] + k * 18 * Math.sin(i * 1.7) + Math.sin(k / 5) * 60);
    }
    docStore.update((d) => appendPaintOp(d, target, s));
  }
  let t0 = performance.now();
  await renderer.flush();
  log(
    `selftest: paint history of 50 strokes drawn from scratch in ${(performance.now() - t0).toFixed(0)}ms ` +
      `(${renderer.lastPaintPasses} paint passes, ${renderer.paintTextures} canvas-size paint textures)`,
  );

  // One long stroke, point by point, as a grouped drag: one evaluation per pointer move.
  const before = docStore.get();
  const times: number[] = [];
  let passes = 0;
  let rebuilds = 0;
  docStore.endGroup();
  let s = strokeOp({ color: "#9b51e0", size: 60, hardness: 0.6, opacity: 0.8 }, 200, 1500);
  docStore.update((d) => appendPaintOp(d, target, s), { group: "paint-stroke" });
  times.push(await renderer.flush());
  const POINTS = 300;
  for (let k = 1; k < POINTS; k++) {
    s = extendStroke(s, 200 + k * 8.7, 1500 + Math.sin(k / 12) * 700);
    docStore.update((d) => replacePaintOp(d, target, s), { group: "paint-stroke" });
    times.push(await renderer.flush());
    passes = Math.max(passes, renderer.lastPaintPasses);
    rebuilds += renderer.lastPaintRebuilds;
  }
  docStore.endGroup();
  const drag = stats(times);
  log(
    `selftest: drawing a ${POINTS}-point stroke over 50 others on ${width}×${height}, per update: ` +
      `median ${drag.median.toFixed(1)}ms, worst ${drag.worst.toFixed(1)}ms ` +
      `(at most ${passes} paint passes per update, ${rebuilds} redraws from scratch)`,
  );
  if (rebuilds) return fail("drawing the last stroke shouldn't redraw the earlier ones");

  // One stroke is one undo step; undoing it reuses the cache.
  const after = docStore.get();
  docStore.undo();
  if (docStore.get() !== before) return fail("undo should remove the whole stroke in one step");
  const undoMs = await renderer.flush();
  const undoRebuilds = renderer.lastPaintRebuilds;
  docStore.redo();
  const redoMs = await renderer.flush();
  if (docStore.get() !== after) return fail("redo should bring the stroke back");
  log(
    `selftest: undo of the stroke ${undoMs.toFixed(1)}ms (${undoRebuilds} redraws from scratch), redo ${redoMs.toFixed(1)}ms`,
  );
  if (undoRebuilds) return fail("undoing the last stroke should reuse the cache");

  // Editing an early stroke redraws all 51 from scratch: the slow path, measured.
  const first = paintOpsOf(docStore.get(), target)![0];
  docStore.update((d) => removePaintOp(d, target, first.id));
  const rebuildMs = await renderer.flush();
  log(`selftest: removing the first of 51 strokes (full redraw) ${rebuildMs.toFixed(1)}ms`);
  docStore.undo();
  await renderer.flush();

  // A mask on the photo, from the command, shown in its row.
  editor.select([photo.id]);
  await frames(2);
  runCommand("layer.add-mask");
  await frames(2);
  if (!findLayer(docStore.get().root, photo.id)?.mask) return fail("Add mask should give the photo a mask");
  const photoRow = () =>
    [...document.querySelectorAll<HTMLElement>(".layer-row")].find((r) => r.textContent?.includes(photo.name));
  if (!photoRow()?.querySelector(".layer-mask.on")) return fail("the photo's row should show its mask");

  // Paint on it through the document edits: a soft black stroke hides, then a
  // raster op from pixels made in the app (as a subject cutout will add) reveals.
  const maskTarget: PaintTarget = { layerId: photo.id, mask: true };
  const maskTimes: number[] = [];
  let m: StrokeOp = strokeOp({ color: "#000000", size: 400, hardness: 0.2 }, 300, 300);
  docStore.update((d) => appendPaintOp(d, maskTarget, m), { group: "mask-stroke" });
  for (let k = 1; k < 120; k++) {
    m = extendStroke(m, 300 + k * 20, 300 + k * 20);
    docStore.update((d) => replacePaintOp(d, maskTarget, m), { group: "mask-stroke" });
    maskTimes.push(await renderer.flush());
  }
  docStore.endGroup();
  const maskDrag = stats(maskTimes);
  log(
    `selftest: painting a mask on the photo, per update: median ${maskDrag.median.toFixed(1)}ms, worst ${maskDrag.worst.toFixed(1)}ms`,
  );
  const disc = new ImageData(800, 800);
  for (let y = 0; y < 800; y++) {
    for (let x = 0; x < 800; x++) {
      const v = Math.round(255 * Math.min(1, Math.max(0, (1 - Math.hypot(x - 400, y - 400) / 400) * 4)));
      const i = (y * 800 + x) * 4;
      disc.data[i] = disc.data[i + 1] = disc.data[i + 2] = v;
      disc.data[i + 3] = 255;
    }
  }
  const ref = await editor.addPixels(disc, "reveal");
  docStore.update((d) =>
    appendPaintOp(
      appendPaintOp(d, maskTarget, fillOp({ kind: "rect", x: 1800, y: 200, width: 1000, height: 600 }, "#000000")),
      maskTarget,
      rasterOp(ref, { x: 1500, y: 1500, scaleX: 1, scaleY: 1, rotation: 0 }),
    ),
  );

  // The on/off checkbox under the layers.
  await frames(2);
  const box = document.querySelector<HTMLInputElement>(".layer-mask-props input[type=checkbox]");
  if (!box) return fail("no mask on/off checkbox for the selected layer");
  box.click();
  await frames(2);
  const offOk = findLayer(docStore.get().root, photo.id)?.mask?.enabled === false && !!photoRow()?.querySelector(".layer-mask.off");
  document.querySelector<HTMLInputElement>(".layer-mask-props input[type=checkbox]")?.click();
  await frames(2);
  if (!offOk || !findLayer(docStore.get().root, photo.id)?.mask?.enabled) return fail("the checkbox should switch the mask off and on");

  await renderer.flush();
  const painted = await renderer.exportRGBA();
  const out = output.replace(/(\.[^./]+)?$/, "-paint$1");
  await writeImage(out, painted);
  log(`selftest: wrote ${out}`);

  // Project round trip: the paint, the mask and the raster op's source.
  const path = output.replace(/(\.[^./]*)?$/, "-paint.imglab");
  const savedDoc: Document = docStore.get();
  t0 = performance.now();
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  const saveMs = performance.now() - t0;
  editor.newCanvas(100, 100);
  t0 = performance.now();
  if (!(await editor.openProject(path))) return fail("couldn't open the project");
  const reopened = await renderer.exportRGBA();
  const openMs = performance.now() - t0;
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(savedDoc);
  const identical = sameImage(reopened, painted);
  log(
    `selftest: paint project saved in ${saveMs.toFixed(0)}ms, opened and drawn in ${openMs.toFixed(0)}ms: ` +
      `same document ${sameDoc}, identical pixels ${identical}`,
  );
  if (!sameDoc || !identical) return fail("a project save/open should keep the paint and mask, with identical pixels");
  log("selftest: paint OK");
  return true;
}

function sameImage(a: RGBAImage, b: RGBAImage): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}
