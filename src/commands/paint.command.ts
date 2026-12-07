import { editor } from "../app/editor";
import { addLayerAbove, paintLayer, ROOT_ID } from "../doc/document";
import { addMask, deleteMask, setMaskEnabled } from "../doc/paint";
import { docStore } from "../doc/store";
import { defineCommand } from "./types";

/** The one selected layer that can have a mask (not the whole image). */
const maskable = () => {
  const l = editor.focusedLayer();
  return l.id !== ROOT_ID && editor.selectedLayers().length === 1 ? l : null;
};

/** Add an empty paint layer above the selected layer (or on top), and select it. */
export function addPaintLayer() {
  if (!docStore.get().canvas) return;
  const layer = paintLayer();
  const anchor = editor.focusedLayer().id;
  docStore.update((d) => addLayerAbove(d, layer, anchor));
  editor.select([layer.id]);
}

export default [
  defineCommand({
    id: "layer.add-paint",
    label: "New paint layer",
    shortcut: "Mod+Shift+N",
    run: addPaintLayer,
    enabled: () => !!docStore.get().canvas,
  }),
  defineCommand({
    id: "layer.add-mask",
    label: "Add mask",
    run: () => {
      const l = maskable();
      if (l) docStore.update((d) => addMask(d, l.id));
    },
    enabled: () => !!maskable() && !maskable()!.mask,
  }),
  defineCommand({
    id: "layer.delete-mask",
    label: "Delete mask",
    run: () => {
      const l = maskable();
      if (l) docStore.update((d) => deleteMask(d, l.id));
    },
    enabled: () => !!maskable()?.mask,
  }),
  defineCommand({
    id: "layer.toggle-mask",
    label: "Turn mask on or off",
    run: () => {
      const l = maskable();
      if (l?.mask) docStore.update((d) => setMaskEnabled(d, l.id, !l.mask!.enabled));
    },
    enabled: () => !!maskable()?.mask,
  }),
];
