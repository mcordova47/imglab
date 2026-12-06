import { useSyncExternalStore } from "react";
import { emptyDocument, type Document } from "./document";

type Listener = () => void;

/** A minimal store holding the current immutable Document. */
class DocStore {
  private doc: Document = emptyDocument();
  private listeners = new Set<Listener>();

  get = () => this.doc;

  update = (fn: (doc: Document) => Document) => {
    const next = fn(this.doc);
    if (next === this.doc) return;
    this.doc = next;
    this.listeners.forEach((l) => l());
  };

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}

export const docStore = new DocStore();

export function useDocument(): Document {
  return useSyncExternalStore(docStore.subscribe, docStore.get);
}
