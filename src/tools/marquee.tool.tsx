import { useObservable } from "../app/observable";
import {
  combine,
  constrainSquare,
  hasSelection,
  marqueeRegion,
  marqueeShape,
  modeFor,
  pixelSelection,
} from "../app/selection";
import type { Point } from "../doc/geometry";
import { DraftOutline, pointerMapping, selectionDraft } from "./selectionDraft";
import { defineTool } from "./types";

/**
 * Marquee selection: drag a rectangle or an ellipse (the strip, or Shift+M,
 * switches). Shift at the start adds to the selection, ⌥ subtracts; Shift held
 * while dragging makes it a square or circle (when Shift started an add, let go
 * and press it again). A click without a drag deselects. The selection is editor
 * state (src/app/selection.ts), so none of this is an undo step.
 */

/** Below this many CSS pixels, a press is a click, not a drag. */
const CLICK = 3;

function MarqueeOverlay() {
  const shape = useObservable(marqueeShape);
  const button = (id: "rect" | "ellipse", label: string, icon: React.ReactNode) => (
    <button className={shape === id ? "on" : ""} title={`${label} (Shift+M switches)`} aria-label={label} onClick={() => marqueeShape.set(id)}>
      {icon}
    </button>
  );
  return (
    <div className="selection-overlay">
      <DraftOutline />
      <div className="crop-strip selection-strip" onPointerDown={(e) => e.stopPropagation()}>
        <div className="segmented">
          {button("rect", "Rectangle", <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden><rect x="2" y="3" width="10" height="8" /></svg>)}
          {button("ellipse", "Ellipse", <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden><ellipse cx="7" cy="7" rx="5" ry="4" /></svg>)}
        </div>
        <span className="selection-hint">⇧ add · ⌥ subtract</span>
      </div>
    </div>
  );
}

export default defineTool({
  id: "marquee",
  label: "Marquee",
  shortcut: "m",
  cursor: "crosshair",
  order: 7,
  onPointerDown(e) {
    const mode = modeFor(e);
    const kind = marqueeShape.get();
    const map = pointerMapping(e);
    const a = map.view(e);
    // Shift that chose "add" doesn't also constrain until it's pressed again.
    let constrainArmed = !(mode === "add" && hasSelection());
    const corner = (ev: PointerEvent): Point => {
      if (!ev.shiftKey) constrainArmed = true;
      const b = map.view(ev);
      return constrainArmed && ev.shiftKey ? constrainSquare(a, b) : b;
    };
    selectionDraft.set({ kind, a, b: a });
    return {
      move(ev) {
        selectionDraft.set({ kind, a, b: corner(ev) });
      },
      up(ev) {
        const b = corner(ev);
        selectionDraft.set(null);
        if (Math.abs(b.x - a.x) < CLICK && Math.abs(b.y - a.y) < CLICK) {
          if (mode === "replace") pixelSelection.set([]);
          return;
        }
        const shape = marqueeRegion(kind, a, b, map.toCanvas);
        if (shape) pixelSelection.set(combine(pixelSelection.get(), mode, shape));
      },
    };
  },
  Overlay: MarqueeOverlay,
});
