import { invoke } from "@tauri-apps/api/core";
import { readFile } from "../io/files";
import { Observable } from "./observable";

/**
 * Installed fonts, and making sure the text rasterizer's canvas really draws them.
 *
 * WebKit's canvas only sees fonts that ship with macOS. A font the user installed
 * (Poiret One from Google Fonts, say) shows in the DOM but draws as a fallback in
 * a canvas, even after `document.fonts.load`. So for a family the canvas can't
 * see, its files (paths from Core Text, via Rust) are loaded as web fonts under
 * an alias, which canvas does draw. A family that can't be loaded that way is
 * reported as unavailable instead of being drawn in another font silently.
 */

export interface InstalledFace {
  /** The face's own name, such as "Light Italic". */
  style: string;
  /** CSS weight, 100–900. */
  weight: number;
  italic: boolean;
  path: string | null;
  /** The file's bytes, for a face that has no file on this Mac (a font embedded in a project). */
  data?: Uint8Array;
}

export interface InstalledFamily {
  family: string;
  /** Upright before italic, then by weight; one per (weight, italic). */
  faces: InstalledFace[];
  /**
   * Set for an open font the app has the files of (see openFonts.ts): downloaded
   * (with its Fontsource `id`) or embedded in the open project (no id).
   */
  open?: { id?: string; license: string };
}

/**
 * Installed families (from Core Text) and the open fonts the app has the files
 * of, by name. Loaded once; empty until then.
 */
export const fontFamilies = new Observable<readonly InstalledFamily[]>([]);
let familiesLoad: Promise<readonly InstalledFamily[]> | null = null;
let systemFamilies: readonly InstalledFamily[] = [];
/** Open fonts (downloaded or embedded), by lowercase name. They replace a system family of the same name. */
const openFamilies = new Map<string, InstalledFamily>();

/** System families plus open ones (which win on a name clash), sorted by name. Pure. */
export function mergeFamilies(system: readonly InstalledFamily[], open: Iterable<InstalledFamily>): InstalledFamily[] {
  const byKey = new Map(system.map((f) => [f.family.toLowerCase(), f]));
  for (const f of open) byKey.set(f.family.toLowerCase(), f);
  return [...byKey.values()].sort((a, b) => a.family.localeCompare(b.family));
}

const publishFamilies = () => fontFamilies.set(mergeFamilies(systemFamilies, openFamilies.values()));

/** Load the installed families and downloaded open fonts if they aren't yet. */
export function loadFontFamilies(): Promise<readonly InstalledFamily[]> {
  familiesLoad ??= Promise.all([
    invoke<InstalledFamily[]>("font_families"),
    invoke<InstalledFamily[]>("open_fonts_downloaded").catch(() => []),
  ])
    .then(([system, downloaded]) => {
      systemFamilies = system;
      // Ones added meanwhile (a download, a project's fonts) are newer than the folder's list.
      for (const f of downloaded) if (!openFamilies.has(f.family.toLowerCase())) openFamilies.set(f.family.toLowerCase(), f);
      publishFamilies();
      return fontFamilies.get();
    })
    .catch(() => {
      familiesLoad = null; // e.g. outside the app; try again next time
      return [];
    });
  return familiesLoad;
}

/**
 * Add an open font the app now has the files of (downloaded, or embedded in a
 * project). The canvas draws it from those files from now on.
 */
export function addFontFamily(family: InstalledFamily) {
  const key = family.family.toLowerCase();
  openFamilies.set(key, family);
  publishFamilies();
  if (status.get(key) !== "loading") forgetCanvasFont(key);
  canvasFontsChanged.set(canvasFontsChanged.get() + 1);
}

/** Forget an open font (its files were removed): unlisted, and its loaded web fonts dropped. */
export function removeFontFamily(family: string) {
  const key = family.toLowerCase();
  openFamilies.delete(key);
  publishFamilies();
  forgetCanvasFont(key);
  canvasFontsChanged.set(canvasFontsChanged.get() + 1);
}

export function installedFamily(family: string): InstalledFamily | undefined {
  const key = family.toLowerCase();
  return fontFamilies.get().find((f) => f.family.toLowerCase() === key);
}

/**
 * The installed face closest to `weight` and `italic`: the same slant if the
 * family has it, then the nearest weight (the lighter one on a tie).
 */
export function nearestFace(
  faces: readonly Pick<InstalledFace, "weight" | "italic">[],
  weight: number,
  italic: boolean,
): { weight: number; italic: boolean } {
  if (!faces.length) return { weight, italic };
  const slant = faces.some((f) => f.italic === italic) ? italic : !italic;
  const best = faces
    .filter((f) => f.italic === slant)
    .reduce((a, b) => {
      const da = Math.abs(a.weight - weight);
      const db = Math.abs(b.weight - weight);
      return db < da || (db === da && b.weight < a.weight) ? b : a;
    });
  return { weight: best.weight, italic: slant };
}

// ── Whether the canvas can draw a family ────────────────────────────────────

/** native: canvas draws it by name; loaded: drawn from its files under an alias. */
export type CanvasFontStatus = "native" | "loading" | "loaded" | "unavailable";

const status = new Map<string, CanvasFontStatus>();
const loads = new Map<string, Promise<void>>();
/** The web fonts loaded for each family (under its alias). */
const webFaces = new Map<string, FontFace[]>();

function forgetCanvasFont(key: string) {
  for (const face of webFaces.get(key) ?? []) document.fonts.delete(face);
  webFaces.delete(key);
  status.delete(key);
}
/** Bumped whenever a family's status changes (so rasters drawn before can be redrawn). */
export const canvasFontsChanged = new Observable(0);

const clean = (family: string) => family.replace(/["\\]/g, "");
const aliasOf = (family: string) => `imglab ${clean(family)}`;

/**
 * A CSS font-family list for showing `family` in the UI: by name, else the web
 * font loaded for the canvas (a downloaded open font isn't known to the DOM by name).
 */
export const cssFontFamily = (family: string) => `"${clean(family)}", "${aliasOf(family)}"`;

let probe: OffscreenCanvasRenderingContext2D | null = null;
/** True if a canvas draws `family` rather than a fallback (it changes widths against two different fallbacks). */
export function canvasDraws(family: string): boolean {
  probe ??= new OffscreenCanvas(1, 1).getContext("2d")!;
  const sample = "mmmmmmmmmlli1WQ@ Hamburgefonstiv 0123";
  const width = (font: string) => {
    probe!.font = font;
    return probe!.measureText(sample).width;
  };
  return ["monospace", "serif"].some((generic) => width(`72px "${clean(family)}", ${generic}`) !== width(`72px ${generic}`));
}

/** The family name to put in a canvas font string for `family`. */
export function canvasFamily(family: string): string {
  return status.get(family.toLowerCase()) === "loaded" ? aliasOf(family) : clean(family);
}

/**
 * Whether the canvas can draw `family`, starting to load its files if it can't
 * draw it by name. Synchronous; a load reports through `canvasFontsChanged`.
 */
export function canvasFontStatus(family: string): CanvasFontStatus {
  const key = family.toLowerCase();
  const known = status.get(key);
  if (known) return known;
  if (canvasDraws(family)) {
    status.set(key, "native");
    return "native";
  }
  status.set(key, "loading");
  loads.set(key, loadAsWebFont(family));
  return "loading";
}

async function loadAsWebFont(family: string) {
  const key = family.toLowerCase();
  let result: CanvasFontStatus = "unavailable";
  try {
    await loadFontFamilies();
    const faces = (installedFamily(family)?.faces ?? []).filter((f) => f.path || f.data);
    const loaded = await Promise.all(
      faces.map(async (f) => {
        try {
          const bytes = f.data ?? (await readFile(f.path!));
          const face = new FontFace(aliasOf(family), bytes.slice().buffer as ArrayBuffer, {
            weight: String(f.weight),
            style: f.italic ? "italic" : "normal",
          });
          await face.load();
          document.fonts.add(face);
          webFaces.set(key, [...(webFaces.get(key) ?? []), face]);
          return true;
        } catch {
          return false; // e.g. a font collection (.ttc) web fonts can't read
        }
      }),
    );
    if (loaded.some(Boolean) && canvasDraws(aliasOf(family))) result = "loaded";
  } catch {
    // unavailable
  }
  status.set(key, result);
  loads.delete(key);
  canvasFontsChanged.set(canvasFontsChanged.get() + 1);
}

/** Resolves once every font load in progress has finished (before exporting, say). */
export async function canvasFontsSettled(): Promise<void> {
  while (loads.size) await Promise.all([...loads.values()]);
}

// ── Weight menu ─────────────────────────────────────────────────────────────

export const WEIGHTS: [number, string][] = [
  [100, "Thin"],
  [200, "Extra Light"],
  [300, "Light"],
  [400, "Regular"],
  [500, "Medium"],
  [600, "Semibold"],
  [700, "Bold"],
  [800, "Heavy"],
  [900, "Black"],
];

/**
 * The weight menu: the family's installed weights, named by their upright face
 * (e.g. Avenir's "Book" and "Heavy"), or every weight if the faces aren't known.
 * The current weight stays listed even if it isn't installed.
 */
export function weightOptions(faces: readonly InstalledFace[], current: number): [number, string][] {
  const standard = new Map(WEIGHTS);
  if (!faces.length) return WEIGHTS;
  const byWeight = new Map<number, string>();
  for (const f of [...faces].sort((a, b) => Number(a.italic) - Number(b.italic))) {
    if (byWeight.has(f.weight)) continue;
    const name = f.italic ? f.style.replace(/\s*(italic|oblique)\s*/i, " ").trim() : f.style;
    byWeight.set(f.weight, name || (standard.get(f.weight) ?? String(f.weight)));
  }
  if (!byWeight.has(current)) byWeight.set(current, `${standard.get(current) ?? current} (not installed)`);
  return [...byWeight].sort((a, b) => a[0] - b[0]);
}
