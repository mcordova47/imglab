import { invoke } from "@tauri-apps/api/core";
import type { RGBAImage } from "../render/Renderer";

/**
 * The macOS pasteboard, through Rust (src-tauri/src/clipboard.rs). Writing is
 * free; reading contents happens only on the user's ⌘V, because recent macOS
 * alerts the user when an app reads the pasteboard by itself. The change count
 * reads no contents.
 */

let readsAllowed = true;

/**
 * Tests turn reading off: they must never read the user's pasteboard. A paste
 * that would read it then throws (and fails the test) instead.
 */
export function allowPasteboardReads(on: boolean) {
  readsAllowed = on;
}

function guardRead() {
  if (!readsAllowed) throw new Error("Reading the system pasteboard is turned off (tests).");
}

/** Put an image on the pasteboard as PNG (marked as imglab layers if `layers`). Returns the new change count. */
export async function writePasteboardImage(image: RGBAImage, layers = false): Promise<number> {
  return invoke<number>("clipboard_write", image.data, {
    headers: { "x-width": String(image.width), "x-height": String(image.height), "x-layers": layers ? "1" : "0" },
  });
}

/** Goes up whenever anything is copied, in any app. */
export function pasteboardChangeCount(): Promise<number> {
  return invoke<number>("clipboard_change_count");
}

/** Files on the pasteboard (copied in Finder). Only on the user's ⌘V. */
export async function readPasteboardFiles(): Promise<{ files: string[]; imglabLayers: boolean }> {
  guardRead();
  const r = await invoke<{ files: string[]; imglab_layers: boolean }>("clipboard_read_files");
  return { files: r.files, imglabLayers: r.imglab_layers };
}

/** The pasteboard's image (PNG, TIFF…), decoded, or null. Only on the user's ⌘V. */
export async function readPasteboardImage(): Promise<ImageData | null> {
  guardRead();
  const buffer = await invoke<ArrayBuffer>("clipboard_read_image");
  return parseRawImage(buffer);
}

/** Width and height (u32 LE) then RGBA8, as Rust sends images; empty means none. */
export function parseRawImage(buffer: ArrayBuffer): ImageData | null {
  if (buffer.byteLength < 8) return null;
  const view = new DataView(buffer);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const data = new Uint8ClampedArray(buffer, 8);
  if (!width || !height || data.length !== width * height * 4) throw new Error("The pasted image doesn't match its size.");
  return new ImageData(data, width, height);
}
