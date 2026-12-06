import type { ComponentType } from "react";

/**
 * A tool turns pointer input on the canvas into view changes or document edits.
 * Add a file `src/tools/<name>.tool.ts(x)` that default-exports `defineTool(...)`.
 *
 * - `onPointerDown` starts a drag and returns handlers for the rest of it.
 *   Convert positions with `editor.clientToImage`. Edit the document only through
 *   `docStore.update`.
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
  Overlay?: ComponentType;
}

export const defineTool = (t: Tool): Tool => t;
