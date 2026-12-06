import { addLayerAbove, deleteLayers, findLayer, ROOT_ID, textLayer, type TextLayer, type TextStyle } from "../doc/document";
import type { Point } from "../doc/geometry";
import { docStore } from "../doc/store";
import { foregroundColor } from "./colors";
import { editor } from "./editor";
import { Observable } from "./observable";
import { editTextLayer, transformAt } from "./textRaster";

/**
 * Editing text on the canvas (driven by the text tool's overlay and the sidebar's
 * Text section). A session edits one text layer. A new text isn't added to the
 * document until its first character, so clicking and leaving adds nothing.
 * Everything typed in one session is one undo step (one `docStore` group), and a
 * text left empty is removed when the session ends.
 */
export interface TextSession {
  /** Numbers sessions, for the undo group key and to remount the editor. */
  n: number;
  layerId: string;
  /** False until the first character of a new text. */
  inDoc: boolean;
  /** The new text before it's in the document. */
  draft: TextLayer | null;
  /** For a new text: where its first baseline starts on the canvas, and its rotation. */
  at: Point | null;
  rotation: number;
  /** Where to add a new text: above this layer. */
  anchorId: string;
  /** Caret index to start at (default: the end). */
  caret: number | null;
}

export const textSession = new Observable<TextSession | null>(null);

let sessions = 0;
const groupOf = (s: TextSession) => `text-edit:${s.n}`;

/** Typography of the last text edited, for the next new one. */
let lastStyle: Omit<TextStyle, "text" | "fill"> | null = null;
const remember = (l: TextStyle) => {
  const { text: _t, fill: _f, ...rest } = l;
  lastStyle = rest;
};

export function newTextStyle(canvas: { width: number; height: number }): TextStyle {
  return {
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: false,
    fontSize: Math.max(12, Math.round(Math.min(canvas.width, canvas.height) / 20)),
    tracking: 0,
    lineHeight: 1.2,
    align: "left",
    ...lastStyle,
    text: "",
    fill: { kind: "solid", color: foregroundColor.get() },
  };
}

/** The text layer a session edits, as it is now. */
export function sessionLayer(s: TextSession | null = textSession.get()): TextLayer | null {
  if (!s) return null;
  if (!s.inDoc) return s.draft;
  const l = findLayer(docStore.get().root, s.layerId);
  return l?.kind === "text" ? l : null;
}

/** Start a new text whose first baseline starts at canvas point `at`. */
export function beginNewText(at: Point, rotation: number) {
  const canvas = docStore.get().canvas;
  if (!canvas) return;
  endTextEditing();
  const style = newTextStyle(canvas);
  const draft = textLayer(style, 0, 0);
  draft.transform = transformAt(style, at, rotation);
  docStore.endGroup();
  textSession.set({
    n: ++sessions,
    layerId: draft.id,
    inDoc: false,
    draft,
    at,
    rotation,
    anchorId: editor.focusedLayer().id,
    caret: null,
  });
}

/** Edit an existing text layer. */
export function beginEditing(layerId: string, caret: number | null = null) {
  if (textSession.get()?.layerId === layerId) return;
  endTextEditing();
  docStore.endGroup();
  textSession.set({ n: ++sessions, layerId, inDoc: true, draft: null, at: null, rotation: 0, anchorId: layerId, caret });
  editor.select([layerId]);
}

/** Replace the session's text (what the editor calls on every input). */
export function typeText(text: string) {
  const s = textSession.get();
  if (!s) return;
  if (s.inDoc) {
    docStore.update((d) => editTextLayer(d, s.layerId, { text }), { group: groupOf(s) });
    return;
  }
  if (!text || !s.draft || !s.at) return;
  const style = { ...s.draft, text };
  const layer: TextLayer = { ...style, transform: transformAt(style, s.at, s.rotation) };
  textSession.set({ ...s, inDoc: true, draft: null });
  docStore.update((d) => addLayerAbove(d, layer, s.anchorId), { group: groupOf(s) });
  editor.select([layer.id]);
}

/** Finish editing. A text left empty is removed, within the same undo step. */
export function endTextEditing() {
  const s = textSession.get();
  if (!s) return;
  textSession.set(null);
  const layer = sessionLayer(s);
  if (s.inDoc && layer) {
    if (!layer.text.trim()) {
      docStore.update((d) => deleteLayers(d, [s.layerId]), { group: groupOf(s) });
      editor.select([ROOT_ID]);
    } else {
      remember(layer);
    }
  }
  docStore.endGroup();
}

/**
 * The text layer the sidebar's Text section shows: the one being typed (even
 * before it's in the document), or the focused layer if it's text.
 */
export function textTarget(): TextLayer | null {
  const s = textSession.get();
  if (s && !s.inDoc) return s.draft;
  const l = editor.focusedLayer();
  return l.kind === "text" && editor.selectedLayers().length === 1 ? l : null;
}

/**
 * Change the target's style (from the sidebar). Pass a `group` for a continuous
 * gesture, and call `docStore.endGroup()` when it ends, as the sliders do.
 */
export function applyTextStyle(props: Partial<TextStyle>, group?: string) {
  const s = textSession.get();
  if (s && !s.inDoc && s.draft && s.at) {
    const style = { ...s.draft, ...props };
    textSession.set({ ...s, draft: { ...style, transform: transformAt(style, s.at, s.rotation) } });
    remember(style);
    return;
  }
  const target = textTarget();
  if (!target) return;
  docStore.update((d) => editTextLayer(d, target.id, props), group ? { group } : undefined);
  remember({ ...target, ...props });
}

// Sessions end when the layer goes away (undo), another layer is selected, or the
// tool changes.
docStore.subscribe(() => {
  const s = textSession.get();
  if (s?.inDoc && !sessionLayer(s)) textSession.set(null);
});
editor.selection.subscribe(() => {
  const s = textSession.get();
  if (!s) return;
  const sel = editor.selection.get();
  if (s.inDoc ? sel.length !== 1 || sel[0] !== s.layerId : sel.length !== 1 || sel[0] !== s.anchorId) {
    endTextEditing();
  }
});
editor.activeTool.subscribe(() => {
  if (editor.activeTool.get() !== "text") endTextEditing();
});
