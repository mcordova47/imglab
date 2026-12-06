import type { Size } from "./viewMath";

/**
 * Optional resize at export. `exact` keeps the crop's aspect ratio: only the width
 * is free, and the height follows.
 */
export type ExportSizeChoice =
  | { mode: "original" }
  | { mode: "longEdge"; longEdge: number }
  | { mode: "exact"; width: number };

export const MAX_EXPORT_SIDE = 16384;

const clampSide = (n: number) => Math.max(1, Math.min(MAX_EXPORT_SIDE, Math.round(n) || 1));

/** Height for `width` at the output's aspect ratio. */
export const heightForWidth = (width: number, output: Size) => clampSide((width * output.height) / output.width);
export const widthForHeight = (height: number, output: Size) => clampSide((height * output.width) / output.height);

/** The pixel size to export `output` (the cropped image) at. */
export function exportSize(choice: ExportSizeChoice, output: Size): Size {
  switch (choice.mode) {
    case "longEdge": {
      const long = clampSide(choice.longEdge);
      return output.width >= output.height
        ? { width: long, height: heightForWidth(long, output) }
        : { width: widthForHeight(long, output), height: long };
    }
    case "exact": {
      const width = clampSide(choice.width);
      return { width, height: heightForWidth(width, output) };
    }
    default:
      return { width: output.width, height: output.height };
  }
}

const STORAGE_KEY = "imglab.exportSize";

export function loadExportChoice(): ExportSizeChoice {
  try {
    const c = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (c?.mode === "longEdge" && c.longEdge > 0) return { mode: "longEdge", longEdge: c.longEdge };
    if (c?.mode === "exact" && c.width > 0) return { mode: "exact", width: c.width };
  } catch {
    // fall through
  }
  return { mode: "original" };
}

export function saveExportChoice(choice: ExportSizeChoice) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
}
