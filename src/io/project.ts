import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import type { SourceFile } from "../app/sources";
import { allLayers, type Document, type ImageRef } from "../doc/document";
import { normalizeEffects } from "../doc/effects";
import { mimeForPath } from "./files";

/**
 * The .imglab project format: a zip holding
 *
 *   document.json        { format: "imglab", version, document }  (the Document as is)
 *   sources/<id>.<ext>   the original encoded bytes of each image layer's source
 *
 * The document is serialized generically (plain JSON), so new layer kinds round-trip
 * without changes here. Sources made in the app (e.g. rendered from another layer
 * kind) aren't saved; their layer regenerates them.
 *
 * When the format changes, bump PROJECT_VERSION and teach `migrate` the old version.
 */
export const PROJECT_FORMAT = "imglab";
export const PROJECT_VERSION = 1;

const DOCUMENT_ENTRY = "document.json";
const SOURCES_DIR = "sources/";

/** The image sources the document's image layers use (each once). */
export function referencedSources(doc: Document): ImageRef[] {
  const byId = new Map<string, ImageRef>();
  for (const l of allLayers(doc.root)) if (l.kind === "image") byId.set(l.source.id, l.source);
  return [...byId.values()];
}

const sourceEntry = (id: string, name: string) => {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase() ?? "bin";
  return `${SOURCES_DIR}${id}.${ext}`;
};

export function encodeProject(doc: Document, sources: ReadonlyMap<string, SourceFile>): Uint8Array {
  const json = JSON.stringify({ format: PROJECT_FORMAT, version: PROJECT_VERSION, document: doc });
  const files: Zippable = { [DOCUMENT_ENTRY]: strToU8(json) };
  for (const ref of referencedSources(doc)) {
    const file = sources.get(ref.id);
    if (!file) throw new Error(`The pixels of “${ref.name}” aren't available to save.`);
    // Photos are already compressed; storing them is as small and much faster.
    files[sourceEntry(ref.id, file.name)] = [file.bytes, { level: 0 }];
  }
  return zipSync(files, { level: 6 });
}

export function decodeProject(bytes: Uint8Array): { doc: Document; sources: Map<string, SourceFile> } {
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
  return { doc, sources };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Check a parsed document.json and bring it up to the current version. Only
 * version 1 exists so far; later versions add a step per old version here.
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
  // Future: if (version === 1) json = v1ToV2(json); …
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
  // Layers saved before effects existed have no `effects` list.
  const loaded = doc as unknown as Document;
  return { ...loaded, root: normalizeEffects(loaded.root) };
}
