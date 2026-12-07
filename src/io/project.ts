import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import type { SourceFile } from "../app/sources";
import { allLayers, reserveUids, withDefaultOps, type Document, type ImageRef } from "../doc/document";
import { normalizeEffects } from "../doc/effects";
import { linkCanvasMasks, normalizePaint, paintSources } from "../doc/paint";
import { mimeForPath } from "./files";

/**
 * The .imglab project format: a zip holding
 *
 *   document.json        { format: "imglab", version, document }  (the Document as is)
 *   sources/<id>.<ext>   the original encoded bytes of each image layer's source
 *   fonts/<n>/<file>     the files of each open font text layers use (OFL, Apache
 *                        and UFL allow it), listed in document.json's `fonts`:
 *                        [{ family, license, faces: [{ style, weight, italic, file }] }]
 *                        where `file` is the entry's path. Readers that predate
 *                        fonts ignore both, so this didn't change the version.
 *
 * The document is serialized generically (plain JSON), so new layer kinds round-trip
 * without changes here: paint layers and masks are their paint ops, as JSON. Sources
 * made in the app that a layer can regenerate (text rasters) aren't saved; pixels
 * that can't be regenerated (a raster paint op's, such as a subject cutout) are
 * saved like photos, so they must be in the source store (see `editor.addPixels`).
 * As with text layers, adding paint layers and masks didn't change the version:
 * older documents have neither and load as they are.
 *
 * When the format changes, bump PROJECT_VERSION and teach `migrate` the old version.
 *
 * Versions:
 *   1  the first.
 *   2  masks of image and text layers are linked: their paint ops are in the
 *      layer's own space, not canvas pixels (see src/doc/paint.ts).
 */
export const PROJECT_FORMAT = "imglab";
export const PROJECT_VERSION = 2;

const DOCUMENT_ENTRY = "document.json";
const SOURCES_DIR = "sources/";
const FONTS_DIR = "fonts/";

/** An open font's files, embedded in a project so it renders the same on another Mac. */
export interface EmbeddedFont {
  family: string;
  /** SPDX licence id. */
  license: string;
  faces: { style: string; weight: number; italic: boolean; file: string; bytes: Uint8Array }[];
}

/**
 * The image sources the document uses (each once): image layers' and those of
 * raster paint ops, in paint layers and masks (e.g. a subject cutout).
 */
export function referencedSources(doc: Document): ImageRef[] {
  const byId = new Map<string, ImageRef>();
  for (const l of allLayers(doc.root)) if (l.kind === "image") byId.set(l.source.id, l.source);
  for (const ref of paintSources(doc.root)) byId.set(ref.id, ref);
  return [...byId.values()];
}

const sourceEntry = (id: string, name: string) => {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase() ?? "bin";
  return `${SOURCES_DIR}${id}.${ext}`;
};

const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]/g, "") || "font";

export function encodeProject(
  doc: Document,
  sources: ReadonlyMap<string, SourceFile>,
  fonts: readonly EmbeddedFont[] = [],
): Uint8Array {
  const files: Zippable = {};
  const fontManifest = fonts.map((f, i) => ({
    family: f.family,
    license: f.license,
    faces: f.faces.map((face, j) => {
      const file = `${FONTS_DIR}${i}/${j}-${safeName(face.file)}`;
      files[file] = face.bytes;
      return { style: face.style, weight: face.weight, italic: face.italic, file };
    }),
  }));
  const json = JSON.stringify({
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    document: doc,
    ...(fontManifest.length ? { fonts: fontManifest } : {}),
  });
  files[DOCUMENT_ENTRY] = strToU8(json);
  for (const ref of referencedSources(doc)) {
    const file = sources.get(ref.id);
    if (!file) throw new Error(`The pixels of “${ref.name}” aren't available to save.`);
    // Photos are already compressed; storing them is as small and much faster.
    files[sourceEntry(ref.id, file.name)] = [file.bytes, { level: 0 }];
  }
  return zipSync(files, { level: 6 });
}

export function decodeProject(bytes: Uint8Array): {
  doc: Document;
  sources: Map<string, SourceFile>;
  fonts: EmbeddedFont[];
} {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error("Not an imglab project.");
  }
  const json = entries[DOCUMENT_ENTRY];
  if (!json) throw new Error("Not an imglab project.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(json));
  } catch {
    throw new Error("The project's document is damaged.");
  }
  const doc = migrate(parsed);

  const byId = new Map<string, string>();
  for (const path of Object.keys(entries)) {
    if (path.startsWith(SOURCES_DIR)) byId.set(path.slice(SOURCES_DIR.length).replace(/\.[^.]+$/, ""), path);
  }
  const sources = new Map<string, SourceFile>();
  for (const ref of referencedSources(doc)) {
    const path = byId.get(ref.id);
    if (!path) throw new Error(`The project is missing the image “${ref.name}”.`);
    sources.set(ref.id, { name: ref.name, bytes: entries[path], mime: mimeForPath(path) });
  }
  return { doc, sources, fonts: embeddedFonts(parsed, entries) };
}

/** The fonts listed in document.json whose files are in the zip (none in older projects). */
function embeddedFonts(json: unknown, entries: Record<string, Uint8Array>): EmbeddedFont[] {
  const list = isObject(json) && Array.isArray(json.fonts) ? json.fonts : [];
  const out: EmbeddedFont[] = [];
  for (const f of list) {
    if (!isObject(f) || typeof f.family !== "string" || !Array.isArray(f.faces)) continue;
    const faces = f.faces.flatMap((x: unknown) =>
      isObject(x) &&
      typeof x.file === "string" &&
      x.file.startsWith(FONTS_DIR) &&
      entries[x.file] &&
      typeof x.weight === "number" &&
      typeof x.italic === "boolean"
        ? [{ style: typeof x.style === "string" ? x.style : "", weight: x.weight, italic: x.italic, file: x.file, bytes: entries[x.file] }]
        : [],
    );
    if (faces.length) out.push({ family: f.family, license: typeof f.license === "string" ? f.license : "", faces });
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Check a parsed document.json and bring it up to the current version (see
 * PROJECT_VERSION for what each changed).
 */
export function migrate(json: unknown): Document {
  if (!isObject(json) || json.format !== PROJECT_FORMAT) throw new Error("Not an imglab project.");
  const version = json.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Error(`Unknown project version ${String(version)}.`);
  }
  if (version > PROJECT_VERSION) {
    throw new Error(`This project was saved by a newer imglab (format ${version}). Update imglab to open it.`);
  }
  const doc = json.document;
  if (
    !isObject(doc) ||
    typeof doc.name !== "string" ||
    !isObject(doc.root) ||
    doc.root.kind !== "group" ||
    !Array.isArray(doc.root.children) ||
    !isObject(doc.geometry)
  ) {
    throw new Error("The project's document is damaged.");
  }
  // Layers saved before effects existed have no `effects` list. Paint and masks
  // are checked too, so a damaged list can't reach the renderer.
  // Adjustments added since the project was saved are added at their defaults.
  const loaded = doc as unknown as Document;
  reserveUids(loaded);
  let root = normalizePaint(normalizeEffects(loaded.root));
  // Version 1 kept every mask in canvas pixels: link image and text layers' masks.
  if (version < 2) root = linkCanvasMasks(root);
  return { ...loaded, root: withDefaultOps(root) };
}
