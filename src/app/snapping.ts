import { apply } from "../doc/geometry";
import { boundsOfPoints, snapCandidates, type Bounds, type SnapCandidates, type SnapGuide } from "../doc/snap";
import { docStore } from "../doc/store";
import { editor } from "./editor";
import { Observable } from "./observable";

/**
 * Snapping preferences and live state for the move tool (the math is in
 * src/doc/snap.ts). Not part of the document, so not undone.
 */

const STORAGE_KEY = "imglab.snapping";

/** Whether moving and scaling snap (the toolbar's magnet, ⌘;). Remembered across launches. */
export const snappingOn = new Observable<boolean>(localStorage.getItem(STORAGE_KEY) !== "off");
snappingOn.subscribe(() => localStorage.setItem(STORAGE_KEY, snappingOn.get() ? "on" : "off"));

/** The lines matched by the drag in progress, for the move tool's overlay to draw. */
export const snapGuides = new Observable<readonly SnapGuide[]>([]);

/** How close (in screen pixels) a line has to be to snap. */
export const SNAP_SCREEN_PX = 6;

/** The snap distance in canvas pixels at the current zoom and output transform. */
export function snapThreshold(): number {
  const { zoom } = editor.view.get();
  const v = editor.screenToCanvasVector(SNAP_SCREEN_PX / zoom, 0);
  return Math.hypot(v.x, v.y);
}

/**
 * What's visible of the canvas, in canvas pixels: the crop, when it's upright
 * (only quarter turns), else the whole canvas.
 */
export function snapFrame(): Bounds | null {
  const canvas = docStore.get().canvas;
  const output = editor.currentOutput();
  if (!canvas) return null;
  const whole = { minX: 0, minY: 0, maxX: canvas.width, maxY: canvas.height };
  if (!output) return whole;
  const [a, b, c, d] = output.toSource;
  const upright = (Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9) || (Math.abs(a) < 1e-9 && Math.abs(d) < 1e-9);
  if (!upright) return whole;
  const { width: w, height: h } = output;
  return boundsOfPoints([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }].map((p) => apply(output.toSource, p)));
}

/** Snap candidates for a drag of `moving` (layer ids) in the current document, or null when there's nothing to snap to. */
export function currentCandidates(moving: readonly string[]): SnapCandidates | null {
  const frame = snapFrame();
  return frame && snapCandidates(docStore.get().root, frame, moving);
}

/** Whether this drag event should snap: snapping is on and ⌘ isn't held. */
export const shouldSnap = (e: { metaKey: boolean }) => snappingOn.get() && !e.metaKey;
