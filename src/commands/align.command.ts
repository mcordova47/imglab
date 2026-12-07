import { editor } from "../app/editor";
import { snapFrame } from "../app/snapping";
import { alignLayers, distributeLayers, unitBounds, type AlignEdge } from "../doc/multiTransform";
import { docStore } from "../doc/store";
import { defineCommand } from "./types";

/**
 * Align and distribute the selected layers, each one undo step. Two or more
 * layers align to the selection's bounds; a single layer aligns to the visible
 * canvas (the crop when it's upright, as snapping uses). Rotated layers go by
 * their bounding boxes, and a selected group moves as one. Shown as icons in the
 * move tool's strip (src/tools/move.tool.tsx).
 */

const ids = () => editor.selection.get();
const units = () => unitBounds(docStore.get().root, ids()).length;

const align = (edge: AlignEdge, label: string) =>
  defineCommand({
    id: `align.${edge}`,
    label,
    run: () => docStore.update((d) => alignLayers(d, ids(), edge, snapFrame())),
    enabled: () => units() >= 2 || (units() === 1 && !!snapFrame()),
  });

const distribute = (axis: "x" | "y", label: string) =>
  defineCommand({
    id: `distribute.${axis === "x" ? "horizontal" : "vertical"}`,
    label,
    run: () => docStore.update((d) => distributeLayers(d, ids(), axis)),
    enabled: () => units() >= 3,
  });

export default [
  align("left", "Align Left"),
  align("centre", "Align Centres"),
  align("right", "Align Right"),
  align("top", "Align Top"),
  align("middle", "Align Middles"),
  align("bottom", "Align Bottom"),
  distribute("x", "Distribute Horizontally"),
  distribute("y", "Distribute Vertically"),
];
