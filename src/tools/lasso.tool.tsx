import { combine, lassoRegion, modeFor, pixelSelection } from "../app/selection";
import type { Point } from "../doc/geometry";
import { DraftOutline, pointerMapping, selectionDraft } from "./selectionDraft";
import { defineTool } from "./types";

/**
 * Freehand lasso: drag around an area; letting go closes the outline. Shift at
 * the start adds to the selection, ⌥ subtracts. A click without a drag
 * deselects. The path is thinned (to within a quarter of a screen pixel) before
 * it becomes a polygon region, so it stays light to fill and draw.
 */

/** Pointer moves shorter than this (CSS px) don't add a point. */
const MIN_STEP = 1.5;
const CLICK = 3;

export default defineTool({
  id: "lasso",
  label: "Lasso",
  shortcut: "l",
  cursor: "crosshair",
  order: 8,
  onPointerDown(e) {
    const mode = modeFor(e);
    const map = pointerMapping(e);
    const points: Point[] = [map.view(e)];
    selectionDraft.set({ kind: "lasso", points: [...points] });
    return {
      move(ev) {
        const p = map.view(ev);
        const last = points[points.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) < MIN_STEP) return;
        points.push(p);
        selectionDraft.set({ kind: "lasso", points: [...points] });
      },
      up(ev) {
        selectionDraft.set(null);
        points.push(map.view(ev));
        const spread = Math.max(...points.map((p) => Math.hypot(p.x - points[0].x, p.y - points[0].y)));
        if (spread < CLICK) {
          if (mode === "replace") pixelSelection.set([]);
          return;
        }
        // Canvas pixels per screen pixel, to thin the path by screen distance.
        const o = map.toCanvas({ x: 0, y: 0 });
        const u = map.toCanvas({ x: 1, y: 0 });
        const shape = lassoRegion(points.map(map.toCanvas), 0.25 * Math.hypot(u.x - o.x, u.y - o.y));
        if (shape) pixelSelection.set(combine(pixelSelection.get(), mode, shape));
      },
    };
  },
  Overlay: () => (
    <div className="selection-overlay">
      <DraftOutline />
    </div>
  ),
});
