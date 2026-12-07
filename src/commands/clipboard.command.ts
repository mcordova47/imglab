import { canCopy, copy, copyableLayers, paste } from "../app/clipboard";
import { editor } from "../app/editor";
import { pixelSelection, selectionRegion } from "../app/selection";
import { deleteLayers, ROOT_ID } from "../doc/document";
import { deleteRegion } from "../doc/selectionEdits";
import { docStore } from "../doc/store";
import { selectionTarget } from "./select.command";
import { defineCommand } from "./types";

/**
 * ⌘X: copy, then what Delete does, as one undo step. With pixels selected, the
 * area is erased from a paint layer or hidden through the layer's mask (the
 * pixels are read before the edit); without, the selected layers go.
 */
function cut() {
  const region = selectionRegion(pixelSelection.get());
  if (region) {
    const target = selectionTarget("erase");
    if (!target) return;
    void copy();
    docStore.update((d) => deleteRegion(d, target.layerId, target.toMask, region));
    return;
  }
  const ids = copyableLayers().map((l) => l.id);
  if (!ids.length) return;
  void copy();
  docStore.update((d) => deleteLayers(d, ids));
  editor.select([ROOT_ID]);
}

const hasCanvas = () => !!docStore.get().canvas;

// ⌘C/⌘X/⌘V in text fields (the text tool, renaming, numbers) never reach these:
// src/ui/keyboard.ts leaves keys to the field, and the Edit menu copies the text.
export default [
  defineCommand({ id: "edit.copy", label: "Copy", shortcut: "Mod+C", run: () => void copy(), enabled: canCopy }),
  defineCommand({ id: "edit.copy-merged", label: "Copy merged", shortcut: "Mod+Shift+C", run: () => void copy(true), enabled: hasCanvas }),
  defineCommand({ id: "edit.cut", label: "Cut", shortcut: "Mod+X", run: cut, enabled: canCopy }),
  defineCommand({ id: "edit.paste", label: "Paste", shortcut: "Mod+V", run: () => paste(false), enabled: () => !!editor.renderer.get() }),
  defineCommand({
    id: "edit.paste-in-place",
    label: "Paste in place",
    shortcut: "Mod+Shift+V",
    run: () => paste(true),
    enabled: () => !!editor.renderer.get(),
  }),
];
