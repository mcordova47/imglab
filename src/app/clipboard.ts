import {
  cropPixels,
  layerSources,
  layersToCopy,
  opaqueBounds,
  pasteLayers,
  pastedPixelsTransform,
  selectionRect,
  useInternalClipboard,
  type PixelRect,
} from "../doc/clipboard";
import { addLayerAbove, findLayer, imageLayer, newUid, placedImageLayer, ROOT_ID, type ImageRef, type Layer } from "../doc/document";
import { paintOpsOf } from "../doc/paint";
import { docStore } from "../doc/store";
import { decodeBytes, isImagePath, log } from "../io/files";
import { pasteboardChangeCount, readPasteboardFiles, readPasteboardImage, writePasteboardImage } from "../io/pasteboard";
import type { RGBAImage } from "../render/Renderer";
import { editor } from "./editor";
import { Observable } from "./observable";
import { paintTarget } from "./paintTarget";
import { hasSelection, pixelSelection, selectionRegion } from "./selection";
import { sourceFiles, type SourceFile } from "./sources";

/**
 * Copy, cut and paste (the commands are in src/commands/clipboard.command.ts).
 *
 * Two clipboards. The app's own keeps exactly what was copied: pixels with their
 * place on the canvas, or whole layers with the files of their images (so they
 * paste into another document too). Every copy also writes a PNG to the macOS
 * pasteboard, for other apps, and remembers the pasteboard's change count after
 * writing. ⌘V pastes the app's clipboard while that count is unchanged (nothing
 * was copied anywhere since), so imglab to imglab stays lossless; otherwise it
 * reads the pasteboard, which only ever happens on the user's ⌘V (see
 * src/io/pasteboard.ts).
 */

export type Clip =
  | {
      kind: "pixels";
      image: ImageData;
      /** Where they were on the canvas. */
      rect: PixelRect;
      /** The pasteboard's change count after our write; undefined while writing, null if unknown. */
      changeCount?: number | null;
      /** The source made by the last paste, reused while its document is open. */
      pasted?: { ref: ImageRef; file: SourceFile };
    }
  | {
      kind: "layers";
      /** Bottom to top. */
      layers: readonly Layer[];
      /** The canvas they came from (a paste with no document open makes one this size). */
      canvas: { width: number; height: number };
      /** Their image files by source id, to add them again in another document. */
      files: ReadonlyMap<string, SourceFile>;
      changeCount?: number | null;
      /** Sources added again by a paste in another document: old id → new ref. */
      readded: Map<string, ImageRef>;
    };

/** The app's clipboard. */
export const clipboard = new Observable<Clip | null>(null);

/** The last copy's work (pixels read back, pasteboard written); a paste waits for it. */
let pending: Promise<unknown> = Promise.resolve();
export async function clipboardSettled(): Promise<void> {
  // A copy chains its pasteboard write once the pixels are read: wait for both.
  for (let p = pending; ; p = pending) {
    await p.catch(() => undefined);
    if (p === pending) return;
  }
}

const imageData = (img: RGBAImage) =>
  new ImageData(new Uint8ClampedArray(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.data.byteLength), img.width, img.height);

/** Write to the pasteboard and remember its change count; failures only reach the log. */
async function writeSystem(clip: Clip, image: RGBAImage) {
  let count: number | null = null;
  try {
    count = await writePasteboardImage(image, clip.kind === "layers");
  } catch (e) {
    log(`Couldn't write to the pasteboard: ${e}`);
    count = await pasteboardChangeCount().catch(() => null);
  }
  if (clipboard.get() === clip) clipboard.set({ ...clip, changeCount: count });
}

/**
 * The layer a pixel copy reads, as the canvas draws it but at full opacity and
 * normal blend: the layer whose mask is targeted, or the focused layer. Null for
 * the whole image (then a copy takes the composite).
 */
function pixelSourceLayer(): Layer | null {
  const doc = docStore.get();
  const target = paintTarget.get();
  const id = target && paintOpsOf(doc, target) ? target.layerId : editor.focusedLayer().id;
  const layer = findLayer(doc.root, id);
  if (!layer || layer.id === ROOT_ID) return null;
  return { ...layer, visible: true, opacity: 1, blend: "normal" };
}

/** The layers a layer copy takes. */
export const copyableLayers = () => layersToCopy(docStore.get(), editor.selection.get());

/**
 * ⌘C / ⌘⇧C (`merged`). With pixels selected: the selected area of the layer (or,
 * merged, of the visible image), cut to the selection's bounds with its soft edge
 * as alpha. Without: the selected layers, or (merged) the whole visible canvas.
 * The pixels are read before this returns a promise, so the document can change
 * at once (a cut). Resolves when the clipboard holds the copy.
 */
export function copy(merged = false): Promise<boolean> {
  const renderer = editor.renderer.get();
  const doc = docStore.get();
  if (!renderer || !doc.canvas) return Promise.resolve(false);
  const canvas = doc.canvas;
  const region = selectionRegion(pixelSelection.get());
  if (region || merged) {
    const rect = region ? selectionRect(region, canvas) : { x: 0, y: 0, ...canvas };
    if (!rect) {
      editor.status.set("The selection is outside the canvas.");
      return Promise.resolve(false);
    }
    const source = merged ? null : pixelSourceLayer();
    const read = renderer.readCanvas(source && [source], rect, region);
    const done = read.then((img) => {
      const clip: Clip = { kind: "pixels", image: imageData(img), rect };
      clipboard.set(clip);
      pending = writeSystem(clip, img);
      return true;
    });
    pending = done;
    return done;
  }
  const layers = copyableLayers();
  if (!layers.length) return Promise.resolve(false);
  const files = new Map<string, SourceFile>();
  const missing: ImageRef[] = [];
  for (const ref of layerSources(layers)) {
    const file = sourceFiles.get(ref.id);
    if (file) files.set(ref.id, file);
    else missing.push(ref);
  }
  const clip: Clip = { kind: "layers", layers, canvas, files, readded: new Map() };
  clipboard.set(clip);
  // A flattened picture of them for other apps, trimmed to what they cover.
  const preview = renderer.readCanvas(layers, { x: 0, y: 0, ...canvas });
  const done = (async () => {
    // Pixels made in the app without a file (rare): keep them as PNG.
    for (const ref of missing) {
      try {
        const img = await renderer.readSource(ref.id);
        const c = new OffscreenCanvas(img.width, img.height);
        c.getContext("2d")!.putImageData(imageData(img), 0, 0);
        const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
        files.set(ref.id, { name: `${ref.name.replace(/\.[^.]+$/, "")}.png`, bytes, mime: "image/png" });
      } catch (e) {
        log(`Couldn't keep ${ref.name} for pasting: ${e}`);
      }
    }
    const full = await preview;
    const box = opaqueBounds(full.data, full.width, full.height);
    const image = box ? { data: cropPixels(full.data, full.width, box), width: box.width, height: box.height } : full;
    await writeSystem(clip, image);
    return true;
  })();
  pending = done;
  return Promise.resolve(true);
}

/** Add pixels as an image layer above the focused one (or a new document), and select it. */
async function pasteImage(image: ImageData, rect: PixelRect | null, inPlace: boolean, clip?: Clip & { kind: "pixels" }) {
  const name = "Pasted";
  if (!docStore.get().canvas) {
    await editor.openPixels(image, name);
    return;
  }
  // The same pixels pasted again in the same document share one source.
  const reuse = clip?.pasted && sourceFiles.get(clip.pasted.ref.id) === clip.pasted.file ? clip.pasted.ref : null;
  const ref = reuse ?? (await editor.addPixels(image, name));
  if (clip && !reuse && clipboard.get() === clip) {
    clipboard.set({ ...clip, pasted: { ref, file: sourceFiles.get(ref.id)! } });
  }
  const doc = docStore.get();
  const canvas = doc.canvas!;
  const layer = rect
    ? { ...imageLayer(ref, canvas), name, transform: pastedPixelsTransform(rect, canvas, inPlace) }
    : { ...placedImageLayer(doc, ref), name };
  const anchor = editor.focusedLayer().id;
  docStore.update((d) => addLayerAbove(d, layer, anchor));
  editor.select([layer.id]);
}

/** Paste copied layers above the focused one, adding their images again if this is another document. */
async function pasteLayerClip(clip: Clip & { kind: "layers" }) {
  const renderer = editor.renderer.get();
  if (!renderer) return;
  if (!docStore.get().canvas) editor.newCanvas(clip.canvas.width, clip.canvas.height);
  const map = new Map<string, ImageRef>();
  for (const ref of layerSources(clip.layers)) {
    const file = clip.files.get(ref.id);
    if (!file || (sourceFiles.get(ref.id) === file && renderer.hasSource(ref.id))) continue;
    const again = clip.readded.get(ref.id);
    if (again && sourceFiles.get(again.id) === file && renderer.hasSource(again.id)) {
      map.set(ref.id, again);
      continue;
    }
    const bitmap = await decodeBytes(file.bytes, file.mime);
    const id = newUid("src");
    renderer.addSource(id, bitmap);
    bitmap.close();
    sourceFiles.set(id, file);
    const next = { ...ref, id };
    clip.readded.set(ref.id, next);
    map.set(ref.id, next);
  }
  let ids: string[] = [];
  const anchor = editor.focusedLayer().id;
  docStore.update((d) => {
    const r = pasteLayers(d, clip.layers, anchor, map);
    ids = r.ids;
    return r.doc;
  });
  editor.select(ids);
}

/**
 * ⌘V / ⌘⇧V (`inPlace`). The app's clipboard if nothing was copied anywhere since;
 * otherwise what another app put on the pasteboard: image files (a Finder copy)
 * or an image. With no document open, the paste becomes one.
 */
export async function paste(inPlace = false) {
  if (!editor.renderer.get()) return;
  await clipboardSettled();
  const clip = clipboard.get();
  const count = await pasteboardChangeCount().catch(() => null);
  try {
    if (clip && useInternalClipboard(clip.changeCount, count)) {
      if (clip.kind === "layers") await pasteLayerClip(clip);
      else await pasteImage(clip.image, clip.rect, inPlace, clip);
      return;
    }
    const { files } = await readPasteboardFiles();
    const images = files.filter(isImagePath);
    if (images.length) return await editor.placePaths(images);
    const image = await readPasteboardImage();
    if (image) return await pasteImage(image, null, inPlace);
    editor.status.set(files.length ? "Only images can be pasted." : "There's no image to paste.");
  } catch (e) {
    editor.status.set(`Couldn't paste: ${e instanceof Error ? e.message : e}`);
    log(`Couldn't paste: ${e}`);
  }
}

export const canCopy = () => !!docStore.get().canvas && (hasSelection() || copyableLayers().length > 0);
