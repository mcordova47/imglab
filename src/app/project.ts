import { useSyncExternalStore } from "react";
import type { Document } from "../doc/document";
import { docStore } from "../doc/store";
import { Observable } from "./observable";

/**
 * Where the current document is saved, and which version of it is on disk (or was
 * last opened or created). Documents are immutable, so "unsaved changes" is just
 * an identity check against that version; undoing back to it counts as clean.
 */
export const projectPath = new Observable<string | null>(null);
const cleanDoc = new Observable<Document | null>(null);

/** Record `doc` as what's on disk (at `path`, or not saved anywhere yet). */
export function markClean(doc: Document, path: string | null) {
  cleanDoc.set(doc);
  projectPath.set(path);
}

/** True if the document has changes that would be lost. An empty editor never has. */
export function isDirty(doc: Document = docStore.get()): boolean {
  return !!doc.canvas && doc !== cleanDoc.get();
}

/** The project's file name without ".imglab", or the document's name if it isn't saved yet. */
export function projectName(doc: Document, path = projectPath.get()): string {
  return path ? (path.split("/").pop() ?? path).replace(/\.imglab$/i, "") : doc.name;
}

const subscribeAll = (l: () => void) => {
  const subs = [docStore.subscribe(l), cleanDoc.subscribe(l), projectPath.subscribe(l)];
  return () => subs.forEach((u) => u());
};

export function useDirty(): boolean {
  return useSyncExternalStore(subscribeAll, () => isDirty());
}
