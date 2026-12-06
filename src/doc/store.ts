import { useSyncExternalStore } from "react";
import { emptyDocument, type Document } from "./document";
import * as H from "./history";

type Listener = () => void;

export interface UpdateOptions {
  /**
   * Merge this edit into the previous undo step if that step has the same group
   * key and hasn't been ended. Use it for continuous gestures (slider drags, crop
   * handle drags): pass a key on every update of the gesture, then call
   * `docStore.endGroup()` when the gesture ends. Edits without a group are
   * always their own undo step.
   */
  group?: string;
}

/** Holds the current immutable Document and its undo history. */
class DocStore {
  private history: H.History<Document> = H.createHistory(emptyDocument());
  private listeners = new Set<Listener>();

  get = () => this.history.present;

  update = (fn: (doc: Document) => Document, options?: UpdateOptions) => {
    this.set(H.record(this.history, fn(this.history.present), options?.group ?? null));
  };

  /** End the open group (e.g. on pointer up), so the next edit starts a new undo step. */
  endGroup = () => {
    this.history = H.closeGroup(this.history);
  };

  /** Replace the document and forget the history (e.g. opening a new image). Not undoable. */
  reset = (doc: Document) => {
    this.set(H.createHistory(doc));
  };

  canUndo = () => H.canUndo(this.history);
  canRedo = () => H.canRedo(this.history);
  undo = () => this.set(H.undo(this.history));
  redo = () => this.set(H.redo(this.history));

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(next: H.History<Document>) {
    if (next === this.history) return;
    const changed = next.present !== this.history.present;
    this.history = next;
    if (changed) this.listeners.forEach((l) => l());
  }
}

export const docStore = new DocStore();

export function useDocument(): Document {
  return useSyncExternalStore(docStore.subscribe, docStore.get);
}
