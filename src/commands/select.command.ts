import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { paintTarget } from "../app/paintTarget";
import { hasSelection, invertSteps, marqueeShape, pixelSelection, selectionRegion } from "../app/selection";
import { ROOT_ID } from "../doc/document";
import type { PaintMode } from "../doc/paint";
import { deleteRegion, fillRegion, maskFromRegion } from "../doc/selectionEdits";
import { docStore } from "../doc/store";
import { planPaint } from "../tools/brushCore";
import { defineCommand } from "./types";

/** The selection tools, where Esc deselects. */
const SELECTION_TOOLS = ["marquee", "lasso"];

/**
 * Where a selection's Delete (erase) or ⌥Delete (paint) goes: the same rules as
 * the brush and eraser (`planPaint` in src/tools/brushCore.ts), so a mask chosen
 * with its badge gets both strokes and fills. A paint layer or targeted mask is
 * edited in place; for Delete, any other layer is hidden through its mask; for
 * ⌥Delete, a paint layer is added above it. Null (with the reason in the status
 * line) when there's nothing to edit.
 */
export function selectionTarget(mode: PaintMode): { layerId: string; toMask: boolean } | null {
  const plan = planPaint(docStore.get(), paintTarget.get(), editor.focusedLayer(), mode);
  switch (plan.kind) {
    case "target":
      return { layerId: plan.target.layerId, toMask: plan.target.mask };
    case "hide":
      return { layerId: plan.layerId, toMask: false };
    case "new-layer":
      return { layerId: plan.anchorId, toMask: false };
    case "none":
      editor.status.set(plan.reason);
      return null;
  }
}

const ready = () => hasSelection() && !!docStore.get().canvas;

function deleteSelection() {
  const region = selectionRegion(pixelSelection.get());
  const target = selectionTarget("erase");
  if (!region || !target) return;
  docStore.update((d) => deleteRegion(d, target.layerId, target.toMask, region));
}

function fillSelection() {
  const region = selectionRegion(pixelSelection.get());
  const target = selectionTarget("paint");
  if (!region || !target) return;
  const { layerId, toMask } = target;
  let added: string | null = null;
  docStore.update((d) => {
    const r = fillRegion(d, layerId, toMask, region, foregroundColor.get());
    added = r.added;
    return r.doc;
  });
  if (added) editor.select([added]);
}

/** The one selected layer a mask can go on (not the whole image). */
const maskable = () => {
  const l = editor.focusedLayer();
  return l.id !== ROOT_ID && editor.selectedLayers().length === 1 ? l : null;
};

export function maskFromSelection() {
  const region = selectionRegion(pixelSelection.get());
  const layer = maskable();
  if (!region || !layer) return;
  docStore.update((d) => maskFromRegion(d, layer.id, region));
  pixelSelection.set([]); // the mask now holds it, as Photoshop does
}

export default [
  defineCommand({
    id: "select.all",
    label: "Select all",
    shortcut: "Mod+A",
    run: () => pixelSelection.set([{ op: "add", shape: { kind: "all" } }]),
    enabled: () => !!docStore.get().canvas,
  }),
  defineCommand({
    id: "select.none",
    label: "Deselect",
    shortcut: "Mod+D",
    run: () => pixelSelection.set([]),
    enabled: hasSelection,
  }),
  defineCommand({
    id: "select.invert",
    label: "Invert selection",
    shortcut: "Mod+Shift+I",
    run: () => pixelSelection.set(invertSteps(pixelSelection.get())),
    enabled: hasSelection,
  }),
  defineCommand({
    id: "select.escape",
    label: "Deselect",
    shortcut: "Escape",
    run: () => pixelSelection.set([]),
    enabled: () =>
      hasSelection() &&
      SELECTION_TOOLS.includes(editor.activeTool.get()) &&
      !editor.exportPrompt.get() &&
      !editor.newCanvasPrompt.get(),
  }),
  defineCommand({
    id: "select.marquee-shape",
    label: "Switch marquee shape",
    shortcut: "Shift+M",
    run: () => {
      if (editor.activeTool.get() === "marquee") marqueeShape.set(marqueeShape.get() === "rect" ? "ellipse" : "rect");
      else editor.activeTool.set("marquee");
    },
  }),
  // While something is selected, Delete clears it instead of deleting the layer.
  defineCommand({ id: "select.delete", label: "Delete selected area", shortcut: "Backspace", run: deleteSelection, enabled: ready }),
  defineCommand({ id: "select.delete-forward", label: "Delete selected area", shortcut: "Delete", run: deleteSelection, enabled: ready }),
  defineCommand({ id: "select.fill", label: "Fill selection", shortcut: "Alt+Backspace", run: fillSelection, enabled: ready }),
  defineCommand({ id: "select.fill-forward", label: "Fill selection", shortcut: "Alt+Delete", run: fillSelection, enabled: ready }),
  defineCommand({
    id: "select.mask",
    label: "Mask from selection",
    run: maskFromSelection,
    enabled: () => ready() && !!maskable(),
  }),
];
