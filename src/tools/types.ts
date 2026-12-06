import type { ComponentType } from "react";

/**
 * A tool turns pointer input on the canvas into view changes or document edits.
 * Add a file `src/tools/<name>.tool.ts(x)` that default-exports `defineTool(...)`.
 *
 * - `onPointerDown` starts a drag and returns handlers for the rest of it.
 *   Convert positions with `editor.clientToImage`. Edit the document only through
 *   `docStore.update`.
 * - `onPointerMove` / `onPointerLeave` (optional) are for hover: the pointer moving
 *   over the canvas while no drag is in progress (during a drag, the drag's own
 *   `move` gets the moves), and the pointer leaving the canvas. Use them for hover
 *   feedback such as the eyedropper's loupe or a cursor that depends on what's
 *   under the pointer. To clean up when the tool changes, subscribe to
 *   `editor.activeTool`.
 * - `Overlay` (optional) is drawn over the canvas while the tool is active, such as
 *   crop handles. It fills the canvas area. Read `editor.view` for positioning.
 * - `shortcut` is a single key (no modifiers) that selects the tool.
 */
export interface DragHandlers {
  move?: (e: PointerEvent) => void;
  up?: (e: PointerEvent) => void;
}

export interface Tool {
  id: string;
  label: string;
  shortcut?: string;
  cursor: string;
  /** Lower comes first in the toolbar. */
  order?: number;
  onPointerDown?: (e: PointerEvent) => DragHandlers | void;
  onPointerMove?: (e: PointerEvent) => void;
  onPointerLeave?: (e: PointerEvent) => void;
  Overlay?: ComponentType;
}

export const defineTool = (t: Tool): Tool => t;
