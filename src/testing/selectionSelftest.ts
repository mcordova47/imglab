import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { maskView } from "../app/maskView";
import { paintTarget } from "../app/paintTarget";
import { marqueeShape, pixelSelection, selectionRegion } from "../app/selection";
import { findLayer, rotate90, setCrop, setGeometry, type Layer, type PaintLayer } from "../doc/document";
import { frameOf, type Point } from "../doc/geometry";
import { regionCoverage } from "../doc/region";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { getTool } from "../tools/registry";

/**
 * Selections on the 3000×3000 cover, through real pointer events on the marquee
 * and lasso tools, real key presses and the layers panel: a marquee then "Mask
 * from selection" (the photo shows only inside), a lasso with an ⌥-subtracted
 * lasso, ⌥Delete filling a paint layer and Delete erasing from it (not deleting
 * the layer), ⌘A/⌘D/⌘⇧I/Esc, Shift+M, the mask badge retargeting fills and ⌥-click
 * showing the mask, each edit one undo step; then all of it again on a document
 * turned 90°, straightened and cropped, checking the selection, the fill and the
 * marching ants land where the pointer drew. Writes `<name>-select.<ext>` and
 * `<name>-select-turned.<ext>`.
 */
export async function selectionSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL selections: ${msg}`);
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
  const rect = () => document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const client = (p: Point) => {
    const v = editor.canvasToView(p);
    return { clientX: rect().left + v.x, clientY: rect().top + v.y };
  };
  const pointer = (type: string, c: { clientX: number; clientY: number }, mods: { shiftKey?: boolean; altKey?: boolean } = {}) =>
    new PointerEvent(type, { ...c, button: 0, bubbles: true, ...mods });
  /** Drag the active tool through `path` (client positions), as the Viewport routes it. */
  const drag = (path: { clientX: number; clientY: number }[], mods: { shiftKey?: boolean; altKey?: boolean } = {}) => {
    const tool = getTool(editor.activeTool.get());
    const handlers = tool.onPointerDown?.(pointer("pointerdown", path[0], mods));
    for (const c of path.slice(1)) handlers?.move?.(pointer("pointermove", c, mods));
    handlers?.up?.(pointer("pointerup", path[path.length - 1], mods));
  };
  const line = (a: Point, b: Point, n = 20) =>
    Array.from({ length: n + 1 }, (_, i) => client({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));
  const loop = (c: Point, r: number, n = 120) =>
    Array.from({ length: n + 1 }, (_, i) => {
      const t = (i / n) * Math.PI * 2;
      return client({ x: c.x + r * Math.cos(t), y: c.y + r * 0.9 * Math.sin(t) + r * 0.08 * Math.sin(5 * t) });
    });
  const key = (k: string, mods: { metaKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}) =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }));
  /** Runs `fn` and checks it made exactly one undo step. */
  const oneStep = async (what: string, fn: () => unknown) => {
    const before = docStore.get();
    await fn();
    const after = docStore.get();
    if (after === before) return fail(`${what} didn't change the document`);
    docStore.undo();
    const undone = docStore.get() === before;
    docStore.redo();
    if (!undone || docStore.get() !== after) return fail(`${what} should be one undo step`);
    return true;
  };
  const pixel = async (p: Point) => (await renderer.readPixel(p.x, p.y))!;
  const layer = <T extends Layer = Layer>(id: string) => findLayer(docStore.get().root, id) as T;
  const ants = () => document.querySelector<HTMLCanvasElement>("canvas.selection-ants");
  const antsEdges = async () => {
    await frames(2);
    return Number(ants()?.dataset.edges ?? 0);
  };

  await editor.openPath(input);
  const photo = docStore.get().root.children[0];
  const { width, height } = docStore.get().canvas!;
  await frames(2);

  // ── Marquee, then Mask from selection (the Mask line's button) ──
  key("m");
  if (editor.activeTool.get() !== "marquee") return fail("M should select the marquee");
  await frames(1);
  if (!document.querySelector(".selection-strip")) return fail("the marquee should show its shape strip");
  marqueeShape.set("rect");
  drag(line({ x: 600, y: 700 }, { x: 1800, y: 1500 }));
  const steps = pixelSelection.get();
  const r0 = steps[0]?.op === "add" ? steps[0].shape : null;
  if (steps.length !== 1 || r0?.kind !== "rect" || Math.abs(r0.x - 600) > 0.5 || Math.abs(r0.width - 1200) > 0.5 || Math.abs(r0.height - 800) > 0.5) {
    return fail(`the marquee drag made ${JSON.stringify(steps)}`);
  }
  const edges = await antsEdges();
  if (!edges) return fail("no marching ants for the selection");
  log(`selftest: marquee selection ${r0.width}×${r0.height}, ${edges} ant pixels, outline found in ${ants()?.dataset.ms}ms (${ants()?.width}×${ants()?.height} device px)`);
  const fromSel = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".layer-mask-props button")].find((b) => /selection/i.test(b.textContent ?? ""));
  editor.select([photo.id]);
  await frames(1);
  if (!fromSel()) return fail("the Mask line should offer “From selection” while something is selected");
  let t0 = 0;
  let fillMs = 0;
  if (
    !(await oneStep("mask from selection", async () => {
      fromSel()!.click();
      t0 = performance.now();
      await renderer.flush();
      fillMs = performance.now() - t0;
    }))
  ) {
    return false;
  }
  if (pixelSelection.get().length) return fail("mask from selection should hand the selection to the mask (deselect)");
  const inside = await pixel({ x: 1200, y: 1100 });
  const outside = await pixel({ x: 300, y: 300 });
  // The right edge is at x = 1800: pixel 1799 is the last one in, 1800 the first out.
  const [lastIn, firstOut] = [await pixel({ x: 1799, y: 1100 }), await pixel({ x: 1800, y: 1100 })];
  log(
    `selftest: mask from selection on ${width}×${height}: drawn in ${fillMs.toFixed(1)}ms; alpha inside ${inside[3]}, outside ${outside[3]}, ` +
      `either side of the edge ${lastIn[3]} | ${firstOut[3]}`,
  );
  if (inside[3] !== 255 || outside[3] !== 0 || lastIn[3] < 250 || firstOut[3] > 5) return fail("the photo should show only inside the marquee");
  await renderer.flush();
  const masked = await renderer.exportRGBA();
  const out = output.replace(/(\.[^./]+)?$/, "-select$1");
  await writeImage(out, masked);
  log(`selftest: wrote ${out}`);
  docStore.undo(); // back to the plain photo

  // ── A paint layer: ⌘A then ⌥Delete fills it; lasso, ⌥-lasso, Delete erases a ring ──
  key("n", { metaKey: true, shiftKey: true });
  await frames(1);
  const paint = docStore.get().root.children[1];
  if (paint?.kind !== "paint") return fail("⌘⇧N should add a paint layer");
  key("a", { metaKey: true });
  if (pixelSelection.get()[0]?.op !== "add") return fail("⌘A should select everything");
  foregroundColor.set("#ff8800");
  if (!(await oneStep("⌥Delete", () => key("Backspace", { altKey: true })))) return false;
  if (layer<PaintLayer>(paint.id).paint.length !== 1) return fail("⌥Delete should fill the paint layer");

  key("l");
  if (editor.activeTool.get() !== "lasso") return fail("L should select the lasso");
  const c = { x: 1500, y: 1500 };
  drag(loop(c, 1000));
  drag(loop(c, 450), { altKey: true });
  const ring = pixelSelection.get();
  if (ring.length !== 2 || ring[0].op !== "add" || ring[1].op !== "subtract") return fail(`lasso then ⌥-lasso made ${JSON.stringify(ring.map((s) => s.op))}`);
  const region = selectionRegion(ring)!;
  const pts = ring.map((s) => (s.op !== "invert" && s.shape.kind === "polygon" ? s.shape.points.length / 2 : 0));
  if (regionCoverage(region, c.x, c.y) !== 0 || regionCoverage(region, c.x + 720, c.y) !== 1) return fail("the subtracted lasso should leave a ring");
  log(`selftest: lasso ring: ${pts.join(" and ")} points after thinning (from 121 each)`);
  let eraseMs = 0;
  const erase = async () => {
    key("Backspace");
    t0 = performance.now();
    await renderer.flush();
    eraseMs = performance.now() - t0;
  };
  if (!(await oneStep("Delete with a selection", erase))) return false;
  await renderer.flush();
  if (!layer(paint.id)) return fail("Delete with a selection must not delete the layer");
  const ops = layer<PaintLayer>(paint.id).paint;
  if (ops.length !== 2 || ops[1].type !== "fill" || ops[1].mode !== "erase") return fail("Delete should erase the selection from the paint layer");
  const [centre, ringPx, corner] = [await pixel(c), await pixel({ x: c.x + 720, y: c.y }), await pixel({ x: 100, y: 100 })];
  const orange = (p: number[]) => p[0] > 240 && Math.abs(p[1] - 0x88) < 3 && p[2] < 3;
  log(`selftest: erasing the ring ${eraseMs.toFixed(1)}ms; centre ${centre}, ring ${ringPx}, corner ${corner}`);
  if (!orange(centre) || orange(ringPx) || !orange(corner)) return fail("the ring should be erased from the orange paint, and only the ring");

  // ── ⌘D, ⌘⇧I, Esc, Shift+M; Delete without a selection deletes the layer again ──
  key("d", { metaKey: true });
  if (pixelSelection.get().length) return fail("⌘D should deselect");
  key("a", { metaKey: true });
  key("i", { metaKey: true, shiftKey: true });
  const inv = pixelSelection.get();
  if (inv.length !== 2 || inv[1].op !== "invert") return fail("⌘⇧I should invert");
  key("i", { metaKey: true, shiftKey: true });
  if (pixelSelection.get().length !== 1) return fail("⌘⇧I twice should give the selection back");
  key("m");
  key("Escape");
  if (pixelSelection.get().length) return fail("Esc should deselect with a selection tool active");
  key("M", { shiftKey: true });
  if (marqueeShape.get() !== "ellipse") return fail("Shift+M should switch the marquee to an ellipse");
  editor.select([paint.id]);
  key("Backspace");
  if (layer(paint.id)) return fail("with nothing selected, Delete should delete the layer as before");
  docStore.undo();
  if (!layer(paint.id)) return fail("undo should bring the layer back");

  // ── The mask badge: clicking it sends fills to the mask; the row sends them back ──
  editor.select([photo.id]);
  drag(line({ x: 300, y: 300 }, { x: 2700, y: 2700 })); // an ellipse
  await frames(1);
  fromSel()!.click(); // the photo now has a mask showing the ellipse
  await frames(2);
  const badge = () =>
    [...document.querySelectorAll<HTMLElement>(".layer-row")].find((r) => r.textContent?.includes(photo.name))?.querySelector<HTMLElement>(".layer-mask");
  if (!badge()) return fail("the photo's row should show its mask badge");
  editor.select([paint.id]);
  badge()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await frames(1);
  const target = paintTarget.get();
  if (target?.layerId !== photo.id || !target.mask || editor.selection.get()[0] !== photo.id) return fail("clicking the badge should select the layer and target its mask");
  if (!badge()!.classList.contains("targeted")) return fail("the targeted badge should be highlighted");
  // The brush (src/tools/brushTool.tsx) paints into the targeted mask too, not the paint layer.
  {
    const maskOps = layer(photo.id).mask!.ops.length;
    const paintBefore = layer<PaintLayer>(paint.id).paint;
    const layerCount = docStore.get().root.children.length;
    editor.activeTool.set("brush");
    await frames(1);
    if (!(await oneStep("a brush stroke on the targeted mask", () => drag(line({ x: 800, y: 1500 }, { x: 2200, y: 1500 }))))) return false;
    const strokes = layer(photo.id).mask!.ops;
    if (
      strokes.length !== maskOps + 1 ||
      strokes[strokes.length - 1].type !== "stroke" ||
      layer<PaintLayer>(paint.id).paint !== paintBefore ||
      docStore.get().root.children.length !== layerCount
    ) {
      return fail("after clicking the mask badge, a brush stroke should paint into that mask");
    }
    log(`selftest: brush stroke after clicking the mask badge went into the mask (${maskOps} → ${strokes.length} mask ops)`);
    docStore.undo();
    editor.activeTool.set("marquee");
    await frames(1);
  }
  marqueeShape.set("rect");
  drag(line({ x: 1300, y: 1300 }, { x: 1700, y: 1700 }));
  const paintOps = layer<PaintLayer>(paint.id).paint;
  if (!(await oneStep("Delete on the mask", () => key("Delete")))) return false;
  if (layer(photo.id).mask!.ops.length !== 2 || layer<PaintLayer>(paint.id).paint !== paintOps) return fail("with the badge targeted, Delete should hide on the mask");
  const row = [...document.querySelectorAll<HTMLElement>(".layer-row")].find((r) => r.textContent?.includes(photo.name))!;
  row.querySelector(".layer-name")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await frames(1);
  if (paintTarget.get() || badge()!.classList.contains("targeted")) return fail("clicking the row should target the layer again");

  // ⌥-click the badge: the canvas shows the mask as greyscale until it's clicked again.
  badge()!.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
  await frames(1);
  if (maskView.get() !== photo.id) return fail("⌥-click on the badge should show the mask");
  const [mIn, mHole, mOut] = [await pixel({ x: 1500, y: 600 }), await pixel({ x: 1500, y: 1500 }), await pixel({ x: 150, y: 150 })];
  log(`selftest: mask shown as greyscale: inside ${mIn}, hidden square ${mHole}, outside ${mOut}`);
  if (mIn[0] !== 255 || mHole[0] !== 0 || mOut[0] !== 0 || mIn[3] !== 255) return fail("the mask view should be white where shown and black where hidden");
  badge()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await frames(1);
  if (maskView.get() !== null) return fail("clicking the badge again should go back to the image");
  paintTarget.set(null);

  // ── Turned 90°, straightened 12° and cropped: the pointer, the fill and the ants agree ──
  key("d", { metaKey: true });
  docStore.update((d) => {
    const turned = setGeometry(rotate90(d, 1), { ...rotate90(d, 1).geometry, straighten: 12 });
    const { fw, fh } = frameOf(turned.geometry, width, height);
    return setCrop(turned, { x: fw * 0.15, y: fh * 0.15, width: fw * 0.7, height: fh * 0.7 });
  });
  await frames(2);
  const paintLayerNow = layer<PaintLayer>(paint.id);
  editor.select([paint.id]);
  // A screen-aligned box: on the straightened canvas it's a rotated rectangle (a polygon).
  const r = rect();
  const a = { clientX: r.left + r.width * 0.35, clientY: r.top + r.height * 0.35 };
  const b = { clientX: r.left + r.width * 0.6, clientY: r.top + r.height * 0.55 };
  editor.activeTool.set("marquee");
  const path = Array.from({ length: 11 }, (_, i) => ({ clientX: a.clientX + ((b.clientX - a.clientX) * i) / 10, clientY: a.clientY + ((b.clientY - a.clientY) * i) / 10 }));
  drag(path);
  const turnedSel = pixelSelection.get();
  const shape = turnedSel[0]?.op === "add" ? turnedSel[0].shape : null;
  if (shape?.kind !== "polygon") return fail(`a marquee on a straightened document should be a polygon, got ${shape?.kind}`);
  const mid = editor.clientToCanvas((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  const justOut = editor.clientToCanvas(b.clientX + 3, (a.clientY + b.clientY) / 2);
  const justIn = editor.clientToCanvas(b.clientX - 3, (a.clientY + b.clientY) / 2);
  const reg = selectionRegion(turnedSel)!;
  if (regionCoverage(reg, mid.x, mid.y) !== 1 || regionCoverage(reg, justOut.x, justOut.y) !== 0 || regionCoverage(reg, justIn.x, justIn.y) !== 1) {
    return fail("the selection should be exactly where the pointer drew on screen");
  }
  // The ants run along the drawn box: on its corners, not in its middle.
  await frames(2);
  const antsCtx = ants()!.getContext("2d")!;
  const dpr = window.devicePixelRatio;
  const antAt = (cx: number, cy: number) => {
    const d = antsCtx.getImageData(Math.round((cx - r.left) * dpr) - 2, Math.round((cy - r.top) * dpr) - 2, 5, 5).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
    return false;
  };
  if (!antAt(a.clientX, a.clientY) || !antAt(b.clientX, b.clientY) || antAt((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)) {
    return fail("the marching ants should follow the box on a turned, cropped document");
  }
  // ⌥Delete on the paint layer, then the result where the box was.
  foregroundColor.set("#2050ff");
  if (!(await oneStep("⌥Delete on a turned document", () => key("Delete", { altKey: true })))) return false;
  if (layer<PaintLayer>(paint.id).paint.length !== paintLayerNow.paint.length + 1) return fail("⌥Delete should fill the paint layer");
  const blueIn = await pixel(mid);
  const notBlue = await pixel(justOut);
  log(`selftest: turned + straightened + cropped: fill inside ${blueIn}, just outside ${notBlue}`);
  if (blueIn[2] < 250 || blueIn[0] > 40 || (notBlue[2] > 250 && notBlue[0] < 40)) return fail("the fill should land exactly in the box drawn on screen");
  await renderer.flush();
  const turnedOut = output.replace(/(\.[^./]+)?$/, "-select-turned$1");
  await writeImage(turnedOut, await renderer.exportRGBA());
  log(`selftest: wrote ${turnedOut}`);
  key("d", { metaKey: true });
  editor.activeTool.set("hand");
  log("selftest: selections OK");
  return true;
}
