import { editor } from "../app/editor";
import { snapFrame, snappingOn } from "../app/snapping";
import { transformAt } from "../app/textRaster";
import {
  addLayer,
  findLayer,
  rotate90,
  ROOT_ID,
  setCrop,
  setGeometry,
  setTransform,
  textLayer,
  type ImageLayer,
  type TextLayer,
  type TextStyle,
} from "../doc/document";
import { DEFAULT_GEOMETRY, frameOf, type Point } from "../doc/geometry";
import { layerBounds, selectionBounds, type Bounds } from "../doc/snap";
import { docStore } from "../doc/store";
import { layerAt } from "../doc/transform";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { getTool } from "../tools/registry";

/**
 * Several layers with the move tool, through its real pointer handlers, overlay
 * handles and strip buttons, on a blank 3000×3000 cover with two copies of the
 * photo and a text layer: Shift-click, a click on empty canvas, a selection
 * rectangle, moving, scaling and rotating all three as one undo step each, align
 * left, distribute horizontally, the combined box snapping to the canvas centre,
 * and arrow nudges. Then all again turned 90° and cropped. Writes the result as
 * `<name>-multi.<ext>`.
 */
export async function multiSelectSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL multi-select: ${msg}`);
    return false;
  };
  const frame = () =>
    new Promise((r) => {
      requestAnimationFrame(() => r(null));
      setTimeout(() => r(null), 100);
    });
  // Long enough that the next press isn't a double click.
  const pause = () => new Promise((r) => setTimeout(r, 450));
  const tool = getTool("move");
  const rect = () => document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const client = (p: Point) => {
    const v = editor.canvasToView(p);
    return { clientX: rect().left + v.x, clientY: rect().top + v.y };
  };
  type Mods = { shiftKey?: boolean; metaKey?: boolean; altKey?: boolean };
  const pointer = (type: string, p: Point, mods: Mods = {}) =>
    new PointerEvent(type, { ...client(p), button: 0, bubbles: true, pointerId: 1, ...mods });
  const layer = (id: string) => findLayer(docStore.get().root, id)!;
  const bounds = (id: string) => layerBounds(layer(id))!;
  const union = (ids: string[]) => selectionBounds(ids.map(layer))!;
  const centre = (b: Bounds): Point => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
  const close = (p: number, q: number, tol = 1e-6) => Math.abs(p - q) <= tol;
  const sel = () => editor.selection.get();
  const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

  /** A click (press and release in place) through the tool. */
  const click = (p: Point, mods: Mods = {}) => tool.onPointerDown?.(pointer("pointerdown", p, mods))?.up?.(pointer("pointerup", p, mods));
  /** A canvas drag through the tool, in 12 steps. */
  const drag = async (from: Point, to: Point, mods: Mods = {}) => {
    const handlers = tool.onPointerDown?.(pointer("pointerdown", from, mods));
    for (let i = 1; i <= 12; i++) {
      handlers?.move?.(pointer("pointermove", { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 }, mods));
    }
    await frame();
    const seen = {
      guides: document.querySelectorAll(".snap-guide").length,
      marquee: document.querySelectorAll(".move-marquee").length,
    };
    handlers?.up?.(pointer("pointerup", to, mods));
    await frame();
    return seen;
  };
  /** Drag an overlay element (the one drawn nearest canvas point `near`) with pointer events on it. */
  const dragHandle = async (selector: string, near: Point, to: Point, mods: Mods = {}) => {
    const v = editor.canvasToView(near);
    const dist = (el: Element) => {
      const r = el.getBoundingClientRect();
      return Math.hypot(r.left + r.width / 2 - rect().left - v.x, r.top + r.height / 2 - rect().top - v.y);
    };
    const el = [...document.querySelectorAll(selector)].sort((p, q) => dist(p) - dist(q))[0];
    if (!el || dist(el) > 30) return false;
    const capture = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = () => {};
    try {
      el.dispatchEvent(pointer("pointerdown", near, mods));
      for (let i = 1; i <= 10; i++) {
        el.dispatchEvent(pointer("pointermove", { x: near.x + ((to.x - near.x) * i) / 10, y: near.y + ((to.y - near.y) * i) / 10 }, mods));
      }
      await frame();
      el.dispatchEvent(pointer("pointerup", to, mods));
      await frame();
      return true;
    } finally {
      Element.prototype.setPointerCapture = capture;
    }
  };
  /** Run an edit, check it's one undo step, and leave it applied. */
  const oneStep = async (edit: () => Promise<unknown> | unknown) => {
    const before = docStore.get();
    await edit();
    const after = docStore.get();
    docStore.undo();
    const undone = docStore.get() === before;
    docStore.redo();
    return undone && docStore.get() === after && after !== before;
  };
  const stripButton = (title: string) => document.querySelector<HTMLButtonElement>(`.move-strip button[title^="${title}"]`);

  editor.newCanvas(3000, 3000);
  await editor.placePaths([input, input]);
  const [a, b] = docStore.get().root.children.map((l) => l.id);
  const { width: lw } = (layer(a) as ImageLayer).source;
  const s = 500 / lw;
  const style: TextStyle = {
    text: "dova",
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: false,
    fontSize: 200,
    tracking: 200,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "solid", color: "#1e1e22" }, // dark: a transparent cover exports over white
  };
  const created = textLayer(style, 0, 0);
  docStore.update((d) => addLayer(d, created));
  const t = created.id;
  const all = [a, b, t];
  const home = () =>
    docStore.update((d) => {
      let next = setTransform(d, a, { x: 900, y: 900, scaleX: s, scaleY: s, rotation: 0 });
      next = setTransform(next, b, { x: 1900, y: 1150, scaleX: s, scaleY: s, rotation: 0 });
      return setTransform(next, t, transformAt(style, { x: 1310, y: 1900 }, 0));
    });
  editor.activeTool.set("move");
  const wasOn = snappingOn.get();
  snappingOn.set(true);

  const checks = async (label: string): Promise<boolean> => {
    const f = snapFrame()!;
    home();
    editor.select([]);
    await frame();
    const centreOf = (id: string) => centre(bounds(id));

    // 1. Click a; Shift-click b and the text to add them; Shift-click b again to take it out.
    await pause();
    click(centreOf(a));
    click(centreOf(b), { shiftKey: true });
    click(centreOf(t), { shiftKey: true });
    await frame();
    const three = sameSet(sel(), all);
    const rows = document.querySelectorAll(".layer-row.selected").length;
    const shared = document.querySelectorAll(".move-handle").length === 8 && document.querySelectorAll(".move-outline").length === 3;
    click(centreOf(b), { shiftKey: true });
    const toggled = sameSet(sel(), [a, t]);
    click(centreOf(b), { shiftKey: true });
    log(
      `selftest: multi-select (${label}): Shift-click → ${sel().length} selected, panel rows ${rows}, shared box ${shared}, ` +
        `Shift-click again takes it out: ${toggled}`,
    );
    if (!three || rows !== 3 || !shared || !toggled || !sameSet(sel(), all)) return fail(`${label}: Shift-click selection`);

    // 2. A plain click on one of them selects just it; on empty canvas, the whole image.
    await pause();
    click(centreOf(b));
    const justB = sameSet(sel(), [b]);
    const empty = { x: f.minX + 40, y: f.minY + 40 };
    if (layerAt(docStore.get().root, empty)) return fail(`${label}: the test's empty point has a layer`);
    click(empty);
    const whole = sameSet(sel(), [ROOT_ID]);
    log(`selftest: multi-select (${label}): click in the selection → just it: ${justB}; empty canvas → whole image: ${whole}`);
    if (!justB || !whole) return fail(`${label}: clicks should select one layer, then the whole image`);

    // 3. A rectangle around a and b (not the text) selects those two; Shift adds the text with another.
    const around = (ids: string[], pad: number) => {
      const u = union(ids);
      const corners = [
        { x: u.minX - pad, y: u.minY - pad },
        { x: u.maxX + pad, y: u.minY - pad },
        { x: u.maxX + pad, y: u.maxY + pad },
        { x: u.minX - pad, y: u.maxY + pad },
      ];
      const v = corners.map((p) => editor.canvasToView(p));
      // From the view's top-left to bottom-right, whichever canvas corners those are.
      const tl = corners[v.reduce((best, p, i) => (p.x + p.y < v[best].x + v[best].y ? i : best), 0)];
      const br = corners[v.reduce((best, p, i) => (p.x + p.y > v[best].x + v[best].y ? i : best), 0)];
      return { tl, br };
    };
    const r1 = around([a, b], 40);
    const m1 = await drag(r1.tl, r1.br);
    const twoByRect = sameSet(sel(), [a, b]);
    const r2 = around([t], 20);
    await drag(r2.tl, r2.br, { shiftKey: true });
    const addedByRect = sameSet(sel(), all);
    // ⌥: a rectangle just over the text's middle touches it, without containing it.
    editor.select([]);
    const tc = centreOf(t);
    await drag({ x: tc.x - 2, y: f.minY + 20 }, { x: tc.x + 2, y: f.maxY - 20 }, { altKey: true });
    const touched = sameSet(sel(), [t]);
    log(
      `selftest: multi-select (${label}): rectangle drawn: ${m1.marquee === 1}, selects a and b: ${twoByRect}; ` +
        `Shift adds the text: ${addedByRect}; ⌥ picks what it touches: ${touched}`,
    );
    if (m1.marquee !== 1 || !twoByRect || !addedByRect || !touched) return fail(`${label}: selection rectangle`);
    editor.select(all);
    await frame();

    // 4. Move all three (⌘: no snapping): whole pixels, one undo step.
    const before = all.map((id) => ({ ...(layer(id) as ImageLayer).transform }));
    const moveStep = await oneStep(() => drag(centreOf(a), { x: centreOf(a).x + 137.4, y: centreOf(a).y + 61.2 }, { metaKey: true }));
    const movedRight = all.every((id, i) => {
      const tr = (layer(id) as ImageLayer).transform;
      return tr.x === before[i].x + 137 && tr.y === before[i].y + 61;
    });
    log(`selftest: multi-select (${label}): moved all three by (137, 61): ${movedRight}, one undo step: ${moveStep}`);
    if (!movedRight || !moveStep) return fail(`${label}: moving several layers`);
    docStore.undo();

    // 5. Scale from the shared box's bottom-right corner by 1.25 (text included, so proportional).
    await frame();
    const u0 = union(all);
    const k = 1.25;
    const fontBefore = (layer(t) as TextLayer).fontSize;
    const aBefore = (layer(a) as ImageLayer).transform;
    let found = false;
    const scaleStep = await oneStep(async () => {
      found = await dragHandle(".move-handle", { x: u0.maxX, y: u0.maxY }, { x: u0.minX + (u0.maxX - u0.minX) * k, y: u0.minY + (u0.maxY - u0.minY) * k }, { metaKey: true });
    });
    const aT = (layer(a) as ImageLayer).transform;
    const u1 = union(all);
    const fontAfter = (layer(t) as TextLayer).fontSize;
    const posOk = close(aT.x, u0.minX + (aBefore.x - u0.minX) * k, 1e-6) && close(aT.y, u0.minY + (aBefore.y - u0.minY) * k, 1e-6);
    log(
      `selftest: multi-select (${label}): scaled ×${k}: image scale ${(aT.scaleX / s).toFixed(4)}×, font ${fontBefore} → ${fontAfter}, ` +
        `fixed corner moved (${(u1.minX - u0.minX).toFixed(3)}, ${(u1.minY - u0.minY).toFixed(3)}), position mapped: ${posOk}, one undo step: ${scaleStep}`,
    );
    if (!found) return fail(`${label}: couldn't find the shared box's corner handle`);
    if (!close(aT.scaleX, s * k, 1e-9) || !close(aT.scaleY, s * k, 1e-9) || Math.abs(fontAfter - fontBefore * k) > 0.1 || !posOk) {
      return fail(`${label}: scaling should stretch positions and sizes, text by its font size`);
    }
    if (!close(u1.minX, u0.minX, 0.5) || !close(u1.minY, u0.minY, 0.5) || !scaleStep) return fail(`${label}: scale anchor or undo`);
    docStore.undo();

    // 6. Rotate the shared box by a 31° sweep with Shift: 30°, about its centre.
    await frame();
    const u2 = union(all);
    const c2 = centre(u2);
    const starts = all.map((id) => (layer(id) as ImageLayer).transform);
    const corner = { x: u2.maxX, y: u2.minY };
    const len = Math.hypot(corner.x - c2.x, corner.y - c2.y);
    const out = 11 / editor.view.get().zoom;
    const grip = { x: corner.x + ((corner.x - c2.x) / len) * out, y: corner.y + ((corner.y - c2.y) / len) * out };
    const r = Math.hypot(grip.x - c2.x, grip.y - c2.y);
    const ang = Math.atan2(grip.y - c2.y, grip.x - c2.x) + (31 * Math.PI) / 180;
    let rotFound = false;
    const rotateStep = await oneStep(async () => {
      rotFound = await dragHandle(".move-rotate", grip, { x: c2.x + r * Math.cos(ang), y: c2.y + r * Math.sin(ang) }, { shiftKey: true });
    });
    const rotOk = all.every((id, i) => {
      const tr = (layer(id) as ImageLayer).transform;
      const st = starts[i];
      const q = (30 * Math.PI) / 180;
      const ex = c2.x + Math.cos(q) * (st.x - c2.x) - Math.sin(q) * (st.y - c2.y);
      const ey = c2.y + Math.sin(q) * (st.x - c2.x) + Math.cos(q) * (st.y - c2.y);
      return tr.rotation === 30 && close(tr.x, ex) && close(tr.y, ey);
    });
    log(`selftest: multi-select (${label}): rotated all three 30° about the box's centre: ${rotOk}, one undo step: ${rotateStep}`);
    if (!rotFound || !rotOk || !rotateStep) return fail(`${label}: rotating several layers`);
    docStore.undo();
    await frame();

    // 7. Align left from the strip: every left edge on the selection's left, in one step.
    const left = union(all).minX;
    const shown = !!stripButton("Align Left") && !!stripButton("Distribute Horizontally");
    const alignStep = await oneStep(() => stripButton("Align Left")?.click());
    const lefts = all.map((id) => bounds(id).minX);
    const aligned = lefts.every((x) => close(x, left));
    log(`selftest: multi-select (${label}): align left → ${lefts.map((x) => x.toFixed(6)).join(", ")} for ${left}, one undo step: ${alignStep}`);
    if (!shown || !aligned || !alignStep) return fail(`${label}: align left`);
    docStore.undo();

    // 8. Distribute horizontally: equal gaps, the outermost in place.
    const outer = [bounds(a).minX, bounds(b).maxX];
    const distStep = await oneStep(() => stripButton("Distribute Horizontally")?.click());
    const order = [...all].sort((p, q) => centreOf(p).x - centreOf(q).x).map(bounds);
    const gaps = order.slice(1).map((bb, i) => bb.minX - order[i].maxX);
    const even = close(gaps[0], gaps[1]) && close(bounds(a).minX, outer[0]) && close(bounds(b).maxX, outer[1]);
    log(`selftest: multi-select (${label}): distributed, gaps ${gaps.map((g) => g.toFixed(6)).join(" and ")}, one undo step: ${distStep}`);
    if (!even || !distStep) return fail(`${label}: distribute horizontally`);
    docStore.undo();

    // One layer aligns to the visible canvas; only align shows.
    editor.select([t]);
    await frame();
    const oneShows = !!stripButton("Align Left") && !stripButton("Distribute Horizontally");
    stripButton("Align Right")?.click();
    const toFrame = close(bounds(t).maxX, f.maxX);
    docStore.undo();
    editor.select([]);
    await frame();
    const noneShow = !stripButton("Align Left");
    log(`selftest: multi-select (${label}): one layer aligns right to the frame: ${toFrame}; buttons only when they apply: ${oneShows && noneShow}`);
    if (!toFrame || !oneShows || !noneShow) return fail(`${label}: aligning one layer`);

    // 9. Snapping: the combined box's centre lands on the canvas centre.
    editor.select(all);
    await frame();
    const cx = (f.minX + f.maxX) / 2;
    const cy = (f.minY + f.maxY) / 2;
    const miss = (6 * 0.5) / editor.view.get().zoom; // ~3 screen px (the threshold is 6)
    const uc = centre(union(all));
    await pause();
    const snapSeen = await drag(centreOf(a), { x: centreOf(a).x + cx - uc.x + miss, y: centreOf(a).y + cy - uc.y - miss });
    const landed = centre(union(all));
    log(
      `selftest: multi-select (${label}): combined box centre → (${landed.x}, ${landed.y}) for (${cx}, ${cy}), ${snapSeen.guides} guides`,
    );
    if (!close(landed.x, cx) || !close(landed.y, cy) || snapSeen.guides < 2) return fail(`${label}: the combined box should snap to the centre`);

    // 10. Arrow keys nudge all three.
    const pre = all.map((id) => ({ ...(layer(id) as ImageLayer).transform }));
    const nudgeStep = await oneStep(() => {
      for (let i = 0; i < 3; i++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
    });
    const v = editor.screenToCanvasVector(3, 0);
    const nudged = all.every((id, i) => {
      const tr = (layer(id) as ImageLayer).transform;
      return close(tr.x, pre[i].x + v.x) && close(tr.y, pre[i].y + v.y);
    });
    log(`selftest: multi-select (${label}): arrow nudges move all three: ${nudged}, one undo step: ${nudgeStep}`);
    if (!nudged || !nudgeStep) return fail(`${label}: nudging`);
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

  // A composition to look at: the three distributed and aligned to the middle, upright.
  docStore.update((d) => setGeometry(d, DEFAULT_GEOMETRY));
  home();
  editor.select(all);
  stripButton("Distribute Horizontally")?.click();
  stripButton("Align Middles")?.click();
  await renderer.flush();
  const img = await renderer.exportRGBA();
  const path = output.replace(/(\.[^./]+)?$/, (ext) => `-multi${ext}`);
  await writeImage(path, img);
  editor.activeTool.set("hand");
  log(`selftest: multi-select OK in ${(performance.now() - t0).toFixed(0)}ms → ${path}`);
  return true;
}

