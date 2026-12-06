import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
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

/**
 * Decode an image file with the system's decoders (WebKit → ImageIO), which handles
 * HEIC from iPhones and applies EXIF orientation.
 */
export async function decodeImage(path: string): Promise<ImageBitmap> {
  const bytes = await invoke<ArrayBuffer>("read_file", { path });
  const blob = new Blob([bytes], { type: MIME_BY_EXT[extension(path)] ?? "" });
  return createImageBitmap(blob, { imageOrientation: "from-image", premultiplyAlpha: "none" });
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
