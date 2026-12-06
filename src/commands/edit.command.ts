import { editor } from "../app/editor";
import { docStore } from "../doc/store";
import { defineCommand } from "./types";

export default [
  defineCommand({
    id: "edit.undo",
    label: "Undo",
    shortcut: "Mod+Z",
    run: docStore.undo,
    enabled: docStore.canUndo,
  }),
  defineCommand({
    id: "edit.redo",
    label: "Redo",
    shortcut: "Mod+Shift+Z",
    run: docStore.redo,
    enabled: docStore.canRedo,
  }),
  defineCommand({
    id: "edit.compare",
    label: "Show original",
    shortcut: "\\",
    run: () => editor.setShowOriginal(true),
    onRelease: () => editor.setShowOriginal(false),
    enabled: () => !!docStore.get().canvas,
  }),
];
