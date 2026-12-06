import { useEffect, useRef, useState } from "react";
import { editor } from "../app/editor";
import { Observable, useObservable } from "../app/observable";
import { setGeometry } from "../doc/document";
import {
  clampPoint,
  constrainAspect,
  effectiveCrop,
  frameOf,
  MAX_STRAIGHTEN,
  moveCrop,
  resizeCrop,
  rotateGeometry,
  straightenGeometry,
  type Frame,
  type Geometry,
  type Handle,
  type Point,
  type Rect,
} from "../doc/geometry";
import { docStore } from "../doc/store";
import { defineTool } from "./types";

/**
 * Crop, rotate 90° and straighten. While the tool is active the canvas shows the
 * whole (turned, straightened) image and the crop box is edited as a draft in
 * `editor.geometryPreview`. Return (or switching tools) applies it to the document
 * as a single edit; Esc throws it away.
 */

type AspectChoice = "free" | "original" | "square";
const ASPECTS: { id: AspectChoice; label: string }[] = [
  { id: "free", label: "Free" },
  { id: "original", label: "Original" },
  { id: "square", label: "Square" },
];
/** Remembered for the session. */
const aspectChoice = new Observable<AspectChoice>("free");

/** Below this many screen pixels, a click outside the box doesn't start a new crop. */
const DRAG_THRESHOLD = 3;

// ── Draft state ─────────────────────────────────────────────────────────────

const draft = () => editor.geometryPreview.get();
const setDraft = (g: Geometry) => editor.geometryPreview.set(g);

function sourceSize() {
  return docStore.get().canvas;
}

function frameFor(g: Geometry): Frame {
  const s = sourceSize()!;
  return frameOf(g, s.width, s.height);
}

function aspectOf(choice: AspectChoice, g: Geometry): number | null {
  if (choice === "square") return 1;
  if (choice === "original") {
    const f = frameFor(g);
    return f.fw / f.fh;
  }
  return null;
}

/** The crop before the current straighten gesture, so straightening back can regrow it. */
let straightenBase: Rect | null = null;

function setCropDraft(crop: Rect) {
  const g = draft();
  if (!g) return;
  straightenBase = null;
  setDraft({ ...g, crop });
}

/** The canvas the draft is for: a new document (a different canvas object) restarts it. */
let draftCanvas: object | null = null;
/** The document geometry the draft started from, to notice undo/redo underneath it. */
let draftBase: Geometry | null = null;
let active = false;
let cancelled = false;

function begin() {
  const doc = docStore.get();
  if (!doc.canvas) return;
  draftCanvas = doc.canvas;
  draftBase = doc.geometry;
  straightenBase = null;
  const g = doc.geometry;
  setDraft({ ...g, crop: effectiveCrop(g, doc.canvas.width, doc.canvas.height) });
}

function finish(apply: boolean) {
  const g = draft();
  if (apply && g) docStore.update((d) => setGeometry(d, g));
  editor.geometryPreview.set(null);
  draftCanvas = null;
  draftBase = null;
}

editor.activeTool.subscribe(() => {
  const now = editor.activeTool.get() === "crop";
  if (now === active) return;
  active = now;
  if (now) {
    begin();
  } else {
    finish(!cancelled);
    cancelled = false;
  }
});

// A document opened while cropping starts a fresh draft, and so does undo/redo of
// a crop while cropping (the draft follows the document instead of overwriting it).
docStore.subscribe(() => {
  const doc = docStore.get();
  if (!active || !doc.canvas) return;
  if (doc.canvas !== draftCanvas || doc.geometry !== draftBase) begin();
});

const applyAndExit = () => editor.activeTool.set("hand");
const cancelAndExit = () => {
  cancelled = true;
  editor.activeTool.set("hand");
};

// ── Pointer helpers ─────────────────────────────────────────────────────────

const framePoint = (e: { clientX: number; clientY: number }): Point => editor.clientToImage(e.clientX, e.clientY);

/** Follow a drag that started on an overlay element (which must stop the canvas's own drag). */
function followDrag(
  e: React.PointerEvent,
  move: (ev: PointerEvent) => void,
  done?: () => void,
) {
  e.stopPropagation();
  e.preventDefault();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const up = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    done?.();
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

// ── Overlay ─────────────────────────────────────────────────────────────────

const HANDLES: (Handle & { cursor: string })[] = [
  { hx: -1, hy: -1, cursor: "nwse-resize" },
  { hx: 0, hy: -1, cursor: "ns-resize" },
  { hx: 1, hy: -1, cursor: "nesw-resize" },
  { hx: 1, hy: 0, cursor: "ew-resize" },
  { hx: 1, hy: 1, cursor: "nwse-resize" },
  { hx: 0, hy: 1, cursor: "ns-resize" },
  { hx: -1, hy: 1, cursor: "nesw-resize" },
  { hx: -1, hy: 0, cursor: "ew-resize" },
];

/** Shared "a drag is in progress" flag, so drags started on the canvas also show the thirds. */
const dragging = new Observable(false);

function CropOverlay() {
  const g = useObservable(editor.geometryPreview);
  const view = useObservable(editor.view);
  const isDragging = useObservable(dragging);
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = rootRef.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyAndExit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelAndExit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const crop = g?.crop;
  const toScreen = (p: Point) => ({
    x: size.width / 2 + (p.x - view.cx) * view.zoom,
    y: size.height / 2 + (p.y - view.cy) * view.zoom,
  });

  // Trackpad zoom/pan over the box should still reach the canvas.
  const forwardWheel = (e: React.WheelEvent) => {
    rootRef.current?.closest(".canvas-wrap")?.querySelector("canvas")?.dispatchEvent(
      new WheelEvent("wheel", e.nativeEvent),
    );
  };

  const startMove = (e: React.PointerEvent) => {
    if (!g || !crop || e.button !== 0) return;
    const f = frameFor(g);
    const start = framePoint(e);
    dragging.set(true);
    followDrag(
      e,
      (ev) => {
        const p = framePoint(ev);
        setCropDraft(moveCrop(crop, p.x - start.x, p.y - start.y, f));
      },
      () => dragging.set(false),
    );
  };

  const startResize = (e: React.PointerEvent, h: Handle) => {
    if (!g || !crop || e.button !== 0) return;
    const f = frameFor(g);
    const aspect = aspectOf(aspectChoice.get(), g);
    dragging.set(true);
    followDrag(
      e,
      (ev) => setCropDraft(resizeCrop(crop, h, framePoint(ev), aspect, f)),
      () => dragging.set(false),
    );
  };

  let box = null;
  if (crop) {
    const tl = toScreen({ x: crop.x, y: crop.y });
    const br = toScreen({ x: crop.x + crop.width, y: crop.y + crop.height });
    box = (
      <div
        className="crop-box"
        style={{ left: tl.x, top: tl.y, width: br.x - tl.x, height: br.y - tl.y }}
        onPointerDown={startMove}
        onWheel={forwardWheel}
      >
        {isDragging && <div className="crop-thirds" />}
        {HANDLES.map((h) => (
          <div
            key={`${h.hx},${h.hy}`}
            className="crop-handle"
            style={{
              left: `${((h.hx + 1) / 2) * 100}%`,
              top: `${((h.hy + 1) / 2) * 100}%`,
              cursor: h.cursor,
            }}
            onPointerDown={(e) => startResize(e, h)}
          />
        ))}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="crop-overlay">
      {box}
      {g && <CropStrip g={g} />}
    </div>
  );
}

function CropStrip({ g }: { g: Geometry }) {
  const choice = useObservable(aspectChoice);

  const chooseAspect = (id: AspectChoice) => {
    aspectChoice.set(id);
    const aspect = aspectOf(id, g);
    if (aspect && g.crop) setCropDraft(constrainAspect(g.crop, aspect));
  };

  const rotate = (dir: 1 | -1) => {
    const s = sourceSize();
    if (!s) return;
    straightenBase = null;
    setDraft(rotateGeometry(g, dir, s.width, s.height));
  };

  const straighten = (degrees: number) => {
    const s = sourceSize();
    if (!s) return;
    straightenBase ??= g.crop;
    setDraft(straightenGeometry(g, degrees, straightenBase, s.width, s.height));
  };

  return (
    <div className="crop-strip" onPointerDown={(e) => e.stopPropagation()}>
      <div className="segmented">
        {ASPECTS.map((a) => (
          <button key={a.id} className={choice === a.id ? "active" : ""} onClick={() => chooseAspect(a.id)}>
            {a.label}
          </button>
        ))}
      </div>
      <button onClick={() => rotate(-1)} title="Rotate 90° left">
        ↺
      </button>
      <button onClick={() => rotate(1)} title="Rotate 90° right">
        ↻
      </button>
      <label className="straighten" title="Straighten (double-click to reset)" onDoubleClick={() => straighten(0)}>
        <span>Straighten</span>
        <input
          type="range"
          min={-MAX_STRAIGHTEN}
          max={MAX_STRAIGHTEN}
          step={0.1}
          value={g.straighten}
          onChange={(e) => straighten(Number(e.target.value))}
        />
        <span className="straighten-value">{g.straighten.toFixed(1)}°</span>
      </label>
      <button onClick={cancelAndExit} title="Esc">
        Cancel
      </button>
      <button className="primary" onClick={applyAndExit} title="Return">
        Done
      </button>
    </div>
  );
}

// ── Tool ────────────────────────────────────────────────────────────────────

export default defineTool({
  id: "crop",
  label: "Crop",
  shortcut: "c",
  cursor: "crosshair",
  order: 10,
  /** Dragging outside the box draws a new crop. */
  onPointerDown(e) {
    const g = draft();
    if (!g) return;
    const f = frameFor(g);
    const anchor = clampPoint(framePoint(e), f);
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    return {
      move(ev) {
        if (!started && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
        if (!started) dragging.set(true);
        started = true;
        const p = framePoint(ev);
        const h: Handle = { hx: p.x < anchor.x ? -1 : 1, hy: p.y < anchor.y ? -1 : 1 };
        const start = { x: anchor.x, y: anchor.y, width: 0, height: 0 };
        setCropDraft(resizeCrop(start, h, p, aspectOf(aspectChoice.get(), g), f));
      },
      up() {
        dragging.set(false);
      },
    };
  },
  Overlay: CropOverlay,
});
