// src/app/colors.ts
import { Observable } from "./observable";
/** The colour new text, shapes and brushes use, as an sRGB hex string like "#ffffff". */
export const foregroundColor = new Observable<string>("#ffffff");

/**
 * A colour pick someone asked the eyedropper for (an op's colour param, say):
 * while set, the eyedropper's next pick goes to `apply` instead of the foreground
 * colour, then this clears and the `returnTo` tool comes back. `key` says who asked.
 */
export interface ColorPick {
  key: string;
  apply: (hex: string) => void;
  returnTo: string;
}

export const colorPick = new Observable<ColorPick | null>(null);
