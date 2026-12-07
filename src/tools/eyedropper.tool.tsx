import { useRef } from "react";
import { colorPick, foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { Observable, useObservable } from "../app/observable";
import { apply, type Point } from "../doc/geometry";
import { docStore } from "../doc/store";
import { defineTool } from "./types";

/**
 * Eyedropper: while it's the active tool, a loupe follows the pointer over the
 * canvas with the colour under it and its hex. Clicking (or releasing a drag) sets
 * the foreground colour. It samples the composited image: what you see, before the
 * crop clips it. Transparent pixels and points off the canvas pick nothing.
 */

type RGBA = [number, number, number, number];

interface At {
  clientX: number;
  clientY: number;
}

/** What the loupe shows: where the pointer is (client coordinates) and the colour under it. */
interface Sample extends At {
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

async function sampleAt({ clientX, clientY }: At): Promise<RGBA | null> {
  const renderer = editor.renderer.get();
  const p = clientToCanvas(clientX, clientY);
  if (!renderer || !p) return null;
  const c = await renderer.readPixel(p.x, p.y);
  return c && c[3] > 0 ? c : null;
}

// ── Sampling ────────────────────────────────────────────────────────────────
// Readbacks are async. At most one is in flight and at most one starts per
// animation frame, always for the latest position; the loupe moves with the
// pointer at once and shows the latest result until the next read lands.

/** Where the loupe is, or null when it's hidden. */
let pointer: At | null = null;
/** The latest position to read, numbered so results can be matched to it. */
let target: (At & { seq: number }) | null = null;
let seq = 0;
let readSeq = -1;
let lastColor: RGBA | null = null;
let busy = false;
let framePending = false;
/** A click is waiting for the read of this position to set the foreground colour. */
let commitSeq: number | null = null;

function schedule() {
  if (framePending || busy) return;
  framePending = true;
  requestAnimationFrame(read);
}

async function read() {
  framePending = false;
  const t = target;
  if (!t || t.seq === readSeq) return;
  busy = true;
  const color = await sampleAt(t).catch(() => null);
  busy = false;
  readSeq = t.seq;
  lastColor = color;
  if (pointer) loupe.set({ ...pointer, color });
  if (commitSeq !== null && readSeq >= commitSeq) {
    commitSeq = null;
    if (color) commit(toHex(color));
  }
  if (target && target.seq !== readSeq) schedule();
}

/** A picked colour: to whoever asked for a pick (then back to their tool), or the foreground colour. */
function commit(hex: string) {
  const pick = colorPick.get();
  if (!pick) return foregroundColor.set(hex);
  colorPick.set(null);
  pick.apply(hex);
  editor.activeTool.set(pick.returnTo);
}

/** Show the loupe at the pointer and sample there. */
function track(e: At) {
  pointer = { clientX: e.clientX, clientY: e.clientY };
  target = { ...pointer, seq: ++seq };
  loupe.set({ ...pointer, color: lastColor });
  schedule();
}

function hide() {
  pointer = null;
  loupe.set(null);
  if (commitSeq === null) target = null; // a pending click still gets its colour
}

// Hide when switching tools; resample in place when the image or view changes.
editor.activeTool.subscribe(() => {
  if (editor.activeTool.get() === "eyedropper") return;
  commitSeq = null;
  colorPick.set(null); // a pick someone asked for ends with the tool
  hide();
});
const resample = () => {
  if (pointer) track(pointer);
};
docStore.subscribe(resample);
editor.view.subscribe(resample);

// ── Loupe ───────────────────────────────────────────────────────────────────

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

// ── Tool ────────────────────────────────────────────────────────────────────

export default defineTool({
  id: "eyedropper",
  label: "Eyedropper",
  shortcut: "i",
  cursor: "crosshair",
  order: 20,
  onPointerMove: track,
  onPointerLeave: hide,
  onPointerDown(e) {
    commitSeq = null;
    track(e);
    return {
      move: track,
      up(ev) {
        track(ev);
        commitSeq = seq;
        // Released outside the canvas: no hover follows, so hide now.
        const r = (ev.currentTarget as HTMLElement | null)?.getBoundingClientRect();
        if (r && (ev.clientX < r.left || ev.clientX >= r.right || ev.clientY < r.top || ev.clientY >= r.bottom)) {
          hide();
        }
      },
    };
  },
  Overlay: EyedropperOverlay,
});
