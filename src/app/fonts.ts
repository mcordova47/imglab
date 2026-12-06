import { invoke } from "@tauri-apps/api/core";
import { Observable } from "./observable";

/** Installed font families (from Core Text, via Rust), loaded once. Empty until then. */
export const fontFamilies = new Observable<readonly string[]>([]);

let requested = false;

/** Start loading the font list if it hasn't been. */
export function loadFontFamilies() {
  if (requested) return;
  requested = true;
  invoke<string[]>("font_families")
    .then((names) => fontFamilies.set(names))
    .catch(() => {
      requested = false; // e.g. outside the app; try again next time
    });
}
