import {
  addLayer,
  allLayers,
  deleteLayers,
  documentFromImage,
  duplicateLayers,
  findLayer,
  groupLayers,
  imageLayer,
  rotate90,
  ROOT_ID,
  setCrop,
  setLayerProps,
  setParam,
  setStraighten,
  textLayer,
  translateLayers,
  type ImageLayer,
  type TextLayer,
  type TextStyle,
} from "../doc/document";
import { editor } from "../app/editor";
import { isDirty } from "../app/project";
import { exportSize } from "../app/exportSize";
import { apply, cropOutput, frameOf } from "../doc/geometry";
import { docStore } from "../doc/store";
import { decodeImage, fileName, log, readFile, writeImage } from "../io/files";
import { IDENTITY_CURVES } from "../ops/spline";
import type { Renderer, RGBAImage } from "../render/Renderer";
import { moveToolSteps } from "./moveSelftest";
import { textMoveSteps } from "./textMoveSelftest";
import { multiSelectSteps } from "./multiSelectSelftest";
import { effectsSteps } from "./effectsSelftest";
import { glowsSteps } from "./glowsSelftest";
import { outlineSteps } from "./outlineSelftest";
import { overlaySteps } from "./overlaySelftest";
import { openFontSteps } from "./openFontsSelftest";
import { paintSteps } from "./paintSelftest";
import { brushSteps } from "./brushSelftest";
import { stabilizerSteps } from "./stabilizerSelftest";
import { undoFlashSteps } from "./undoFlashSelftest";
import { levelsSteps } from "./levelsSelftest";
import { cutoutSteps } from "./cutoutSelftest";
import { selectionSteps } from "./selectionSelftest";
import { clipboardSteps } from "./clipboardSelftest";
import { linkedMaskSteps } from "./linkedMaskSelftest";
import { textSession } from "../app/textEditing";
import { editTextLayer, layoutText, textRasterSize, transformAt } from "../app/textRaster";
import { canvasDraws, canvasFontsSettled, canvasFontStatus, loadFontFamilies, nearestFace } from "../app/fonts";
import { getTool } from "../tools/registry";

/**
 * Scripted end-to-end check on a real photo:
 *
 *   IMGLAB_SELFTEST_IN=photo.heic IMGLAB_SELFTEST_OUT=out.png npm run tauri dev
 *
 * Loads the image, simulates a slider drag, applies fixed adjustments, exports,
 * and logs timings to the terminal. Look at the output image afterwards.
 */
export async function runSelfTest(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const ms = (t0: number) => `${(performance.now() - t0).toFixed(0)}ms`;
  log(`selftest: GPU = ${renderer.adapterInfo}, max texture = ${renderer.device.limits.maxTextureDimension2D}`);

  let t0 = performance.now();
  const bitmap = await decodeImage(input);
  log(`selftest: decoded ${fileName(input)} ${bitmap.width}×${bitmap.height} in ${ms(t0)}`);

  t0 = performance.now();
  renderer.clearSources();
  renderer.addSource("selftest", bitmap);
  docStore.reset(documentFromImage({ id: "selftest", name: fileName(input), width: bitmap.width, height: bitmap.height }));
  const firstMs = await renderer.flush();
  log(`selftest: upload + first render ${ms(t0)} (render ${firstMs.toFixed(0)}ms)`);

  // Untouched ops are skipped, so a fresh document runs no op passes. A curve that
  // is back to identity (a new but equal object) must be skipped too.
  // The photo layer's adjustments (the editor syncs every document change to the renderer).
  const photo = () => docStore.get().root.children[0] as ImageLayer;
  const op = (id: string) => photo().ops.find((o) => o.opId === id)!.uid;
  const passesFor = async () => {
    await renderer.flush();
    return renderer.lastOpPasses;
  };
  const untouched = await passesFor();
  docStore.update((d) => setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master: [...IDENTITY_CURVES.master] }));
  const identityCurve = await passesFor();
  docStore.update((d) =>
    setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master: [{ x: 0, y: 0.1 }, { x: 1, y: 1 }] }),
  );
  const editedCurve = await passesFor();
  docStore.update((d) => setParam(d, op("curves"), "curves", IDENTITY_CURVES));
  log(
    `selftest: op passes run: untouched document ${untouched}, identity curve ${identityCurve}, ` +
      `edited curve ${editedCurve}`,
  );
  if (untouched !== 0 || identityCurve !== 0 || editedCurve !== 1) {
    log("selftest: FAIL untouched ops should be skipped and edited ones run");
    return false;
  }

  // Simulate dragging a control: one full evaluation per step.
  const drag = async (label: string, step: (i: number) => void) => {
    const times: number[] = [];
    for (let i = 0; i <= 30; i++) {
      step(i);
        times.push(await renderer.flush());
    }
    times.sort((a, b) => a - b);
    log(
      `selftest: ${label}, full re-render per step: median ${times[15].toFixed(1)}ms, ` +
        `worst ${times[times.length - 1].toFixed(1)}ms`,
    );
  };
  // Each simulated drag is one undo group, like a real slider drag.
  const slide = (opId: string, key: string, value: (i: number) => number) => (i: number) => {
    docStore.update((d) => setParam(d, op(opId), key, value(i)), { group: `selftest:${opId}:${key}` });
    if (i === 30) docStore.endGroup();
  };

  // Only the dragged op is active in these (the others are at defaults and skipped).
  await drag("slider drag (saturation 0→60)", slide("saturation", "amount", (i) => i * 2));
  // Re-bakes the curve lookup table every step.
  await drag("curve drag", (i) => {
    const master = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 + i * 0.005 }, { x: 1, y: 1 }];
    docStore.update((d) => setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master }));
  });
  await drag("blur drag (radius 0→15)", slide("blur", "radius", (i) => i * 0.5));
  await drag("blur drag (radius 50→200)", slide("blur", "radius", (i) => 50 + i * 5));

  // Then every adjustment active, as in a real edit, and drag the blur again.
  let doc = docStore.get();
  for (const [opId, key, v] of [
    ["exposure", "stops", 0.3],
    ["brightness", "amount", 10],
    ["contrast", "amount", 25],
    ["shadows-highlights", "shadows", 30],
    ["shadows-highlights", "highlights", -30],
    ["white-balance", "temperature", 20],
  ] as const) {
    doc = setParam(doc, op(opId), key, v);
  }
  docStore.update(() => doc);
  await drag("blur drag, all adjustments on (radius 50→200)", slide("blur", "radius", (i) => 50 + i * 5));

  // Layers: a half-size, rotated copy on top (Multiply, 60%), then drag the photo's
  // slider underneath. Every step recomposites the canvas.
  const copy = {
    ...imageLayer(photo().source, docStore.get().canvas!),
    name: "copy",
    opacity: 0.6,
    blend: "multiply",
  };
  copy.transform = { ...copy.transform, scaleX: 0.5, scaleY: 0.5, rotation: 15 };
  docStore.update((d) => addLayer(d, copy));
  await drag("slider drag under a composited layer (saturation)", slide("saturation", "amount", (i) => i * 2));
  log(`selftest: composites per evaluation with two layers: ${renderer.lastComposites}`);
  if (renderer.lastComposites !== 2) {
    log("selftest: FAIL expected two composites with a layer on top");
    return false;
  }
  docStore.update((d) => deleteLayers(d, [copy.id]));

  // Export with a medium blur, to check the downsampled path on a real photo.
  docStore.update((d) => setParam(d, op("blur"), "radius", 40));

  // Turn clockwise, straighten a little, and crop a centred 3000×3000 square cover.
  docStore.update((d) => {
    const turned = rotate90(d, 1);
    const { fw, fh } = frameOf(turned.geometry, bitmap.width, bitmap.height);
    const side = Math.min(3000, fw, fh);
    const square = { x: (fw - side) / 2, y: (fh - side) / 2, width: side, height: side };
    return setStraighten(setCrop(turned, square), 2);
  });
  const { canvas, geometry } = docStore.get();
  renderer.setOutput(cropOutput(geometry, canvas!.width, canvas!.height));
  // Straightening shrinks the crop if the square no longer fits (on small images).
  const expected = geometry.crop!.width;
  log(`selftest: geometry ${JSON.stringify(geometry)}`);

  t0 = performance.now();
  const image = await renderer.exportRGBA();
  log(`selftest: GPU export readback ${ms(t0)} (${image.width}×${image.height})`);
  if (image.width !== expected || image.height !== expected) {
    log(`selftest: FAIL expected a ${expected}×${expected} export, got ${image.width}×${image.height}`);
    return false;
  }
  // Resized export: long edge 1500, box-filtered down from the 3000 px crop.
  t0 = performance.now();
  const small = await renderer.exportRGBA(exportSize({ mode: "longEdge", longEdge: 1500 }, image));
  log(`selftest: resized export readback ${ms(t0)} (${small.width}×${small.height})`);
  if (small.width !== Math.min(1500, expected) || small.height !== Math.min(1500, expected)) {
    log(`selftest: FAIL resized export is ${small.width}×${small.height}`);
    return false;
  }

  t0 = performance.now();
  await writeImage(output, image);
  log(`selftest: encode + write ${ms(t0)} → ${output}`);

  // Undo: a whole grouped drag reverts in one step, and redo restores it.
  const saturation = () => photo().ops.find((o) => o.opId === "saturation")!.params.amount;
  const beforeDrag = saturation();
  for (let i = 0; i <= 30; i++) slide("saturation", "amount", (n) => n)(i);
  const afterDrag = saturation();
  docStore.undo();
  const undone = saturation();
  docStore.redo();
  const redone = saturation();
  docStore.undo(); // back to the exported state
  if (beforeDrag !== 60 || afterDrag !== 30 || undone !== 60 || redone !== 30) {
    log(`selftest: FAIL undo grouping (before ${beforeDrag}, after ${afterDrag}, undone ${undone}, redone ${redone})`);
    return false;
  }

  // While compare (hold \) is on, export must still be the edited image.
  renderer.setShowOriginal(true);
  await renderer.flush();
  const whileHeld = await renderer.exportRGBA();
  const stillHeld = renderer.showingOriginal;
  renderer.setShowOriginal(false);
  if (!sameBytes(whileHeld.data, image.data) || !stillHeld) {
    log(
      `selftest: FAIL export while showing original (same pixels ${sameBytes(whileHeld.data, image.data)}, ` +
        `still held ${stillHeld})`,
    );
    return false;
  }
  log("selftest: undo grouping OK; export while showing original is the edited image");

  // Placing (what dropping a photo on an open document does): a new layer on top,
  // removed again by one undo.
  const layerCount = () => docStore.get().root.children.length;
  const before = layerCount();
  await editor.placePaths([input]);
  const afterPlace = layerCount();
  docStore.undo();
  if (afterPlace !== before + 1 || layerCount() !== before) {
    log(`selftest: FAIL placing (layers before ${before}, after place ${afterPlace}, after undo ${layerCount()})`);
    return false;
  }

  // On a new blank cover, a bigger photo is scaled down to fit, centred; the rest stays transparent.
  editor.newCanvas(3000, 3000);
  await editor.placePaths([input]);
  const placed = docStore.get().root.children[0] as ImageLayer;
  const fit = Math.min(1, 3000 / bitmap.width, 3000 / bitmap.height);
  const cover = await renderer.exportRGBA();
  const alphaAt = (x: number, y: number) => cover.data[(y * cover.width + x) * 4 + 3];
  const wide = bitmap.width > bitmap.height;
  const outside = wide ? alphaAt(1500, 2) : alphaAt(2, 1500);
  log(
    `selftest: placed on a blank 3000×3000 cover at scale ${placed.transform.scaleX.toFixed(4)}, ` +
      `alpha outside ${outside}, centre ${alphaAt(1500, 1500)}`,
  );
  if (Math.abs(placed.transform.scaleX - fit) > 1e-9 || cover.width !== 3000 || alphaAt(1500, 1500) !== 255) {
    log("selftest: FAIL placing on a blank canvas");
    return false;
  }
  if (bitmap.width !== bitmap.height && outside !== 0) {
    log("selftest: FAIL the uncovered part of the canvas should be transparent");
    return false;
  }
  log("selftest: placing OK");

  if (!(await checkText(renderer, cover, output))) return false;

  // Eyedropper readback: on the cover turned a quarter and cropped to whole
  // pixels, export copies canvas pixels exactly, so reading back the canvas pixel
  // under an output pixel (mapped the way the eyedropper maps it) must give the
  // exported bytes.
  docStore.update((d) => {
    const turned = rotate90(d, 1);
    return setCrop(turned, { x: 211, y: 157, width: 2400, height: 2500 });
  });
  {
    const { canvas: c, geometry: g } = docStore.get();
    renderer.setOutput(cropOutput(g, c!.width, c!.height));
  }
  const cropped = await renderer.exportRGBA();
  const toCanvas = renderer.outputTransform.toSource;
  const mismatches: string[] = [];
  for (const fx of [0.1, 0.5, 0.9]) {
    for (const fy of [0.1, 0.5, 0.9]) {
      const u = Math.floor(cropped.width * fx);
      const v = Math.floor(cropped.height * fy);
      const p = apply(toCanvas, { x: u + 0.5, y: v + 0.5 });
      const got = await renderer.readPixel(p.x, p.y);
      const i = (v * cropped.width + u) * 4;
      const want = [...cropped.data.subarray(i, i + 4)];
      if (!got || got.some((x, k) => x !== want[k])) {
        mismatches.push(`output (${u}, ${v}) → canvas (${p.x.toFixed(1)}, ${p.y.toFixed(1)}): read ${got}, exported ${want}`);
      }
    }
  }
  const offCanvas = await renderer.readPixel(-1, 10);
  const times: number[] = [];
  for (let i = 0; i < 21; i++) {
    t0 = performance.now();
    await renderer.readPixel(1000 + i, 1500, i % 2 ? 0 : 1);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  log(
    `selftest: eyedropper readback on a turned, cropped 3000×3000 cover: 9 points, ${mismatches.length} mismatches; ` +
      `readback median ${times[10].toFixed(1)}ms, worst ${times[20].toFixed(1)}ms`,
  );
  if (mismatches.length || offCanvas !== null) {
    for (const m of mismatches) log(`selftest: FAIL eyedropper ${m}`);
    if (offCanvas !== null) log(`selftest: FAIL eyedropper read ${offCanvas} outside the canvas`);
    return false;
  }
  if (!(await eyedropperHover(renderer))) return false;

  // Effects end in a project of their own; the steps after this start their own documents.
  if (!(await effectsSteps(renderer, output))) return false;
  if (!(await glowsSteps(renderer, output))) return false;
  if (!(await outlineSteps(renderer, output))) return false;
  if (!(await overlaySteps(renderer, output))) return false;
  // The move tool's steps and the round trip each start their own document.
  if (!(await moveToolSteps(renderer, input, output))) return false;
  if (!(await textMoveSteps(renderer, output))) return false;
  if (!(await multiSelectSteps(renderer, input, output))) return false;
  if (!(await projectRoundTrip(renderer, input, output))) return false;
  if (!(await paintSteps(renderer, input, output))) return false;
  if (!(await brushSteps(renderer, input, output))) return false;
  if (!(await stabilizerSteps(renderer, input, output))) return false;
  if (!(await undoFlashSteps(renderer, input))) return false;
  if (!(await levelsSteps(renderer, input, output))) return false;
  if (!(await cutoutSteps(renderer, input, output))) return false;
  if (!(await selectionSteps(renderer, input, output))) return false;
  if (!(await clipboardSteps(renderer, input, output))) return false;
  if (!(await linkedMaskSteps(renderer, output))) return false;
  if (!(await openFontSteps(renderer, output))) return false;
  log("selftest: PASS");
  return true;
}

/**
 * Save a layered project next to the output, open it again, and check that it
 * exports exactly the same pixels. Uses the non-asking save/open paths, so no
 * dialog ever appears.
 */
async function projectRoundTrip(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const ms = (t0: number) => `${(performance.now() - t0).toFixed(0)}ms`;
  await editor.openPath(input);
  await editor.placePaths([input]);
  const [base, top] = docStore.get().root.children;
  const opUid = (layerId: string, opId: string) =>
    findLayer(docStore.get().root, layerId)!.ops.find((o) => o.opId === opId)!.uid;
  docStore.update((d) => setParam(d, opUid(base.id, "saturation"), "amount", -60));
  docStore.update((d) => setParam(d, opUid(top.id, "exposure"), "stops", 0.7));
  docStore.update((d) => setLayerProps(d, top.id, { opacity: 0.6, blend: "multiply" }));
  const { doc: grouped, groupId } = groupLayers(docStore.get(), [top.id]);
  docStore.update(() => grouped);
  docStore.update((d) => setParam(d, opUid(groupId!, "contrast"), "amount", 30));
  // A duplicate (⌘J) shares its original's source, so the file stores those bytes once.
  docStore.update((d) => {
    const { doc, ids } = duplicateLayers(d, [top.id]);
    return translateLayers(setLayerProps(doc, ids[0], { opacity: 0.4 }), ids, 0, d.canvas!.height * 0.1);
  });
  docStore.update((d) => setParam(d, opUid(ROOT_ID, "curves"), "curves", {
    ...IDENTITY_CURVES,
    master: [{ x: 0, y: 0.05 }, { x: 0.5, y: 0.55 }, { x: 1, y: 1 }],
  }));
  docStore.update((d) => {
    const { width, height } = d.canvas!;
    return setCrop(d, { x: width * 0.1, y: height * 0.15, width: width * 0.7, height: height * 0.6 });
  });
  // A gradient text layer: saved as plain data, its raster made again on open.
  const titleStyle: TextStyle = {
    text: "red cedar",
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: true,
    fontSize: 200,
    tracking: 300,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "gradient", from: "#ffd23f", to: "#c0103a", angle: 30 },
  };
  const title = textLayer(titleStyle, 0, 0);
  const canvasSize = docStore.get().canvas!;
  title.transform = transformAt(titleStyle, { x: canvasSize.width / 2, y: canvasSize.height * 0.45 }, 0);
  docStore.update((d) => addLayer(d, title));
  const dirtyBeforeSave = isDirty();
  const before = await renderer.exportRGBA();

  // Next to the exported image, with the same name: out.jpg → out.imglab.
  const path = output.replace(/(\.[^./]*)?$/, ".imglab");
  let t0 = performance.now();
  const saved = await editor.saveTo(path);
  log(`selftest: saved project in ${ms(t0)} → ${path}`);
  const dirtyAfterSave = isDirty();
  const savedDoc = docStore.get();

  // Something else in between, so the open really replaces it.
  editor.newCanvas(100, 100);
  t0 = performance.now();
  const opened = await editor.openProject(path);
  log(`selftest: opened project in ${ms(t0)}`);
  const after = await renderer.exportRGBA();
  const projectBytes = (await readFile(path)).length;
  const sourceBytes = (await readFile(input)).length;
  log(
    `selftest: project ${(projectBytes / 1e6).toFixed(2)} MB (one source image ${(sourceBytes / 1e6).toFixed(2)} MB, ` +
      `placed twice), export ${after.width}×${after.height}`,
  );
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(savedDoc);
  const identical = before.width === after.width && before.height === after.height && sameBytes(before.data, after.data);
  // New layers after opening never reuse an id from the file.
  await editor.placePaths([input]);
  const ids = allLayers(docStore.get().root).flatMap((l) => [l.id, ...l.ops.map((o) => o.uid)]);
  const uniqueIds = new Set(ids).size === ids.length;
  const dirtyAfterEdit = isDirty();
  docStore.undo();
  const cleanAfterUndo = !isDirty();
  if (
    !saved ||
    !opened ||
    !sameDoc ||
    !identical ||
    !uniqueIds ||
    !dirtyBeforeSave ||
    dirtyAfterSave ||
    !dirtyAfterEdit ||
    !cleanAfterUndo
  ) {
    log(
      `selftest: FAIL project round trip (saved ${saved}, opened ${opened}, same document ${sameDoc}, ` +
        `identical pixels ${identical}, unique ids ${uniqueIds}, dirty before save ${dirtyBeforeSave}, ` +
        `after save ${dirtyAfterSave}, after edit ${dirtyAfterEdit}, clean after undo ${cleanAfterUndo})`,
    );
    return false;
  }
  log("selftest: project round trip OK (identical pixels after save and open)");
  return true;
}

/**
 * Hovering with the eyedropper, through the real pointer routing: a synthetic
 * pointer move over the canvas must show the loupe with the colour under it
 * (checked against a direct readback), and leaving the canvas must hide it.
 */
async function eyedropperHover(renderer: Renderer): Promise<boolean> {
  const frames = (n: number) =>
    new Promise<void>((done) => {
      // A frame, or 100 ms if frames are paused (WebKit stops them while the window is hidden).
      const step = (k: number) => (k ? void nextFrame().then(() => step(k - 1)) : done());
      step(n);
    });
  editor.activeTool.set("eyedropper");
  await frames(2);
  const wrap = document.querySelector(".canvas-wrap")!;
  const rect = wrap.getBoundingClientRect();
  const at = { clientX: rect.left + rect.width * 0.4, clientY: rect.top + rect.height * 0.6 };
  document.elementFromPoint(at.clientX, at.clientY)!.dispatchEvent(
    new PointerEvent("pointermove", { ...at, bubbles: true, pointerId: 1, pointerType: "mouse" }),
  );
  const p = apply(renderer.outputTransform.toSource, editor.clientToImage(at.clientX, at.clientY));
  const c = await renderer.readPixel(p.x, p.y);
  const want = c ? "#" + [c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, "0")).join("") : "None";
  // The loupe reads back one colour at a time, so when the GPU is busy (other test
  // runs in parallel) it can take many frames: wait for it rather than a fixed count.
  const hex = () => document.querySelector(".eyedropper-loupe .hex")?.textContent ?? null;
  const deadline = performance.now() + 3000;
  while (hex() !== want && performance.now() < deadline) await frames(1);
  const shown = hex();
  wrap.dispatchEvent(new PointerEvent("pointerout", { ...at, bubbles: true, relatedTarget: null }));
  await frames(2);
  const afterLeave = document.querySelector(".eyedropper-loupe");
  editor.activeTool.set("hand");
  log(`selftest: eyedropper hover shows ${shown} (readback ${want}), hidden after leaving: ${!afterLeave}`);
  if (shown !== want || afterLeave) {
    log("selftest: FAIL eyedropper hover loupe");
    return false;
  }
  return true;
}

/** Width of `text` as the DOM draws it (the DOM sees every installed font). */
function domWidth(font: string, text: string): number {
  const span = document.createElement("span");
  span.style.cssText = `position:absolute;white-space:pre;font:${font};font-kerning:normal`;
  span.textContent = text;
  document.body.appendChild(span);
  const w = span.getBoundingClientRect().width;
  span.remove();
  return w;
}

/**
 * Fonts: the installed faces are listed, text is drawn in the font it names (the
 * raster's layout width matches the DOM's), and a user-installed font — which
 * WebKit's canvas can't see by name — is loaded and the text redrawn in it.
 */
async function checkFonts(renderer: Renderer, output: string): Promise<boolean> {
  const families = await loadFontFamilies();
  const times = families.find((f) => f.family === "Times New Roman");
  log(
    `selftest: ${families.length} font families; Times New Roman faces: ` +
      (times?.faces.map((f) => `${f.weight}${f.italic ? "i" : ""}`).join(" ") ?? "missing"),
  );
  if (!times?.faces.some((f) => f.weight === 700 && f.italic)) {
    log("selftest: FAIL the font list should include Times New Roman Bold Italic");
    return false;
  }
  const sample = "Hamburgefonstiv dova";
  const style = (fontFamily: string, weight = 400): TextStyle => ({
    text: sample,
    fontFamily,
    fontWeight: weight,
    italic: false,
    fontSize: 120,
    tracking: 0,
    lineHeight: 1.2,
    align: "left",
    fill: { kind: "solid", color: "#ffffff" },
  });
  const matchesDom = (s: TextStyle) => {
    const canvasW = layoutText(s).boxWidth;
    const dom = domWidth(`${s.fontWeight} ${s.fontSize}px "${s.fontFamily}"`, sample);
    return { canvasW, dom, ok: Math.abs(canvasW - dom) < 1.5 };
  };
  const sys = matchesDom(style("Times New Roman"));
  log(`selftest: Times New Roman width: raster ${sys.canvasW.toFixed(1)}, DOM ${sys.dom.toFixed(1)}`);
  if (!sys.ok) {
    log("selftest: FAIL raster text width should match the DOM for a system font");
    return false;
  }

  // A font that isn't installed is reported, not silently replaced.
  canvasFontStatus("No Such Font imglab");
  await canvasFontsSettled();
  if (canvasFontStatus("No Such Font imglab") !== "unavailable") {
    log("selftest: FAIL a missing font should be reported as unavailable");
    return false;
  }

  // Families the canvas can't draw by name are the user-installed ones.
  const userFonts = families.filter((f) => f.faces.some((x) => x.path) && !canvasDraws(f.family));
  log(
    `selftest: ${userFonts.length} families the canvas can't draw by name (user-installed or downloaded on demand)` +
      (userFonts.some((f) => f.family === "Poiret One") ? ", including Poiret One" : ""),
  );
  const user = userFonts.find((f) => f.family === "Poiret One") ?? userFonts[0];
  if (!user) {
    log("selftest: no user-installed font on this Mac; skipping the user-font check");
    return true;
  }
  const face = nearestFace(user.faces, 400, false);
  const s = { ...style(user.family, face.weight), italic: face.italic };
  // Through the document, as a real edit: the first raster may be a fallback while the font loads.
  const layer = textLayer(s, 0, 0);
  layer.transform = transformAt(s, { x: 200, y: 400 }, 0);
  docStore.update((d) => addLayer(d, layer));
  const statusAtFirst = canvasFontStatus(user.family);
  await canvasFontsSettled();
  await renderer.flush();
  const status = canvasFontStatus(user.family);
  const u = matchesDom(s);
  const fallbackW = layoutText(style("Times New Roman", face.weight)).boxWidth;
  log(
    `selftest: ${user.family} (${user.faces.map((f) => f.style).join(", ")}): status ${statusAtFirst} → ${status}; ` +
      `width raster ${u.canvasW.toFixed(1)}, DOM ${u.dom.toFixed(1)}, fallback would be ${fallbackW.toFixed(1)}`,
  );
  const exported = await renderer.exportRGBA();
  await writeImage(output.replace(/(\.[^./]+)?$/, "-user-font$1"), exported);
  docStore.undo();
  if (status !== "loaded" || !u.ok || Math.abs(u.canvasW - fallbackW) < 2 || !exported.width) {
    log(`selftest: FAIL text in the user-installed font ${user.family} isn't drawn in that font`);
    return false;
  }
  log("selftest: fonts OK");
  return true;
}

/** The next frame, or 100 ms if frames are paused (WebKit stops them while the window is hidden). */
const nextFrame = () =>
  new Promise((r) => {
    requestAnimationFrame(() => r(null));
    setTimeout(() => r(null), 100);
  });

/**
 * Text layers on the 3000×3000 cover: pixels land where the layer is, tracking
 * changes the raster's width exactly, and typing on the canvas (through the real
 * text tool and its textarea) is one undo step.
 */
async function checkText(renderer: Renderer, cover: RGBAImage, output: string): Promise<boolean> {
  const start = docStore.get();
  const style: TextStyle = {
    text: "dova",
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: false,
    fontSize: 300,
    tracking: 500,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "solid", color: "#ffffff" },
  };
  const layer = textLayer(style, 0, 0);
  layer.transform = transformAt(style, { x: 1500, y: 2400 }, 0);
  let t0 = performance.now();
  const size = textRasterSize(style);
  docStore.update((d) => addLayer(d, layer));
  const rasterMs = performance.now() - t0;
  await renderer.flush();
  t0 = performance.now();
  const withText = await renderer.exportRGBA();
  log(
    `selftest: text raster ${size.width}×${size.height} (layout + draw + upload ${rasterMs.toFixed(0)}ms), ` +
      `export ${(performance.now() - t0).toFixed(0)}ms`,
  );

  // Where the export changed must be inside the layer's raster, and cover most of the text's width.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let changed = 0;
  for (let y = 0; y < withText.height; y++) {
    for (let x = 0; x < withText.width; x++) {
      const i = (y * withText.width + x) * 4;
      if (Math.abs(withText.data[i] - cover.data[i]) + Math.abs(withText.data[i + 3] - cover.data[i + 3]) < 24) continue;
      changed++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const t = layer.transform;
  const box = { x0: t.x - size.width / 2, x1: t.x + size.width / 2, y0: t.y - size.height / 2, y1: t.y + size.height / 2 };
  log(
    `selftest: text changed ${changed} pixels in x ${minX}–${maxX}, y ${minY}–${maxY}; ` +
      `raster at x ${box.x0}–${box.x1}, y ${box.y0}–${box.y1}`,
  );
  const inside = minX >= box.x0 && maxX < box.x1 && minY >= box.y0 && maxY < box.y1;
  // "d o v a" at 300 px with 150 px tracking is well over 800 px wide, and sits above the baseline.
  if (!changed || !inside || maxX - minX < 800 || maxY > 2400 + 300 * 0.3 || minY < 2400 - 300) {
    log("selftest: FAIL text pixels are missing or in the wrong place");
    return false;
  }
  const textOut = output.replace(/(\.[^./]+)?$/, "-with-text$1");
  await writeImage(textOut, withText);
  log(`selftest: wrote ${textOut}`);

  // Tracking: 4 letters, 3 gaps. 500‰ → 800‰ of 300 px adds 3 × 90 px.
  docStore.update((d) => editTextLayer(d, layer.id, { tracking: 800 }));
  const wider = textRasterSize(findLayer(docStore.get().root, layer.id) as TextLayer);
  await renderer.flush();
  const growth = wider.width - size.width;
  log(`selftest: tracking 500→800 grew the raster ${size.width}→${wider.width} px (expected +270)`);
  if (Math.abs(growth - 270) > 2) {
    log("selftest: FAIL tracking should widen the text by exactly 3 × 90 px");
    return false;
  }
  const rewidened = await renderer.exportRGBA();
  if (sameBytes(rewidened.data, withText.data)) {
    log("selftest: FAIL the export didn't change after re-tracking (stale raster)");
    return false;
  }
  docStore.undo();

  if (!(await checkFonts(renderer, output))) return false;

  // Typing on the canvas through the text tool: click, type, Esc → one undo step.
  const tool = getTool("text");
  editor.activeTool.set("text");
  const click = async (x: number, y: number) => {
    const rect = document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
    const { zoom, cx, cy } = editor.view.get();
    const clientX = rect.left + rect.width / 2 + (x - cx) * zoom;
    const clientY = rect.top + rect.height / 2 + (y - cy) * zoom;
    tool.onPointerDown?.(new PointerEvent("pointerdown", { clientX, clientY, button: 0 }));
    await nextFrame();
    await nextFrame();
  };
  const area = () => document.querySelector<HTMLTextAreaElement>(".text-editor");
  const type = (value: string) => {
    const el = area()!;
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const escape = async () => {
    area()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextFrame();
  };
  const texts = () => allLayers(docStore.get().root).filter((l): l is TextLayer => l.kind === "text");

  const before = docStore.get();
  await click(1500, 700);
  if (!area() || document.activeElement !== area()) {
    log(`selftest: FAIL clicking with the text tool should show and focus the editor (session ${JSON.stringify(textSession.get()?.at)}, editor ${!!area()}, overlay ${!!document.querySelector(".text-overlay")}, active ${document.activeElement?.tagName})`);
    return false;
  }
  for (const v of ["e", "ec", "ech", "echo"]) type(v);
  await escape();
  const typed = texts().find((l) => l.text === "echo");
  const stillEditing = !!textSession.get();
  docStore.undo();
  const undoneInOne = docStore.get() === before;
  docStore.redo();
  log(
    `selftest: typed "${typed?.text}" (fill ${typed?.fill.kind === "solid" ? typed.fill.color : "?"}), ` +
      `one undo restores the document: ${undoneInOne}`,
  );
  if (!typed || stillEditing || !undoneInOne || !texts().some((l) => l.text === "echo")) {
    log("selftest: FAIL a typing session should add the text and undo in one step");
    return false;
  }

  // Clicking the text again edits it (no new layer); emptying it removes it on Esc.
  const count = texts().length;
  await click(typed.transform.x, typed.transform.y);
  const editingId = textSession.get()?.layerId;
  type("");
  await escape();
  log(`selftest: clicked text → editing ${editingId === typed.id ? "it" : editingId}; text layers ${count} → ${texts().length} after emptying`);
  if (editingId !== typed.id || texts().length !== count - 1) {
    log("selftest: FAIL clicking a text layer should edit it, and an emptied text should be removed");
    return false;
  }
  // A click that types nothing adds nothing.
  const quiet = docStore.get();
  await click(300, 300);
  await escape();
  if (docStore.get() !== quiet) {
    log("selftest: FAIL clicking without typing should leave the document unchanged");
    return false;
  }
  editor.activeTool.set("hand");
  // Leave the cover as it was for the checks after this one.
  docStore.update(() => start);
  log("selftest: text OK");
  return true;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
