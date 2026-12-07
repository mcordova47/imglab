import { invoke } from "@tauri-apps/api/core";
import { allLayers, type Document } from "../doc/document";
import type { EmbeddedFont } from "../io/project";
import { readFile } from "../io/files";
import {
  addFontFamily,
  canvasFontsSettled,
  canvasFontStatus,
  installedFamily,
  loadFontFamilies,
  nearestFace,
  type InstalledFamily,
} from "./fonts";
import { Observable } from "./observable";

/**
 * Open fonts: browsing Google Fonts' families (all OFL, Apache or UFL licensed)
 * inside the app, previewing them, and downloading the ones used. No API key.
 *
 * Network requests, all made by Rust (src-tauri/src/open_fonts.rs) and cached on disk:
 * - the catalogue, from Fontsource's API (https://api.fontsource.org/v1/fonts),
 *   when the Open fonts tab is first shown (at most once a week);
 * - a preview file per family row on screen, the default (usually latin) subset
 *   of one face, from Fontsource's CDN (cdn.jsdelivr.net/fontsource), a few at a
 *   time, and one more face when hovering a font (to preview it on the canvas);
 * - when a font is picked, its complete files from Google Fonts' CSS2 API
 *   (fonts.googleapis.com, fonts.gstatic.com).
 * The text being previewed is only ever drawn locally; it's never sent.
 */

export type OpenFontCategory = "serif" | "sans" | "display" | "handwriting" | "mono";

export const CATEGORIES: [OpenFontCategory, string][] = [
  ["serif", "Serif"],
  ["sans", "Sans"],
  ["display", "Display"],
  ["handwriting", "Script"],
  ["mono", "Mono"],
];

export interface OpenFont {
  /** Fontsource id, e.g. "playfair-display". */
  id: string;
  family: string;
  category: OpenFontCategory;
  weights: number[];
  italic: boolean;
  upright: boolean;
  /** SPDX licence id, e.g. "OFL-1.1". */
  license: string;
  /** The subset preview files are drawn from (usually "latin"). */
  subset: string;
}

const CATEGORY_OF: Record<string, OpenFontCategory | undefined> = {
  serif: "serif",
  "slab-serif": "serif",
  "sans-serif": "sans",
  display: "display",
  other: "display",
  handwriting: "handwriting",
  monospace: "mono",
  // "icons" is left out: not for setting text.
};

/**
 * Fontsource's font list as open fonts: Google Fonts' families only (their
 * complete files come from Google's API), with a known category. Sorted by name;
 * anything malformed is skipped. Pure.
 */
export function parseCatalog(json: unknown): OpenFont[] {
  if (!Array.isArray(json)) return [];
  const out: OpenFont[] = [];
  for (const f of json) {
    if (!f || typeof f !== "object") continue;
    const { id, family, category, weights, styles, license, defSubset, type } = f as Record<string, unknown>;
    const cat = typeof category === "string" ? CATEGORY_OF[category] : undefined;
    if (type !== "google" || typeof id !== "string" || !/^[a-z0-9-]+$/.test(id) || typeof family !== "string" || !cat) continue;
    if (!Array.isArray(weights) || !Array.isArray(styles)) continue;
    const ws = weights.filter((w): w is number => Number.isInteger(w) && w >= 100 && w <= 900).sort((a, b) => a - b);
    const italic = styles.includes("italic");
    const upright = styles.includes("normal");
    if (!ws.length || (!italic && !upright)) continue;
    out.push({
      id,
      family,
      category: cat,
      weights: ws,
      italic,
      upright,
      license: typeof license === "string" ? license : "",
      subset: typeof defSubset === "string" && /^[a-z0-9-]+$/.test(defSubset) ? defSubset : "latin",
    });
  }
  return out.sort((a, b) => a.family.localeCompare(b.family));
}

/** Families whose name contains `query`, in `category` (or all). Pure. */
export function filterCatalog(list: readonly OpenFont[], query: string, category: OpenFontCategory | null): OpenFont[] {
  const q = query.trim().toLowerCase();
  return list.filter((f) => (!category || f.category === category) && (!q || f.family.toLowerCase().includes(q)));
}

/** Every (weight, italic) face a family has. */
export const facesOf = (f: OpenFont) =>
  [...(f.upright ? [false] : []), ...(f.italic ? [true] : [])].flatMap((italic) => f.weights.map((weight) => ({ weight, italic })));

const LICENSES: Record<string, [string, string]> = {
  "OFL-1.1": ["SIL Open Font License 1.1", "https://openfontlicense.org/open-font-license-official-text/"],
  "Apache-2.0": ["Apache License 2.0", "https://www.apache.org/licenses/LICENSE-2.0"],
  "UFL-1.0": ["Ubuntu Font Licence 1.0", "https://ubuntu.com/legal/font-licence"],
};

/** A licence's name and a link to its text. */
export function licenseInfo(id: string): { name: string; url: string | null } {
  const known = LICENSES[id];
  return known ? { name: known[0], url: known[1] } : { name: id || "Unknown licence", url: null };
}

export function openLicense(id: string) {
  const url = licenseInfo(id).url;
  if (url) invoke("open_url", { url }).catch(() => {});
}

// ── Catalogue ────────────────────────────────────────────────────────────────

export const catalog = new Observable<readonly OpenFont[] | null>(null);
export const catalogError = new Observable<string | null>(null);
let catalogLoad: Promise<void> | null = null;

/** Load the catalogue (from the disk cache when it's fresh). */
export function loadCatalog(): Promise<void> {
  catalogLoad ??= (async () => {
    try {
      const bytes = await invoke<ArrayBuffer>("open_font_catalog", { refresh: false });
      catalog.set(parseCatalog(JSON.parse(new TextDecoder().decode(bytes))));
      catalogError.set(null);
    } catch (e) {
      catalogError.set(String(e));
      catalogLoad = null; // try again next time
    }
  })();
  return catalogLoad;
}

// ── Previews ─────────────────────────────────────────────────────────────────

/** The CSS family name preview files of a font are loaded under. */
export const previewFamily = (id: string) => `imglab-preview ${id}`;

/** Preview files loading at once, at most. */
const MAX_LOADS = 4;
let running = 0;
const queue: (() => void)[] = [];
const previews = new Map<string, Promise<boolean>>();
const loadedPreviews = new Set<string>();

/** True if that face's preview file is loaded already. */
export const previewLoaded = (font: OpenFont, weight: number, italic: boolean) => loadedPreviews.has(`${font.id}:${weight}:${italic}`);

function nextInQueue() {
  while (running < MAX_LOADS && queue.length) queue.shift()!();
}

/**
 * Load the preview file of one face of `font` (as `previewFamily(font.id)`), at
 * most `MAX_LOADS` at a time. `wanted` is asked when its turn comes: false (the
 * row scrolled away) skips it, so it can be asked for again later. True once loaded.
 */
export function loadPreviewFace(font: OpenFont, weight: number, italic: boolean, wanted: () => boolean = () => true): Promise<boolean> {
  const key = `${font.id}:${weight}:${italic}`;
  const known = previews.get(key);
  if (known) return known;
  const load = new Promise<boolean>((resolve) => {
    queue.push(async () => {
      if (!wanted()) {
        previews.delete(key);
        return resolve(false);
      }
      running++;
      try {
        const bytes = await invoke<ArrayBuffer>("open_font_preview", { id: font.id, subset: font.subset, weight, italic });
        const face = new FontFace(previewFamily(font.id), bytes, { weight: String(weight), style: italic ? "italic" : "normal" });
        await face.load();
        document.fonts.add(face);
        loadedPreviews.add(key);
        resolve(true);
      } catch {
        previews.delete(key); // offline, say: try again later
        resolve(false);
      } finally {
        running--;
        nextInQueue();
      }
    });
    nextInQueue();
  });
  previews.set(key, load);
  return load;
}

/** The face shown in a font's list row: regular, or the nearest it has. */
export const rowFace = (font: OpenFont) => nearestFace(facesOf(font), 400, false);

// ── Downloads ────────────────────────────────────────────────────────────────

/** The family being downloaded, if any. */
export const downloading = new Observable<string | null>(null);
export const downloadError = new Observable<string | null>(null);

/** The open font (downloaded, or embedded in the project) of a family, if it is one. */
export const openFamily = (family: string): InstalledFamily | undefined => {
  const f = installedFamily(family);
  return f?.open ? f : undefined;
};

/**
 * Make a font usable: download its files (unless the app has it, or it's
 * installed), list it with the installed fonts, and wait until the canvas can draw
 * it. Resolves to the family name, or null if the download failed (see `downloadError`).
 */
export async function ensureOpenFont(font: OpenFont): Promise<string | null> {
  await loadFontFamilies();
  if (!installedFamily(font.family)) {
    downloading.set(font.family);
    downloadError.set(null);
    try {
      const family = await invoke<InstalledFamily>("open_font_download", {
        request: {
          id: font.id,
          family: font.family,
          license: font.license,
          weights: font.weights,
          styles: [...(font.upright ? ["normal"] : []), ...(font.italic ? ["italic"] : [])],
        },
      });
      addFontFamily(family);
    } catch (e) {
      downloadError.set(`Couldn't download ${font.family}. ${e}`);
      return null;
    } finally {
      downloading.set(null);
    }
  }
  canvasFontStatus(font.family);
  await canvasFontsSettled();
  return font.family;
}

/** Copy a downloaded font's files into ~/Library/Fonts, so other apps see it. Returns the files written. */
export function installForAllApps(id: string): Promise<string[]> {
  return invoke<string[]>("open_font_install_system", { id });
}

// ── In projects ──────────────────────────────────────────────────────────────

/** The font families text layers use (each once). Pure. */
export function usedFontFamilies(doc: Document): string[] {
  const names = new Map<string, string>();
  for (const l of allLayers(doc.root)) if (l.kind === "text") names.set(l.fontFamily.toLowerCase(), l.fontFamily);
  return [...names.values()];
}

/**
 * The files of every open font the document's text uses, to embed in a project.
 * System and user-installed fonts aren't included.
 */
export async function fontsToEmbed(doc: Document): Promise<EmbeddedFont[]> {
  await loadFontFamilies();
  const out: EmbeddedFont[] = [];
  for (const name of usedFontFamilies(doc)) {
    const f = openFamily(name);
    if (!f) continue;
    const faces = await Promise.all(
      f.faces
        .filter((x) => x.data || x.path)
        .map(async (x) => ({
          style: x.style,
          weight: x.weight,
          italic: x.italic,
          file: x.path?.split("/").pop() ?? `${x.weight}${x.italic ? "i" : ""}.ttf`,
          bytes: x.data ?? (await readFile(x.path!)),
        })),
    );
    out.push({ family: f.family, license: f.open!.license, faces });
  }
  return out;
}

/**
 * Make a project's embedded fonts drawable, unless the app already has the
 * family (downloaded, or installed). They stay listed for the session, so saving
 * again embeds them again.
 */
export async function useEmbeddedFonts(fonts: readonly EmbeddedFont[]) {
  if (!fonts.length) return;
  await loadFontFamilies();
  for (const f of fonts) {
    if (installedFamily(f.family)) continue;
    addFontFamily({
      family: f.family,
      faces: f.faces
        .map((x) => ({ style: x.style, weight: x.weight, italic: x.italic, path: null, data: x.bytes }))
        .sort((a, b) => Number(a.italic) - Number(b.italic) || a.weight - b.weight),
      open: { license: f.license },
    });
  }
}
