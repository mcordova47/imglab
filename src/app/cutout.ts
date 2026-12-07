import { invoke } from "@tauri-apps/api/core";
import { setCutoutMask } from "../doc/cutout";
import { findLayer, layerLabel, type ImageLayer } from "../doc/layers";
import { docStore } from "../doc/store";
import { log } from "../io/files";
import { editor } from "./editor";
import { Observable } from "./observable";
import { sourceFiles } from "./sources";

/**
 * "Remove background": Vision (on-device, see src-tauri/src/cutout.rs) finds the
 * subject of an image layer, and the layer gets a mask that hides everything else
 * (see src/doc/cutout.ts). The mask's pixels are kept as a source, so projects
 * save them, and the whole change is one undo step.
 */

/** The id of the layer whose background is being removed, while it runs. */
export const cutoutBusy = new Observable<string | null>(null);

/** The image layer "Remove background" would work on: the one selected layer, if it's an image. */
export function cutoutTarget(): ImageLayer | null {
  const layers = editor.selectedLayers();
  return layers.length === 1 && layers[0].kind === "image" ? layers[0] : null;
}

export const canRemoveBackground = () => !!cutoutTarget() && !cutoutBusy.get();

/** A soft single-channel mask, as Vision returns it. */
export interface SubjectMask {
  width: number;
  height: number;
  /** One byte per pixel, 0 hides, 255 keeps. */
  data: Uint8Array;
}

/** Parse the Rust answer: empty for no subject, else width, height (u32 LE) and the bytes. */
export function parseSubjectMask(buffer: ArrayBuffer): SubjectMask | null {
  if (buffer.byteLength === 0) return null;
  const view = new DataView(buffer);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const data = new Uint8Array(buffer, 8);
  if (data.length !== width * height) throw new Error("The mask doesn't match its size.");
  return { width, height, data };
}

/** Grey levels as opaque RGBA (what a mask's raster op draws). */
export function maskImage(mask: SubjectMask): ImageData {
  const rgba = new Uint8ClampedArray(mask.width * mask.height * 4);
  for (let i = 0, j = 0; i < mask.data.length; i++, j += 4) {
    const v = mask.data[i];
    rgba[j] = rgba[j + 1] = rgba[j + 2] = v;
    rgba[j + 3] = 255;
  }
  return new ImageData(rgba, mask.width, mask.height);
}

/** Ask Vision for the subject of a layer's pixels: its original file, or else its decoded pixels. */
async function subjectMask(layer: ImageLayer): Promise<SubjectMask | null> {
  const file = sourceFiles.get(layer.source.id);
  if (file) return parseSubjectMask(await invoke<ArrayBuffer>("subject_mask", file.bytes));
  const renderer = editor.renderer.get();
  if (!renderer) throw new Error("The renderer isn't ready.");
  const pixels = await renderer.readSource(layer.source.id);
  const answer = await invoke<ArrayBuffer>("subject_mask", pixels.data, {
    headers: { "x-width": String(pixels.width), "x-height": String(pixels.height) },
  });
  return parseSubjectMask(answer);
}

/** Cut out the subject of the selected image layer (or `layerId`). Resolves to true if a mask was made. */
export async function removeBackground(layerId = cutoutTarget()?.id): Promise<boolean> {
  const found = layerId ? findLayer(docStore.get().root, layerId) : null;
  if (!found || found.kind !== "image" || cutoutBusy.get()) return false;
  const layer = found;
  const name = layerLabel(layer);
  cutoutBusy.set(layer.id);
  editor.status.set(`Removing the background of “${name}”…`);
  const start = performance.now();
  try {
    const mask = await subjectMask(layer);
    const visionDone = performance.now();
    if (!mask) {
      editor.status.set(`No subject found in “${name}”.`);
      return false;
    }
    // The layer may have gone, or show other pixels, while Vision worked (an undo, say).
    const now = findLayer(docStore.get().root, layer.id);
    if (!now || now.kind !== "image" || now.source.id !== layer.source.id) {
      editor.status.set("");
      return false;
    }
    const ref = await editor.addPixels(maskImage(mask), `${layer.source.name} cutout`);
    docStore.update((d) => setCutoutMask(d, layer.id, ref));
    const ms = (t: number) => `${Math.round(t)} ms`;
    log(
      `cutout: ${mask.width}×${mask.height} mask, Vision ${ms(visionDone - start)}, stored ${ms(performance.now() - visionDone)}`,
    );
    editor.status.set(`Removed the background of “${name}”. Paint on the mask to refine it.`);
    return true;
  } catch (e) {
    editor.status.set(`Couldn't remove the background: ${e instanceof Error ? e.message : e}`);
    return false;
  } finally {
    cutoutBusy.set(null);
  }
}
