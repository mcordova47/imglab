import { editor } from "../app/editor";
import { runCommand } from "../commands/registry";
import {
  findLayer,
  findParent,
  groupLayers,
  rotate90,
  setCrop,
  setLayerProps,
  setTransform,
  translateLayers,
  type ImageLayer,
} from "../doc/document";
import { apply, cropOutput, frameOf, type Point } from "../doc/geometry";
import { docStore } from "../doc/store";
import { handlePoint, invert, layerAt, rotateTransform, scaleTransform } from "../doc/transform";
import { log, writeImage } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";

/**
 * The move tool's edits, driven through docStore and the commands the way the tool
 * does it, then checked on the exported pixels. Starts its own blank 3000×3000
 * cover with the photo placed on it. Writes the composition next to the
 * self-test's output as `<name>-layers.<ext>`.
 */
export async function moveToolSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL move tool: ${msg}`);
    return false;
  };
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const layer = (id: string) => findLayer(docStore.get().root, id) as ImageLayer;
  editor.newCanvas(3000, 3000);
  await editor.placePaths([input]);
  const canvas = docStore.get().canvas!;
  const baseId = docStore.get().root.children[0].id;

  editor.activeTool.set("move"); // the overlay renders throughout; a React error fails the run
  await editor.placePaths([input]);
  const id = editor.selection.get()[0];
  const { width: w, height: h } = layer(id).source;
  const t0 = performance.now();

  // Scale: drag the bottom-right corner in towards the centre (proportional), as one step.
  const startScale = layer(id).transform;
  const from = handlePoint(startScale, w, h, { hx: 1, hy: 1 });
  const to = { x: canvas.width * 0.3, y: canvas.height * 0.3 };
  for (let i = 1; i <= 20; i++) {
    const p = { x: from.x + ((to.x - from.x) * i) / 20, y: from.y + ((to.y - from.y) * i) / 20 };
    const next = scaleTransform(startScale, w, h, { hx: 1, hy: 1 }, p, false);
    docStore.update((d) => setTransform(d, id, next), { group: "move:scale" });
  }
  docStore.endGroup();
  const scaled = layer(id).transform;
  if (Math.abs(scaled.scaleX - scaled.scaleY) > 1e-9 || scaled.scaleX >= startScale.scaleX) {
    return fail(`proportional scale gave ${scaled.scaleX} × ${scaled.scaleY}`);
  }

  // Rotate with Shift: a 31° sweep snaps to 30°.
  const c = { x: scaled.x, y: scaled.y };
  const r0 = { x: c.x + 100, y: c.y };
  const sweep = (deg: number): Point => ({
    x: c.x + 100 * Math.cos((deg * Math.PI) / 180),
    y: c.y + 100 * Math.sin((deg * Math.PI) / 180),
  });
  for (let i = 1; i <= 31; i++) {
    const next = rotateTransform(scaled, r0, sweep(i), 15);
    docStore.update((d) => setTransform(d, id, next), { group: "move:rotate" });
  }
  docStore.endGroup();
  if (layer(id).transform.rotation !== 30) return fail(`snapped rotation is ${layer(id).transform.rotation}`);

  // Move: a 30-step drag to the right is one undo step.
  const beforeDrag = layer(id).transform;
  let applied = { x: 0, y: 0 };
  for (let i = 1; i <= 30; i++) {
    const total = { x: Math.round((canvas.width * 0.25 * i) / 30), y: Math.round((canvas.height * 0.1 * i) / 30) };
    const [dx, dy] = [total.x - applied.x, total.y - applied.y];
    applied = total;
    docStore.update((d) => translateLayers(d, [id], dx, dy), { group: "move:drag" });
  }
  docStore.endGroup();
  const afterDrag = layer(id).transform;
  docStore.undo();
  const undone = layer(id).transform;
  docStore.redo();
  if (undone !== beforeDrag || layer(id).transform !== afterDrag || afterDrag.x !== beforeDrag.x + applied.x) {
    return fail("a drag should undo and redo in one step");
  }

  // Duplicate (⌘J): the copy sits directly above and is selected. Nudge it down, fade it, flip it.
  runCommand("layer.duplicate");
  const copyId = editor.selection.get()[0];
  const copyPlace = findParent(docStore.get().root, copyId);
  const origPlace = findParent(docStore.get().root, id)!;
  if (copyId === id || layer(copyId)?.name !== `${layer(id).name} copy` || copyPlace?.index !== origPlace.index + 1) {
    return fail("duplicate should be selected, named '… copy', directly above");
  }
  for (let i = 0; i < 9; i++) {
    const v = editor.screenToCanvasVector(0, 100);
    docStore.update((d) => translateLayers(d, [copyId], v.x, v.y), { group: "move:nudge" });
  }
  docStore.endGroup();
  docStore.update((d) => setLayerProps(d, copyId, { opacity: 0.5 }));
  runCommand("layer.flip-horizontal");
  const copyT = layer(copyId).transform;
  if (copyT.scaleX >= 0 || copyT.rotation !== -30 || copyT.y !== afterDrag.y + 900) {
    return fail(`flipped copy transform ${JSON.stringify(copyT)}`);
  }
  const hit = layerAt(docStore.get().root, { x: copyT.x, y: copyT.y });
  if (hit?.layer.id !== copyId) return fail("clicking the copy's centre should pick the copy");

  // Grouped: dragging the group moves both, and undoes in one step.
  let groupId: string | null = null;
  docStore.update((d) => {
    const r = groupLayers(d, [id, copyId]);
    groupId = r.groupId;
    return r.doc;
  });
  editor.select([groupId!]);
  const grouped = docStore.get();
  for (let i = 1; i <= 10; i++) docStore.update((d) => translateLayers(d, [groupId!], 20, 0), { group: "move:drag" });
  docStore.endGroup();
  const groupMoved = layer(id).transform.x === afterDrag.x + 200 && layer(copyId).transform.x === copyT.x + 200;
  docStore.undo();
  if (!groupMoved || docStore.get() !== grouped) return fail("group drag should move both layers and undo in one step");
  editor.select([copyId]);
  await frame();
  log(`selftest: move tool edits (scale, rotate, drag, duplicate, nudge, flip, group drag) in ${(performance.now() - t0).toFixed(0)}ms`);

  // Pixels, with the photo underneath hidden so only the two layers show.
  docStore.update((d) => setLayerProps(d, baseId, { visible: false }));
  const img = await renderer.exportRGBA();
  const t = layer(id).transform;
  const ct = layer(copyId).transform;
  const centre = px(img, t.x, t.y);
  const copyCentre = px(img, ct.x, ct.y);
  const corner = px(img, 20, canvas.height - 20);
  log(`selftest: alpha at layer ${centre[3]}, at its faded copy ${copyCentre[3]}, in an empty corner ${corner[3]}`);
  if (centre[3] !== 255 || Math.abs(copyCentre[3] - 128) > 2 || corner[3] !== 0) return fail("unexpected alpha");
  // The copy is the layer mirrored left-right about its own centre.
  let worst = 0;
  for (const [dx, dy] of [[60, 20], [-90, 45], [30, -70], [120, 110]]) {
    const a = px(img, t.x - dx, t.y + dy);
    const b = px(img, ct.x + dx, ct.y + dy);
    worst = Math.max(worst, ...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));
  }
  log(`selftest: flipped copy vs mirrored original, worst channel difference ${worst}`);
  if (worst > 12) return fail("the copy doesn't look like a mirror image of the original");

  // Turned 90° and cropped: layer positions convert through the output transform.
  docStore.update((d) => {
    const turned = rotate90(d, 1);
    const { fw, fh } = frameOf(turned.geometry, canvas.width, canvas.height);
    return setCrop(turned, { x: fw * 0.05, y: fh * 0.1, width: fw * 0.8, height: fh * 0.8 });
  });
  await frame();
  const out = cropOutput(docStore.get().geometry, canvas.width, canvas.height);
  const turnedImg = await renderer.exportRGBA();
  const q = { x: t.x + 40, y: t.y + 25 };
  const o = apply(invert(out.toSource), q);
  const before = px(img, q.x, q.y);
  const after = px(turnedImg, o.x, o.y);
  const rect = document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const v = editor.canvasToView(q);
  const back = editor.clientToCanvas(rect.left + v.x, rect.top + v.y);
  const roundTrip = Math.hypot(back.x - q.x, back.y - q.y);
  const diff = Math.max(...[0, 1, 2, 3].map((k) => Math.abs(before[k] - after[k])));
  log(`selftest: turned + cropped: client↔canvas round trip error ${roundTrip.toExponential(1)} px, pixel difference ${diff}`);
  if (roundTrip > 1e-6 || diff > 2) return fail("canvas ↔ output conversion doesn't match the renderer");
  docStore.undo();
  docStore.undo(); // show the photo again

  const final = await renderer.exportRGBA();
  const path = output.replace(/(\.[^./]+)?$/, (ext) => `-layers${ext}`);
  await writeImage(path, final);
  log(`selftest: move tool OK → ${path}`);
  editor.activeTool.set("hand");
  return true;
}

function px(img: RGBAImage, x: number, y: number): number[] {
  const i = (Math.round(y) * img.width + Math.round(x)) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}
