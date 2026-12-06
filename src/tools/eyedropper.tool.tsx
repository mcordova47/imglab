import { useRef } from "react";
import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { Observable, useObservable } from "../app/observable";
import { apply, type Point } from "../doc/geometry";
import { defineTool } from "./types";

/**
 * Eyedropper: press and drag over the canvas to sample the composited image (what
 * you see, before the crop clips it). A loupe follows the pointer with the colour
 * under it and its hex; releasing sets the foreground colour. Transparent pixels
 * and points off the canvas pick nothing.
 */

type RGBA = [number, number, number, number];

/** What the loupe shows: where the pointer is (client coordinates) and the colour under it. */
interface Sample {
  clientX: number;
  clientY: number;
  color: RGBA | null;
}

const loupe = new Observable<Sample | null>(null);

export const toHex = ([r, g, b]: readonly number[]) =>
  "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

/**
 * Client (pointer) coordinates → canvas pixel coordinates: through the view to
 * output coordinates, then the output transform (crop, quarter turns,
 * straighten) back to the canvas.
 * (Track A may add a shared client ↔ canvas helper; this can switch to it.)
 */
function clientToCanvas(clientX: number, clientY: number): Point | null {
  const renderer = editor.renderer.get();
  if (!renderer) return null;
  return apply(renderer.outputTransform.toSource, editor.clientToImage(clientX, clientY));
}

async function sampleAt(clientX: number, clientY: number): Promise<RGBA | null> {
  const renderer = editor.renderer.get();
  const p = clientToCanvas(clientX, clientY);
  if (!renderer || !p) return null;
  const c = await renderer.readPixel(p.x, p.y);
  return c && c[3] > 0 ? c : null;
}

// Readbacks are async: run one at a time, always for the latest pointer position,
// so a fast drag can't queue up GPU work.
let wanted: { clientX: number; clientY: number } | null = null;
let busy = false;
let commitWhenIdle = false;

async function pump() {
  if (busy) return;
  busy = true;
  let last: RGBA | null = null;
  try {
    while (wanted) {
      const at = wanted;
      wanted = null;
      last = await sampleAt(at.clientX, at.clientY).catch(() => null);
      // Released meanwhile, and nothing newer to show: don't bring the loupe back.
      if (!commitWhenIdle || wanted) loupe.set({ ...at, color: last });
    }
  } finally {
    busy = false;
  }
  if (commitWhenIdle) {
    commitWhenIdle = false;
    if (last) foregroundColor.set(toHex(last));
    loupe.set(null);
  }
}

function request(e: PointerEvent) {
  wanted = { clientX: e.clientX, clientY: e.clientY };
  void pump();
}

function EyedropperOverlay() {
  const sample = useObservable(loupe);
  const ref = useRef<HTMLDivElement>(null);
  const rect = ref.current?.getBoundingClientRect();
  let content = null;
  if (sample && rect) {
    const x = sample.clientX - rect.left;
    const y = sample.clientY - rect.top;
    // Up and to the right of the pointer, so it doesn't cover the sampled spot;
    // below it near the top edge, left of it near the right edge.
    const left = x + 18 + 96 > rect.width ? x - 18 - 96 : x + 18;
    const top = y - 18 - 72 < 0 ? y + 18 : y - 18 - 72;
    const hex = sample.color ? toHex(sample.color) : null;
    content = (
      <div className="eyedropper-loupe" style={{ left, top }}>
        <div className={`swatch ${hex ? "" : "no-color"}`} style={hex ? { background: hex } : undefined} />
        <span className="hex">{hex ?? "None"}</span>
      </div>
    );
  }
  return (
    <div ref={ref} className="eyedropper-overlay">
      {content}
    </div>
  );
}

export default defineTool({
  id: "eyedropper",
  label: "Eyedropper",
  shortcut: "i",
  cursor: "crosshair",
  order: 20,
  onPointerDown(e) {
    commitWhenIdle = false;
    request(e);
    return {
      move: request,
      up(ev) {
        request(ev);
        commitWhenIdle = true;
      },
    };
  },
  Overlay: EyedropperOverlay,
});
