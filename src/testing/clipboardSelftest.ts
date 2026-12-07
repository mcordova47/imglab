import { clipboard, clipboardSettled, type Clip } from "../app/clipboard";
import { editor } from "../app/editor";
import { marqueeShape, pixelSelection, selectionRegion } from "../app/selection";
import { sourceFiles } from "../app/sources";
import { textSession } from "../app/textEditing";
import { emptyDocument, findLayer, setLayerProps, type ImageLayer, type Layer } from "../doc/document";
import { cropPixels } from "../doc/clipboard";
import type { Point } from "../doc/geometry";
import { regionCoverage } from "../doc/region";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import { allowPasteboardReads, pasteboardChangeCount } from "../io/pasteboard";
import type { Renderer } from "../render/Renderer";
import { getTool } from "../tools/registry";

/**
 * Copy, cut and paste on the 3000×3000 cover, through real key presses and the
 * marquee: an ellipse ⌘C then ⌘V (a layer with exactly those pixels, transparent
 * outside the ellipse, in the same place), ⌘⇧C (the composite), ⌘X on a photo
 * (hidden through its mask, one undo step), layers ⌘C/⌘V in the same document,
 * a new one and with none open, and ⌘C in the text tool's textarea (left to the
 * field). The pasteboard is written (its change count is checked; in tests Rust
 * swaps in a private, uniquely named pasteboard, so the user's is untouched) but
 * never read: the tests turn reading off, and ⌘V uses the app's clipboard
 * because the change count still matches its copy. Writes `<name>-clip.<ext>`.
 */
export async function clipboardSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  allowPasteboardReads(false);
  const fail = (msg: string) => {
    log(`selftest: FAIL clipboard: ${msg}`);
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
  const marquee = (shape: "rect" | "ellipse", a: Point, b: Point) => {
    editor.activeTool.set("marquee");
    marqueeShape.set(shape);
    const tool = getTool("marquee");
    const ev = (type: string, p: Point) => new PointerEvent(type, { ...client(p), button: 0, bubbles: true });
    const h = tool.onPointerDown?.(ev("pointerdown", a));
    for (let i = 1; i <= 10; i++) h?.move?.(ev("pointermove", { x: a.x + ((b.x - a.x) * i) / 10, y: a.y + ((b.y - a.y) * i) / 10 }));
    h?.up?.(ev("pointerup", b));
  };
  const key = (k: string, mods: { metaKey?: boolean; shiftKey?: boolean } = {}, target: EventTarget = window) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }));
  /** Wait (up to ~5 s) for `cond`, e.g. an async paste to land. */
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 50 && !cond(); i++) await frame();
    return cond();
  };
  const children = () => docStore.get().root.children;
  const layer = <T extends Layer = Layer>(id: string) => findLayer(docStore.get().root, id) as T;
  const oneStep = (what: string, before: unknown) => {
    const after = docStore.get();
    docStore.undo();
    const undone = docStore.get() === before;
    docStore.redo();
    return undone && docStore.get() === after ? true : fail(`${what} should be one undo step`);
  };
  /** ⌘V (or ⌘⇧V), waiting for the new layers; returns their ids. */
  const pasteKey = async (shift = false) => {
    const before = docStore.get();
    const count = children().length;
    key("v", { metaKey: true, shiftKey: shift });
    if (!(await until(() => children().length > count))) return null;
    return oneStep("a paste", before) ? editor.selection.get() : null;
  };
  /** Largest channel difference between two RGBA buffers. */
  const maxDiff = (a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) => {
    let d = a.length === b.length ? 0 : 255;
    for (let i = 0; i < a.length && d < 255; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
    return d;
  };
  /** Like maxDiff, for straight alpha: colour counts in proportion to alpha (a transparent pixel's colour is anything). */
  const alphaDiff = (a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) => {
    if (a.length !== b.length) return 255;
    let d = 0;
    for (let i = 0; i < a.length; i += 4) {
      const w = Math.min(a[i + 3], b[i + 3]) / 255;
      d = Math.max(d, Math.abs(a[i + 3] - b[i + 3]));
      for (let c = 0; c < 3; c++) d = Math.max(d, Math.round(Math.abs(a[i + c] - b[i + c]) * w));
    }
    return d;
  };
  const pixels = (c: Clip | null) => (c?.kind === "pixels" ? c : null);

  await editor.openPath(input);
  const photo = children()[0] as ImageLayer;
  const { width, height } = docStore.get().canvas!;
  await frames(2);

  // ── An ellipse: ⌘C, then ⌘V gives a layer with exactly those pixels, in place ──
  editor.select([photo.id]);
  marquee("ellipse", { x: 600, y: 700 }, { x: 1800, y: 1500 });
  const region = selectionRegion(pixelSelection.get());
  if (!region || region.kind !== "ellipse") return fail(`the marquee made ${JSON.stringify(pixelSelection.get())}`);
  const countBefore = await pasteboardChangeCount();
  let t0 = performance.now();
  key("c", { metaKey: true });
  await clipboardSettled();
  const copyMs = performance.now() - t0;
  const clip = pixels(clipboard.get());
  if (!clip) return fail("⌘C with a selection should copy pixels");
  const r = clip.rect;
  if (r.x !== 600 || r.y !== 700 || r.width !== 1200 || r.height !== 800 || clip.image.width !== 1200) return fail(`copied rect ${JSON.stringify(r)}`);
  if (typeof clip.changeCount !== "number" || clip.changeCount <= countBefore) return fail(`copying should write the pasteboard (change count ${countBefore} → ${clip.changeCount})`);
  // Alpha is the ellipse's coverage (the photo is opaque) and colour the photo's.
  const full = await renderer.exportRGBA();
  let alphaErr = 0;
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      const want = Math.round(255 * regionCoverage(region, r.x + x + 0.5, r.y + y + 0.5));
      alphaErr = Math.max(alphaErr, Math.abs(clip.image.data[(y * r.width + x) * 4 + 3] - want));
    }
  }
  const fromExport = cropPixels(full.data, width, r);
  let colourErr = 0;
  for (let i = 0; i < fromExport.length; i += 4) {
    if (clip.image.data[i + 3] < 255) continue;
    for (let c = 0; c < 3; c++) colourErr = Math.max(colourErr, Math.abs(clip.image.data[i + c] - fromExport[i + c]));
  }
  const corner = clip.image.data[3];
  log(`selftest: copied a ${r.width}×${r.height} ellipse in ${copyMs.toFixed(0)}ms (pasteboard write included); alpha off by ≤${alphaErr}, colour by ≤${colourErr}, corner alpha ${corner}; test pasteboard change count ${countBefore} → ${clip.changeCount}`);
  if (alphaErr > 1 || colourErr > 1 || corner !== 0) return fail("the copy should be the photo's pixels with the ellipse as alpha");

  t0 = performance.now();
  const pastedIds = await pasteKey();
  const pasteMs = performance.now() - t0;
  const pasted = pastedIds && layer<ImageLayer>(pastedIds[0]);
  if (!pasted || pasted.kind !== "image" || pastedIds.length !== 1) return fail("⌘V should add one image layer and select it");
  const t = pasted.transform;
  if (t.x !== 1200 || t.y !== 1100 || t.scaleX !== 1 || t.rotation !== 0 || pasted.source.width !== 1200 || children()[1]?.id !== pasted.id) {
    return fail(`the pasted layer should sit where the area was copied, above the photo (${JSON.stringify(t)})`);
  }
  if (!sourceFiles.has(pasted.source.id)) return fail("pasted pixels should be kept as a source file (saved in projects)");
  // With the photo hidden, the canvas shows exactly the copied pixels in the same place.
  docStore.update((d) => setLayerProps(d, photo.id, { visible: false }));
  await renderer.flush();
  const alone = await renderer.readCanvas(null, r);
  const diff = alphaDiff(alone.data, clip.image.data);
  const outside = await renderer.readPixel(r.x + 5, r.y + 5);
  log(`selftest: ⌘V in ${pasteMs.toFixed(0)}ms; pasted layer vs copied pixels: max difference ${diff}; outside the ellipse alpha ${outside?.[3]}`);
  if (diff > 1 || outside?.[3] !== 0) return fail("the pasted layer should show exactly the copied pixels, where they were");
  docStore.undo(); // the photo visible again
  await renderer.flush();
  await writeImage(output.replace(/(\.[^./]+)?$/, "-clip$1"), await renderer.exportRGBA());

  // ── ⌘⇧C copies the composite; ⌘C the focused layer alone ──
  docStore.update((d) => setLayerProps(d, pasted.id, { opacity: 0.5, blend: "difference" }));
  marquee("rect", { x: 1000, y: 1000 }, { x: 1400, y: 1300 });
  const sel = selectionRegion(pixelSelection.get())!;
  editor.select([pasted.id]);
  key("c", { metaKey: true });
  await clipboardSettled();
  const layerOnly = pixels(clipboard.get())!;
  key("C", { metaKey: true, shiftKey: true });
  await clipboardSettled();
  const merged = pixels(clipboard.get())!;
  await renderer.flush();
  const shown = cropPixels((await renderer.exportRGBA()).data, width, merged.rect);
  const mr = merged.rect;
  for (let i = 3; i < shown.length; i += 4) {
    const p = (i - 3) / 4;
    shown[i] = Math.round(shown[i] * regionCoverage(sel, mr.x + (p % mr.width) + 0.5, mr.y + Math.floor(p / mr.width) + 0.5));
  }
  const mergedDiff = alphaDiff(merged.image.data, shown);
  const layerVsMerged = maxDiff(layerOnly.image.data, merged.image.data);
  log(`selftest: ⌘⇧C vs the exported composite: max difference ${mergedDiff}; ⌘C of the layer differs from it by up to ${layerVsMerged}`);
  if (merged === layerOnly || mergedDiff > 1 || layerVsMerged < 40) return fail("⌘⇧C should copy what's visible, and ⌘C the layer alone");
  if (regionCoverage(sel, 1200, 1150) !== 1 || layerOnly.image.data[3] !== 255) return fail("a rect copy at full opacity should be opaque");

  // ── ⌘X on the photo: hidden through its mask, one undo step; the clipboard has what was there ──
  editor.select([photo.id]);
  marquee("rect", { x: 200, y: 200 }, { x: 500, y: 600 });
  const beforeCut = docStore.get();
  const before = await renderer.readPixel(350, 400);
  key("x", { metaKey: true });
  if (!oneStep("⌘X", beforeCut)) return false;
  await clipboardSettled();
  const cutClip = pixels(clipboard.get());
  const maskOps = layer(photo.id).mask?.ops ?? [];
  await renderer.flush();
  const after = await renderer.readPixel(350, 400);
  const inClip = cutClip && [...cutClip.image.data.slice((200 * 300 + 150) * 4, (200 * 300 + 150) * 4 + 4)];
  log(`selftest: ⌘X: mask ops ${maskOps.length}, pixel before ${before}, after ${after}, in the clipboard ${inClip}`);
  if (maskOps.length !== 1 || maskOps[0].type !== "fill" || after?.[3] !== 0 || !inClip || maxDiff(Uint8Array.from(inClip), Uint8Array.from(before!)) > 1) {
    return fail("⌘X on a photo should copy the area, then hide it through the mask");
  }

  // ── Layers: ⌘C/⌘V without a selection, same document ──
  key("d", { metaKey: true });
  docStore.update((d) => setLayerProps(d, pasted.id, { opacity: 1, blend: "normal" }));
  editor.select([photo.id, pasted.id]);
  key("c", { metaKey: true });
  const layersClip = clipboard.get();
  if (layersClip?.kind !== "layers" || layersClip.layers.length !== 2) return fail("⌘C without a selection should copy the selected layers");
  await clipboardSettled();
  const layerCount = await pasteboardChangeCount();
  if (clipboard.get()?.changeCount !== layerCount) return fail("copying layers should write the pasteboard too");
  const copies = await pasteKey();
  if (copies?.length !== 2) return fail(`⌘V should paste both layers (got ${copies})`);
  const [photoCopy, pastedCopy] = copies.map((id) => layer(id));
  if (
    photoCopy?.kind !== "image" ||
    photoCopy.source.id !== photo.source.id ||
    !photoCopy.mask ||
    pastedCopy?.name !== "Pasted" ||
    children().slice(-2).map((l) => l.id).join() !== copies.join()
  ) {
    return fail("pasted layers should be copies (same sources, masks) on top, in order");
  }

  // ── …into a new document: the images come along ──
  const reference = await renderer.readPixel(1500, 2500);
  editor.newCanvas(width, height);
  await frames(1);
  const intoNew = await pasteKey();
  const newPhoto = intoNew && layer<ImageLayer>(intoNew[0]);
  if (!newPhoto || newPhoto.kind !== "image" || newPhoto.source.id === photo.source.id || !renderer.hasSource(newPhoto.source.id) || !sourceFiles.has(newPhoto.source.id)) {
    return fail("layers pasted into a new document should bring their images (as new sources)");
  }
  await renderer.flush();
  const there = await renderer.readPixel(1500, 2500);
  log(`selftest: layers pasted into a new document: ${intoNew!.length} layers; pixel ${there} (was ${reference})`);
  if (!there || !reference || maxDiff(Uint8Array.from(there), Uint8Array.from(reference)) > 1) return fail("the pasted photo should look the same in the new document");

  // ── …and with no document open: one is made, the size the layers came from ──
  docStore.reset(emptyDocument());
  await frames(1);
  key("v", { metaKey: true });
  await until(() => children().length === 2);
  log(`selftest: ⌘V with no document: canvas ${docStore.get().canvas?.width}×${docStore.get().canvas?.height}, ${children().length} layers`);
  if (docStore.get().canvas?.width !== width || children().length !== 2) return fail("⌘V with no document should make one with the layers");

  // ── ⌘C in the text tool's textarea is the field's, not a layer copy ──
  editor.select([children()[0].id]);
  editor.activeTool.set("text");
  await frames(1);
  const textTool = getTool("text");
  textTool.onPointerDown?.(new PointerEvent("pointerdown", { ...client({ x: 1500, y: 700 }), button: 0 }));
  await frames(2);
  const area = document.querySelector<HTMLTextAreaElement>(".text-editor");
  if (!area || !textSession.get()) return fail("the text tool should open its editor");
  area.value = "hello";
  area.dispatchEvent(new Event("input", { bubbles: true }));
  area.select();
  const clipBefore = clipboard.get();
  const docBefore = docStore.get();
  key("c", { metaKey: true }, area);
  key("x", { metaKey: true }, area);
  await clipboardSettled();
  const untouched = clipboard.get() === clipBefore && docStore.get() === docBefore;
  area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await frames(1);
  log(`selftest: ⌘C/⌘X in the text editor left the clipboard and layers alone: ${untouched}`);
  if (!untouched) return fail("⌘C/⌘X in a text field should be left to the field");
  editor.activeTool.set("hand");
  allowPasteboardReads(true);
  log("selftest: clipboard OK");
  return true;
}
