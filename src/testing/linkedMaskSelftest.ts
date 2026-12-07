import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { foregroundColor } from "../app/colors";
import { cutoutBusy, removeBackground } from "../app/cutout";
import { editor } from "../app/editor";
import { paintTarget } from "../app/paintTarget";
import { snappingOn } from "../app/snapping";
import { runCommand } from "../commands/registry";
import { findLayer, rotate90, setCrop, setTransform, type Document, type ImageLayer } from "../doc/document";
import { apply, frameOf, type Point } from "../doc/geometry";
import { appendPaintOp, inSpace, strokeOp } from "../doc/paint";
import { docStore } from "../doc/store";
import { handlePoint, layerFrame } from "../doc/transform";
import { log, readFile, writeFile, writeImage } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";
import { brushSettings, setBrushSettings } from "../tools/brushTool";
import { getTool } from "../tools/registry";
import type { DragHandlers } from "../tools/types";

/** Bundled with macOS: a photo with a clear subject. */
const PARROT = "/Library/User Pictures/Animals/Parrot.heic";

const frame = () =>
  new Promise((r) => {
    requestAnimationFrame(() => r(null));
    setTimeout(() => r(null), 100);
  });

/**
 * Linked masks, on the 3000×3000 cover: the parrot is placed and cut out (Remove
 * background), then scaled, rotated and moved with the move tool's real handles
 * and canvas drag, and flipped with the command. After each, a point of the subject
 * must still be opaque where the layer took it, and a point of its background
 * transparent; the mask itself never changes, and each edit is one undo step.
 * Then the brush on the moved layer's mask must hide right under the pointer (also
 * with the document turned and cropped), a project in the older format (canvas-space
 * masks) must reopen identically, and a heavily painted mask's drag is timed.
 * Writes `<name>-linked.png`.
 */
export async function linkedMaskSteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL linked masks: ${msg}`);
    return false;
  };
  const savedBrush = brushSettings.brush.get();
  const savedColor = foregroundColor.get();
  // Snapping would pull the drags to the canvas's guides; this checks the mask, not snapping.
  const snapping = snappingOn.get();
  snappingOn.set(false);
  try {
    return await steps(renderer, output, fail);
  } finally {
    setBrushSettings("brush", savedBrush);
    foregroundColor.set(savedColor);
    paintTarget.set(null);
    snappingOn.set(snapping);
  }
}

async function steps(renderer: Renderer, output: string, fail: (msg: string) => boolean): Promise<boolean> {
  editor.newCanvas(3000, 3000);
  await editor.placePaths([PARROT]);
  const id = editor.selection.get()[0];
  const layer = () => findLayer(docStore.get().root, id) as ImageLayer;
  if (layer()?.kind !== "image") return fail("couldn't place the parrot");
  const t0 = performance.now();
  if (!(await removeBackground(id))) return fail(`no cutout: ${editor.status.get()}`);
  while (cutoutBusy.get()) await frame();
  log(`selftest: linked masks: parrot cut out in ${(performance.now() - t0).toFixed(0)}ms`);
  const mask = layer().mask!;

  // A subject point (opaque, with an opaque neighbourhood) and a background point
  // (clear around it), found on the export, in the layer's own space.
  const img = await renderer.exportRGBA();
  const alpha = (im: RGBAImage, x: number, y: number) => im.data[(Math.floor(y) * im.width + Math.floor(x)) * 4 + 3];
  const solid = (x: number, y: number, want: (a: number) => boolean) =>
    [-20, 0, 20].every((dx) => [-20, 0, 20].every((dy) => want(alpha(img, x + dx, y + dy))));
  const t = layer().transform;
  const { width: w, height: h } = layer().source;
  let subject: Point | null = null;
  let background: Point | null = null;
  // Off the centre, so turning and flipping move it too.
  for (let r = 0.12; r < 0.45 && !subject; r += 0.01) {
    for (let a = 0; a < 360 && !subject; a += 15) {
      const q = { x: Math.cos((a * Math.PI) / 180) * r * w, y: Math.sin((a * Math.PI) / 180) * r * h };
      const p = apply(layerFrame(t), q);
      if (solid(p.x, p.y, (v) => v === 255)) subject = q;
    }
  }
  for (const [fx, fy] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45], [-0.45, 0], [0.45, 0]]) {
    const q = { x: fx * w, y: fy * h };
    const p = apply(layerFrame(t), q);
    if (!background && solid(p.x, p.y, (v) => v === 0)) background = q;
  }
  if (!subject || !background) return fail("couldn't find a solid subject point and a clear background point");

  const check = async (label: string): Promise<boolean> => {
    const f = layerFrame(layer().transform);
    const s = apply(f, subject!);
    const b = apply(f, background!);
    await renderer.flush();
    const sa = (await renderer.readPixel(s.x, s.y))?.[3] ?? -1;
    const ba = (await renderer.readPixel(b.x, b.y))?.[3] ?? -1;
    const same = layer().mask === mask;
    log(
      `selftest: linked masks after ${label}: subject at (${s.x.toFixed(0)}, ${s.y.toFixed(0)}) alpha ${sa}, ` +
        `background at (${b.x.toFixed(0)}, ${b.y.toFixed(0)}) alpha ${ba}, mask unchanged ${same}`,
    );
    if (sa < 250 || ba > 5 || !same) return fail(`after ${label}, the cutout should follow the layer`);
    return true;
  };
  if (!(await check("the cutout"))) return false;

  // The move tool's real handles: scale from the bottom-right corner, rotate from outside the top-right one.
  editor.activeTool.set("move");
  editor.select([id]);
  await frame();
  await frame();
  const rect = () => document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const client = (p: Point) => {
    const v = editor.canvasToView(p);
    return { clientX: rect().left + v.x, clientY: rect().top + v.y };
  };
  const ev = (type: string, p: Point) => new PointerEvent(type, { ...client(p), button: 0, bubbles: true, pointerId: 1 });
  const dragHandle = async (selector: string, near: Point, to: Point) => {
    const v = editor.canvasToView(near);
    const dist = (el: Element) => {
      const r = el.getBoundingClientRect();
      return Math.hypot(r.left + r.width / 2 - rect().left - v.x, r.top + r.height / 2 - rect().top - v.y);
    };
    const el = [...document.querySelectorAll(selector)].sort((p, q) => dist(p) - dist(q))[0];
    if (!el) return false;
    const capture = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = () => {}; // synthetic pointers can't be captured
    try {
      el.dispatchEvent(ev("pointerdown", near));
      for (let i = 1; i <= 12; i++) {
        el.dispatchEvent(ev("pointermove", { x: near.x + ((to.x - near.x) * i) / 12, y: near.y + ((to.y - near.y) * i) / 12 }));
      }
      el.dispatchEvent(ev("pointerup", to));
      await frame();
      return true;
    } finally {
      Element.prototype.setPointerCapture = capture;
    }
  };
  const oneStep = (before: Document, label: string) => {
    const after = docStore.get();
    docStore.undo();
    const undone = docStore.get() === before;
    docStore.redo();
    if (!undone || docStore.get() !== after || after === before) return fail(`${label} should be one undo step`);
    return true;
  };

  let before = docStore.get();
  const corner = handlePoint(layer().transform, w, h, { hx: 1, hy: 1 });
  const c0 = layer().transform;
  if (!(await dragHandle(".move-handle", corner, { x: c0.x + (corner.x - c0.x) * 0.6, y: c0.y + (corner.y - c0.y) * 0.6 }))) {
    return fail("no scale handle");
  }
  // The opposite corner stays put, so pulling the corner 40% of the way to the centre scales to 80%.
  if (Math.abs(layer().transform.scaleX - c0.scaleX * 0.8) > 0.02 * c0.scaleX) return fail(`scaled to ${layer().transform.scaleX}`);
  if (!oneStep(before, "a scale drag") || !(await check(`scaling to ${layer().transform.scaleX.toFixed(3)}`))) return false;

  before = docStore.get();
  const t1 = layer().transform;
  const tr = handlePoint(t1, w, h, { hx: 1, hy: -1 });
  const len = Math.hypot(tr.x - t1.x, tr.y - t1.y);
  const out = 12 / editor.view.get().zoom;
  const from = { x: tr.x + ((tr.x - t1.x) / len) * out, y: tr.y + ((tr.y - t1.y) / len) * out };
  const r = Math.hypot(from.x - t1.x, from.y - t1.y);
  const angle = Math.atan2(from.y - t1.y, from.x - t1.x) + (33 * Math.PI) / 180;
  if (!(await dragHandle(".move-rotate", from, { x: t1.x + r * Math.cos(angle), y: t1.y + r * Math.sin(angle) }))) {
    return fail("no rotate handle");
  }
  if (Math.abs(layer().transform.rotation - 33) > 1) return fail(`rotated to ${layer().transform.rotation}°`);
  if (!oneStep(before, "a rotate drag") || !(await check(`rotating to ${layer().transform.rotation.toFixed(1)}°`))) return false;

  // The canvas drag (the tool's own handlers), timed per step.
  before = docStore.get();
  const t2 = layer().transform;
  const tool = getTool("move");
  const pointer = (type: string, p: Point) => new PointerEvent(type, { ...client(p), button: 0, bubbles: true });
  const start = apply(layerFrame(t2), subject);
  const handlers = tool.onPointerDown?.(pointer("pointerdown", start)) as DragHandlers | undefined;
  const times: number[] = [];
  for (let i = 1; i <= 15; i++) {
    handlers?.move?.(pointer("pointermove", { x: start.x - 40 * i, y: start.y + 30 * i }));
    times.push(await renderer.flush());
  }
  handlers?.up?.(pointer("pointerup", { x: start.x - 600, y: start.y + 450 }));
  await frame();
  const moved = layer().transform;
  if (Math.abs(moved.x - (t2.x - 600)) > 1 || Math.abs(moved.y - (t2.y + 450)) > 1) return fail(`moved to ${moved.x}, ${moved.y}`);
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  log(`selftest: linked masks: canvas drag with the cutout mask, per step median ${median(times).toFixed(1)}ms, worst ${Math.max(...times).toFixed(1)}ms`);
  if (!oneStep(before, "a canvas drag") || !(await check("the drag"))) return false;

  before = docStore.get();
  runCommand("layer.flip-horizontal");
  if (!oneStep(before, "a flip") || !(await check("flipping"))) return false;

  // Copying the layer's pixels (the clipboard's readback of just that layer) sees the moved mask.
  {
    const f = layerFrame(layer().transform);
    const s = apply(f, subject);
    const b = apply(f, background);
    const read = async (p: Point) =>
      (await renderer.readCanvas([layer()], { x: Math.floor(p.x), y: Math.floor(p.y), width: 1, height: 1 })).data[3];
    const [sa, ba] = [await read(s), await read(b)];
    log(`selftest: linked masks: copied layer pixels: subject alpha ${sa}, background alpha ${ba}`);
    if (sa < 250 || ba > 5) return fail("reading the layer for the clipboard should apply its moved mask");
  }

  // The brush on the moved layer's mask: black hides right under the pointer.
  editor.activeTool.set("brush");
  paintTarget.set({ layerId: id, mask: true });
  foregroundColor.set("#000000");
  setBrushSettings("brush", { size: 60, hardness: 1, opacity: 1 });
  await frame();
  const brushAt = async (label: string, q: Point): Promise<boolean> => {
    const p = apply(layerFrame(layer().transform), q);
    const b = docStore.get();
    const opaque = (await renderer.readPixel(p.x, p.y))?.[3] ?? -1;
    const brush = getTool("brush").onPointerDown!(ev("pointerdown", p)) as DragHandlers;
    brush.move?.(ev("pointermove", { x: p.x + 2, y: p.y }));
    brush.up?.(ev("pointerup", { x: p.x + 2, y: p.y }));
    await renderer.flush();
    const hidden = (await renderer.readPixel(p.x, p.y))?.[3] ?? -1;
    // 50 canvas px away (beyond the 60 px brush's radius), the subject is still there.
    const near = (await renderer.readPixel(p.x, p.y - 50))?.[3] ?? -1;
    const ops = layer().mask!.ops;
    log(`selftest: linked masks: brush on the mask ${label} at (${p.x.toFixed(0)}, ${p.y.toFixed(0)}): alpha ${opaque} → ${hidden}, 50 px above ${near}, ${ops.length} mask ops`);
    if (opaque < 250 || hidden > 5) return fail(`a black stroke on the mask ${label} should hide right under the pointer`);
    return oneStep(b, "a brush stroke");
  };
  // A second subject point for later, found while the export is still the canvas (upright, uncropped).
  const other = findSolid(await renderer.exportRGBA(), layer(), subject);
  if (!other) return fail("no second subject point");
  if (!(await brushAt("of the moved layer", subject))) return false;
  // With the document turned and cropped, at the other subject point.
  const canvas = docStore.get().canvas!;
  docStore.update((d) => {
    const turned = rotate90(d, 1);
    const { fw, fh } = frameOf(turned.geometry, canvas.width, canvas.height);
    return setCrop(turned, { x: fw * 0.05, y: fh * 0.05, width: fw * 0.9, height: fh * 0.9 });
  });
  await frame();
  if (!(await brushAt("on a turned, cropped document", other))) return false;
  const final = await renderer.exportRGBA();
  const path = output.replace(/(\.[^./]+)?$/, "-linked.png");
  await writeImage(path, final);
  log(`selftest: wrote ${path}`);

  // A project in the older format (1: canvas-space masks) reopens identically.
  editor.activeTool.set("move");
  const current = path.replace(/\.png$/, ".imglab");
  if (!(await editor.saveTo(current))) return fail("couldn't save");
  const shown = await renderer.exportRGBA();
  const files = unzipSync(await readFile(current));
  const json = JSON.parse(strFromU8(files["document.json"]));
  const l = json.document.root.children.find((c: ImageLayer) => c.id === id) as ImageLayer;
  const toCanvas = layerFrame(l.transform);
  json.version = 1;
  json.document.root.children = json.document.root.children.map((c: ImageLayer) =>
    c.id === id ? { ...c, mask: { ...c.mask!, ops: c.mask!.ops.map((op) => inSpace(op, toCanvas)) } } : c,
  );
  files["document.json"] = strToU8(JSON.stringify(json));
  const old = current.replace(/\.imglab$/, "-format1.imglab");
  await writeFile(old, zipSync(files));
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(old))) return fail("couldn't open the format-1 project");
  const reopened = await renderer.exportRGBA();
  let maxDiff = 0;
  for (let i = 0; i < shown.data.length; i++) maxDiff = Math.max(maxDiff, Math.abs(shown.data[i] - reopened.data[i]));
  const back = findLayer(docStore.get().root, id);
  const linked = back?.mask?.ops.every((op) => !!op.space) ?? false;
  log(`selftest: linked masks: format-1 project reopened, max difference ${maxDiff}/255, ops linked ${linked}`);
  if (maxDiff > 1 || !linked) return fail("a format-1 project should look the same after migration");

  // A heavily painted mask (150 strokes): a move drag redraws it through the new placement every step.
  docStore.update((d) => {
    let next = d;
    const f = layerFrame(layer().transform);
    for (let i = 0; i < 150; i++) {
      const p = apply(f, { x: Math.cos(i) * w * 0.3, y: Math.sin(i * 1.3) * h * 0.3 });
      next = appendPaintOp(next, { layerId: id, mask: true }, strokeOp({ color: "#808080", size: 40 }, p.x, p.y));
    }
    return next;
  });
  const heavy: number[] = [];
  for (let i = 1; i <= 10; i++) {
    const tt = layer().transform;
    docStore.update((d) => setTransform(d, id, { ...tt, x: tt.x + 7, y: tt.y + 3 }), { group: "move:drag" });
    heavy.push(await renderer.flush());
  }
  docStore.endGroup();
  log(`selftest: linked masks: drag with ${layer().mask!.ops.length} mask ops, per step median ${median(heavy).toFixed(1)}ms, worst ${Math.max(...heavy).toFixed(1)}ms`);
  log("selftest: linked masks OK");
  return true;
}

/** A layer-space point of the subject (opaque all around) other than `not`, on the export. */
function findSolid(img: RGBAImage, layer: ImageLayer, not: Point): Point | null {
  const f = layerFrame(layer.transform);
  const { width: w, height: h } = layer.source;
  const a = (x: number, y: number) =>
    x < 0 || y < 0 || x >= img.width || y >= img.height ? 0 : img.data[(Math.floor(y) * img.width + Math.floor(x)) * 4 + 3];
  for (let r = 0.05; r < 0.45; r += 0.01) {
    for (let deg = 0; deg < 360; deg += 10) {
      const q = { x: Math.cos((deg * Math.PI) / 180) * r * w, y: Math.sin((deg * Math.PI) / 180) * r * h };
      if (Math.hypot(q.x - not.x, q.y - not.y) < 0.15 * w) continue;
      const p = apply(f, q);
      if ([-25, 0, 25].every((dx) => [-60, 0, 25].every((dy) => a(p.x + dx, p.y + dy) === 255))) return q;
    }
  }
  return null;
}
