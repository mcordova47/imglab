import { invoke } from "@tauri-apps/api/core";
import { message, open, save } from "@tauri-apps/plugin-dialog";
import type { RGBAImage } from "../render/Renderer";

const MIME_BY_EXT: Record<string, string> = {
  heic: "image/heic",
  heif: "image/heif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
};
export const IMAGE_EXTENSIONS = Object.keys(MIME_BY_EXT);

const extension = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";
export const fileName = (path: string) => path.split("/").pop() ?? path;
export const isImagePath = (path: string) => extension(path) in MIME_BY_EXT;
export const mimeForPath = (path: string) => MIME_BY_EXT[extension(path)] ?? "";

/** imglab projects (see src/io/project.ts). */
export const PROJECT_EXTENSION = "imglab";
export const isProjectPath = (path: string) => extension(path) === PROJECT_EXTENSION;

/** Send a message to the terminal running the app (and the devtools console). */
export function log(message: string) {
  console.log(message);
  invoke("log", { message }).catch(() => {});
}

export async function pickImagePath(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Images", extensions: IMAGE_EXTENSIONS }],
  });
  return typeof picked === "string" ? picked : null;
}

/** For ⌘O: images or projects. */
export async function pickOpenPath(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Images and projects", extensions: [...IMAGE_EXTENSIONS, PROJECT_EXTENSION] }],
  });
  return typeof picked === "string" ? picked : null;
}

export async function pickProjectSavePath(name: string): Promise<string | null> {
  const base = name.replace(/\.[^.]+$/, "");
  return save({
    defaultPath: `${base}.${PROJECT_EXTENSION}`,
    filters: [{ name: "imglab project", extensions: [PROJECT_EXTENSION] }],
  });
}

/** Ask before losing unsaved changes. Closing the dialog counts as Cancel. */
export async function askSaveChanges(name: string): Promise<"save" | "discard" | "cancel"> {
  const SAVE = "Save";
  const DISCARD = "Don't Save";
  const answer = await message(`Do you want to save the changes to “${name}”?`, {
    title: "Unsaved changes",
    kind: "warning",
    buttons: { yes: SAVE, no: DISCARD, cancel: "Cancel" },
  });
  return answer === SAVE || answer === "Yes" ? "save" : answer === DISCARD || answer === "No" ? "discard" : "cancel";
}

export async function readFile(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }));
}

/** Write raw bytes to a file, replacing it atomically. */
export async function writeFile(path: string, bytes: Uint8Array): Promise<void> {
  await invoke("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
}

/**
 * Decode encoded image bytes with the system's decoders (WebKit → ImageIO), which
 * handles HEIC from iPhones and applies EXIF orientation.
 */
export function decodeBytes(bytes: Uint8Array, mime: string): Promise<ImageBitmap> {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime });
  return createImageBitmap(blob, { imageOrientation: "from-image", premultiplyAlpha: "none" });
}

/** Read and decode an image file, keeping its original bytes (to save in projects). */
export async function loadImage(path: string): Promise<{ bitmap: ImageBitmap; bytes: Uint8Array; mime: string }> {
  const bytes = await readFile(path);
  const mime = mimeForPath(path);
  return { bitmap: await decodeBytes(bytes, mime), bytes, mime };
}

export async function decodeImage(path: string): Promise<ImageBitmap> {
  return (await loadImage(path)).bitmap;
}

export type ExportFormat = "png" | "jpeg";
export const formatForPath = (path: string): ExportFormat =>
  ["jpg", "jpeg"].includes(extension(path)) ? "jpeg" : "png";

export async function pickExportPath(sourceName: string): Promise<string | null> {
  const base = sourceName.replace(/\.[^.]+$/, "");
  return save({
    defaultPath: `${base}-edit.jpg`,
    filters: [
      { name: "JPEG", extensions: ["jpg", "jpeg"] },
      { name: "PNG", extensions: ["png"] },
    ],
  });
}

export async function writeImage(path: string, image: RGBAImage, quality = 92): Promise<void> {
  await invoke("write_image", image.data, {
    headers: {
      "x-path": encodeURIComponent(path),
      "x-width": String(image.width),
      "x-height": String(image.height),
      "x-format": formatForPath(path),
      "x-quality": String(quality),
    },
  });
}
