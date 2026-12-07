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
import { snapFrame, snapGuides, snappingOn, snapThreshold } from "../app/snapping";
import { layerBounds } from "../doc/snap";
import { getTool } from "../tools/registry";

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
  // The copy is the layer mirrored left-right about its own centre. Compare small
  // averaged patches at many points and judge by the median difference: the centres
  // fall between pixels, so mirrored points can be a pixel apart, which shows on
  // sharp edges in some photos. A wrong flip changes nearly every point; exact flip
  // correctness is pinned by the golden case layers-duplicate-flip.
  const diffs: number[] = [];
  for (let dy = -120; dy <= 120; dy += 40) {
    for (let dx = -120; dx <= 120; dx += 40) {
      if (dx === 0) continue; // the mirror axis compares a point with itself
      const a = patch(img, t.x - dx, t.y + dy);
      const b = patch(img, ct.x + dx, ct.y + dy);
      diffs.push(Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k]))));
    }
  }
  diffs.sort((x, y) => x - y);
  const worst = diffs[Math.floor(diffs.length / 2)];
  log(`selftest: flipped copy vs mirrored original, median channel difference ${worst.toFixed(1)} over ${diffs.length} points`);
  if (worst > 6) return fail("the copy doesn't look like a mirror image of the original");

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
  // Averaged patches, not single pixels: the crop's fractional edges resample the
  // turned image between pixels, which shifts single pixels on textured photos.
  const before = patch(img, q.x, q.y);
  const after = patch(turnedImg, o.x, o.y);
  const rect = document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const v = editor.canvasToView(q);
  const back = editor.clientToCanvas(rect.left + v.x, rect.top + v.y);
  const roundTrip = Math.hypot(back.x - q.x, back.y - q.y);
  const diff = Math.max(...[0, 1, 2, 3].map((k) => Math.abs(before[k] - after[k])));
  log(`selftest: turned + cropped: client↔canvas round trip error ${roundTrip.toExponential(1)} px, pixel difference ${diff.toFixed(1)}`);
  // A wrong mapping lands on different content (255 when tested); a correct one stays under 2.
  if (roundTrip > 1e-6 || diff > 8) return fail("canvas ↔ output conversion doesn't match the renderer");
  docStore.undo();
  docStore.undo(); // show the photo again

  const final = await renderer.exportRGBA();
  const path = output.replace(/(\.[^./]+)?$/, (ext) => `-layers${ext}`);
  await writeImage(path, final);
  log(`selftest: move tool OK → ${path}`);
  if (!(await snapSteps(input))) return false;
  editor.activeTool.set("hand");
  return true;
}

/** Mean RGBA of the 9×9 pixels around (x, y). */
function patch(img: RGBAImage, x: number, y: number): number[] {
  const sum = [0, 0, 0, 0];
  for (let j = -4; j <= 4; j++) {
    for (let i = -4; i <= 4; i++) px(img, x + i, y + j).forEach((v, k) => (sum[k] += v));
  }
  return sum.map((v) => v / 81);
}

function px(img: RGBAImage, x: number, y: number): number[] {
  const i = (Math.round(y) * img.width + Math.round(x)) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

/**
 * Snapping, driven through the move tool's real pointer handlers (the canvas drag)
 * and its overlay's handles, on a fresh 3000×3000 cover with two smaller copies of
 * the photo: snapping to the canvas centre and to the other layer's edge, no drift,
 * ⌘ and the toggle (⌘;) turning it off, a scale drag, rotation to 0°, guides drawn
 * where they belong, and drags as one undo step. Then again turned 90° and cropped.
 */
async function snapSteps(input: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL snapping: ${msg}`);
    return false;
  };
  const frame = () =>
    new Promise((r) => {
      requestAnimationFrame(() => r(null));
      setTimeout(() => r(null), 100);
    });
  const tool = getTool("move");
  const rect = () => document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const client = (p: Point) => {
    const v = editor.canvasToView(p);
    return { clientX: rect().left + v.x, clientY: rect().top + v.y };
  };
  const pointer = (type: string, p: Point, metaKey = false) =>
    new PointerEvent(type, { ...client(p), button: 0, metaKey, bubbles: true });
  const layer = (id: string) => findLayer(docStore.get().root, id) as ImageLayer;
  const bounds = (id: string) => layerBounds(layer(id))!;
  const close = (p: number, q: number) => Math.abs(p - q) < 1e-6;

  editor.newCanvas(3000, 3000);
  await editor.placePaths([input, input]);
  const [a, b] = docStore.get().root.children.map((l) => l.id);
  const { width: lw, height: lh } = layer(a).source;
  const s = 500 / lw; // both 500 px wide
  const place = (id: string, x: number, y: number, rotation = 0) =>
    docStore.update((d) => setTransform(d, id, { x, y, scaleX: s, scaleY: s, rotation }));
  editor.activeTool.set("move");
  const wasOn = snappingOn.get();
  snappingOn.set(true);

  /** The canvas drag, pressing the layer's centre and moving by (dx, dy) in 12 steps. Returns the guides drawn mid-drag. */
  const drag = async (id: string, dx: number, dy: number, metaKey = false) => {
    const t = layer(id).transform;
    const from = { x: t.x, y: t.y };
    const handlers = tool.onPointerDown?.(pointer("pointerdown", from, metaKey));
    for (let i = 1; i <= 12; i++) {
      handlers?.move?.(pointer("pointermove", { x: from.x + (dx * i) / 12, y: from.y + (dy * i) / 12 }, metaKey));
    }
    await frame();
    const guides = [...document.querySelectorAll<SVGLineElement>(".snap-guide")];
    handlers?.up?.(pointer("pointerup", { x: from.x + dx, y: from.y + dy }, metaKey));
    await frame();
    return { guides, after: snapGuides.get().length };
  };

  /** A drawn guide's end points, back in canvas pixels. */
  const guideToCanvas = (el: SVGLineElement) => {
    const r = rect();
    const at = (x: string, y: string) =>
      editor.clientToCanvas(r.left + Number(el.getAttribute(x)), r.top + Number(el.getAttribute(y)));
    return [at("x1", "y1"), at("x2", "y2")];
  };
  const guideOn = (guides: SVGLineElement[], x: number) =>
    guides.map(guideToCanvas).find(([p, q]) => Math.abs(p.x - x) < 1e-3 && Math.abs(q.x - x) < 1e-3);

  /** Drag an overlay handle (the one drawn nearest `near`) with real pointer events on it. */
  const dragHandle = async (selector: string, near: Point, to: Point) => {
    const v = editor.canvasToView(near);
    const dist = (el: Element) => {
      const r = el.getBoundingClientRect();
      return Math.hypot(r.left + r.width / 2 - rect().left - v.x, r.top + r.height / 2 - rect().top - v.y);
    };
    const el = [...document.querySelectorAll(selector)].sort((p, q) => dist(p) - dist(q))[0];
    if (!el) return null;
    const ev = (type: string, p: Point) => new PointerEvent(type, { ...client(p), button: 0, bubbles: true, pointerId: 1 });
    // Synthetic pointers can't be captured; the handlers don't depend on it.
    const capture = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = () => {};
    try {
      el.dispatchEvent(ev("pointerdown", near));
      for (let i = 1; i <= 10; i++) {
        el.dispatchEvent(ev("pointermove", { x: near.x + ((to.x - near.x) * i) / 10, y: near.y + ((to.y - near.y) * i) / 10 }));
      }
      await frame();
      const guides = [...document.querySelectorAll<SVGLineElement>(".snap-guide")];
      el.dispatchEvent(ev("pointerup", to));
      await frame();
      return guides;
    } finally {
      Element.prototype.setPointerCapture = capture;
    }
  };

  const checks = async (label: string): Promise<boolean> => {
    const thr = snapThreshold();
    const f = snapFrame()!;
    const cx = (f.minX + f.maxX) / 2;
    const cy = (f.minY + f.maxY) / 2;
    const miss = thr * 0.5; // 3 screen px
    // Layer a up-left of the centre, b to the right; neither near the other's lines.
    const home = () => place(a, cx - 520.3, cy - 610.7);
    home();
    place(b, cx + 900, cy - 900);
    editor.select([a]);
    await frame();

    // 1. A drag ending a few screen px from the frame's centre lands exactly on it, as one step.
    const before = docStore.get();
    const ta = layer(a).transform;
    const r1 = await drag(a, cx - ta.x + miss, cy - ta.y - miss);
    const t1 = layer(a).transform;
    const after = docStore.get();
    docStore.undo();
    const oneStep = docStore.get() === before;
    docStore.redo();
    log(
      `selftest: snap (${label}): threshold ${thr.toFixed(2)} canvas px; centre drag → (${t1.x}, ${t1.y}) for (${cx}, ${cy}); ` +
        `${r1.guides.length} guides, cleared after: ${r1.after === 0}, one undo step: ${oneStep && docStore.get() === after}`,
    );
    if (!close(t1.x, cx) || !close(t1.y, cy)) return fail(`${label}: the drag should land on the centre`);
    if (!guideOn(r1.guides, cx) || r1.guides.length !== 2 || r1.after !== 0) {
      return fail(`${label}: guides should show on the centre lines while dragging, and go after`);
    }
    if (!oneStep) return fail(`${label}: a snapped drag should be one undo step`);

    // 2. No drift: wobbling within the threshold keeps it exactly on the line.
    const handlers = tool.onPointerDown?.(pointer("pointerdown", t1));
    for (const k of [0.2, -0.4, 0.7, -0.1, 0.45]) {
      handlers?.move?.(pointer("pointermove", { x: t1.x + k * thr, y: t1.y - k * thr * 0.8 }));
      const t = layer(a).transform;
      if (t.x !== t1.x || t.y !== t1.y) return fail(`${label}: drifted to (${t.x}, ${t.y}) within the threshold`);
    }
    handlers?.up?.(pointer("pointerup", t1));

    // 3. Near the other layer's left edge: a's right edge lines up with it exactly.
    const bb = bounds(b);
    const r3 = await drag(a, bb.minX - bounds(a).maxX - thr * 0.4, 800.3);
    const ab = bounds(a);
    const spans = guideOn(r3.guides, bb.minX);
    log(`selftest: snap (${label}): right edge ${ab.maxX} vs the other layer's left ${bb.minX}, guide drawn: ${!!spans}`);
    if (!close(ab.maxX, bb.minX)) return fail(`${label}: should line up with the other layer's edge`);
    const [y0, y1] = spans ? [Math.min(spans[0].y, spans[1].y), Math.max(spans[0].y, spans[1].y)] : [0, 0];
    if (!spans || y0 > Math.min(bb.minY, ab.minY) + 1e-3 || y1 < Math.max(bb.maxY, ab.maxY) - 1e-3) {
      return fail(`${label}: the guide should span both boxes`);
    }

    // 4. ⌘ held: the same drag as 1 doesn't snap.
    home();
    const ta4 = layer(a).transform;
    const r4 = await drag(a, cx - ta4.x + miss, cy - ta4.y - miss, true);
    const t4 = layer(a).transform;
    log(`selftest: snap (${label}): with ⌘ held → (${t4.x}, ${t4.y}), ${r4.guides.length} guides`);
    if (close(t4.x, cx) || close(t4.y, cy) || r4.guides.length) return fail(`${label}: ⌘ should skip snapping`);

    // 5. Toggled off with ⌘; (through the keyboard), and remembered; then on again.
    home();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ";", metaKey: true }));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: ";", metaKey: true }));
    await frame();
    const toggleShowsOff = !!document.querySelector(".snap-toggle:not(.on)");
    const stored = localStorage.getItem("imglab.snapping");
    const ta5 = layer(a).transform;
    await drag(a, cx - ta5.x + miss, cy - ta5.y - miss);
    const t5 = layer(a).transform;
    runCommand("view.toggle-snapping");
    log(`selftest: snap (${label}): toggled off (stored "${stored}", toolbar shows off: ${toggleShowsOff}) → (${t5.x}, ${t5.y})`);
    if (snappingOn.get() !== true || stored !== "off" || !toggleShowsOff) return fail(`${label}: ⌘; should toggle and remember snapping`);
    if (close(t5.x, cx) || close(t5.y, cy)) return fail(`${label}: snapping off shouldn't snap`);

    // 6. Scale: drag a's right-edge handle to a few px short of the centre line.
    place(a, cx - 600, cy + 400.5);
    await frame();
    const grip = handlePoint(layer(a).transform, lw, lh, { hx: 1, hy: 0 });
    const left = bounds(a).minX;
    const beforeScale = docStore.get();
    const g6 = await dragHandle(".move-handle", grip, { x: cx - thr * 0.4, y: grip.y + 3 });
    const sb = bounds(a);
    const scaled = docStore.get();
    docStore.undo();
    const scaleUndo = docStore.get() === beforeScale;
    docStore.redo();
    log(
      `selftest: snap (${label}): scaled right edge ${sb.maxX} for ${cx}, left edge kept: ${close(sb.minX, left)}, ` +
        `${g6?.length ?? "no handle,"} guides, one undo step: ${scaleUndo && docStore.get() === scaled}`,
    );
    if (!g6) return fail(`${label}: couldn't find the scale handle`);
    if (!close(sb.maxX, cx) || !close(sb.minX, left) || !guideOn(g6, cx) || !scaleUndo) {
      return fail(`${label}: a scale drag should snap its dragged edge`);
    }

    // 7. Rotation: from 10°, sweeping back 8.8° lands on 0°; sweeping back 5° stays at 5°.
    const rotateBy = async (deg: number) => {
      place(a, cx - 600, cy + 400, 10);
      await frame();
      const t = layer(a).transform;
      const corner = handlePoint(t, lw, lh, { hx: 1, hy: -1 });
      // Just outside the corner, where the rotate area is.
      const len = Math.hypot(corner.x - t.x, corner.y - t.y);
      const out = 12 / editor.view.get().zoom;
      const from = { x: corner.x + ((corner.x - t.x) / len) * out, y: corner.y + ((corner.y - t.y) / len) * out };
      const r = Math.hypot(from.x - t.x, from.y - t.y);
      const angle = Math.atan2(from.y - t.y, from.x - t.x) + (deg * Math.PI) / 180;
      await dragHandle(".move-rotate", from, { x: t.x + r * Math.cos(angle), y: t.y + r * Math.sin(angle) });
      return layer(a).transform.rotation;
    };
    const snapped = await rotateBy(-8.8);
    const free = await rotateBy(-5);
    log(`selftest: snap (${label}): rotation 10° − 8.8° → ${snapped}°, 10° − 5° → ${free.toFixed(3)}°`);
    if (snapped !== 0 || Math.abs(free - 5) > 0.01) return fail(`${label}: rotation should snap to 0° within 2° only`);
    return true;
  };

  const t0 = performance.now();
  if (!(await checks("upright"))) return false;
  const canvas = docStore.get().canvas!;
  docStore.update((d) => {
    const turned = rotate90(d, 1);
    const { fw, fh } = frameOf(turned.geometry, canvas.width, canvas.height);
    return setCrop(turned, { x: fw * 0.05, y: fh * 0.1, width: fw * 0.8, height: fh * 0.8 });
  });
  await frame();
  if (!(await checks("turned 90° and cropped"))) return false;
  snappingOn.set(wasOn);
  log(`selftest: snapping OK in ${(performance.now() - t0).toFixed(0)}ms`);
  return true;
}
