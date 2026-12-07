import { useEffect, useRef, useState } from "react";
import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import { isEnabled, runCommand } from "../commands/registry";
import { allLayers, findLayer, ROOT_ID, setTransform, translateLayers, type Layer } from "../doc/document";
import { scaleTextLayer } from "../app/textRaster";
import { currentCandidates, shouldSnap, snapGuides, snapThreshold } from "../app/snapping";
import {
  layerBounds,
  scaleGuides,
  selectionBounds,
  snapMove,
  snapRotation,
  snapScalePointer,
  type SnapGuide,
} from "../doc/snap";
import { editTextAt } from "./text.tool";
import type { Point } from "../doc/geometry";
import { docStore, useDocument } from "../doc/store";
import {
  corners,
  handlePoint,
  layerAt,
  invert,
  layerBox,
  resizeCursor,
  rotateTransform,
  scaleTransform,
  type LayerBox,
  type ScaleHandle,
} from "../doc/transform";
import { defineTool } from "./types";

/**
 * Move, scale and rotate layers. Click picks the topmost visible layer under the
 * pointer (clicking empty canvas keeps the selection); dragging moves the
 * selection. The selected layer gets a box with scale handles, and dragging just
 * outside a corner rotates it. Arrow keys nudge. Every drag or held-arrow run is
 * one undo step.
 *
 * Positions: the canvas shows the *output* (after the document's crop and turns),
 * while transforms live in canvas pixels, so pointer positions go through
 * `editor.clientToCanvas` and the overlay is drawn with `editor.canvasToView`.
 *
 * Snapping (src/doc/snap.ts): moving and scaling line the selection's bounds up
 * with the canvas's and other layers' edges and centres, and rotation is pulled to
 * quarter turns. Holding ⌘ during a drag, or the toolbar's magnet, turns it off.
 * Arrow-key nudges never snap.
 */

/** Rotation snaps to this with Shift held. */
const SNAP_DEGREES = 15;

const canvasPoint = (e: { clientX: number; clientY: number }): Point => editor.clientToCanvas(e.clientX, e.clientY);

/** Selected layers other than the whole image. */
const selectedIds = () =>
  editor
    .selectedLayers()
    .map((l) => l.id)
    .filter((id) => id !== ROOT_ID);

/** Follow a drag that started on an overlay element (which must stop the canvas's own drag). */
function followDrag(e: React.PointerEvent, move: (ev: PointerEvent) => void, done: () => void) {
  e.stopPropagation();
  e.preventDefault();
  const el = e.currentTarget as Element;
  el.setPointerCapture(e.pointerId);
  const up = () => {
    el.removeEventListener("pointermove", move as EventListener);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    done();
  };
  el.addEventListener("pointermove", move as EventListener);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

// ── Overlay ─────────────────────────────────────────────────────────────────

const HANDLES: ScaleHandle[] = [
  { hx: -1, hy: -1 },
  { hx: 0, hy: -1 },
  { hx: 1, hy: -1 },
  { hx: 1, hy: 0 },
  { hx: 1, hy: 1 },
  { hx: 0, hy: 1 },
  { hx: -1, hy: 1 },
  { hx: -1, hy: 0 },
];

const ROTATE_CURSOR =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>" +
  "<g fill='none' stroke-linecap='round' stroke-linejoin='round'>" +
  "<path d='M6 15a7 7 0 1 0 2-9' stroke='white' stroke-width='4'/><path d='M4 3.5v4.5h4.5' stroke='white' stroke-width='4'/>" +
  "<path d='M6 15a7 7 0 1 0 2-9' stroke='black' stroke-width='1.6'/><path d='M4 3.5v4.5h4.5' stroke='black' stroke-width='1.6'/>" +
  "</g></svg>\") 12 12, crosshair";

/** Size of the area just outside each corner that rotates, in CSS pixels. */
const ROTATE_RADIUS = 14;
const HANDLE_SIZE = 9;

function MoveOverlay() {
  const doc = useDocument();
  useObservable(editor.view);
  const selection = useObservable(editor.selection);
  const guides = useObservable(snapGuides);
  const rootRef = useRef<HTMLDivElement>(null);
  const [, setSize] = useState({ width: 0, height: 0 });

  // Re-render when the canvas area resizes (positions depend on it).
  useEffect(() => {
    const el = rootRef.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Arrow keys nudge the selection by one screen pixel's worth of canvas (10 with Shift).
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement);
    const ARROWS: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const onDown = (e: KeyboardEvent) => {
      const dir = ARROWS[e.key];
      if (!dir || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const ids = selectedIds();
      if (!ids.length) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const v = editor.screenToCanvasVector(dir[0] * step, dir[1] * step);
      docStore.update((d) => translateLayers(d, ids, v.x, v.y), { group: "move:nudge" });
    };
    const onUp = (e: KeyboardEvent) => {
      if (ARROWS[e.key]) docStore.endGroup();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      docStore.endGroup();
    };
  }, []);

  const selected = selection.map((id) => allLayers(doc.root).find((l) => l.id === id)).filter((l): l is Layer => !!l);
  const single = selected.length === 1 ? selected[0] : null;
  const box = single && layerBox(single);
  // Groups and multiple selections: outline each placed layer inside, without handles.
  const outlined = box
    ? []
    : selected
        .filter((l) => l.id !== ROOT_ID)
        .flatMap(allLayers)
        .map(layerBox)
        .filter((b): b is LayerBox => !!b);

  const outline = (b: LayerBox) =>
    corners(b.transform, b.width, b.height)
      .map(editor.canvasToView, editor)
      .map((p) => `${p.x},${p.y}`)
      .join(" ");

  return (
    <div ref={rootRef} className="move-overlay">
      <svg className="move-svg">
        {outlined.map((b, i) => (
          <polygon key={i} className="move-outline" points={outline(b)} />
        ))}
        {single && box && <TransformBox layerId={single.id} box={box} outline={outline(box)} />}
        {guides.map((g, i) => (
          <SnapGuideLine key={i} guide={g} />
        ))}
      </svg>
      <MoveStrip />
    </div>
  );
}

/** A matched snap line, from canvas pixels to the view (so it follows the document's turns and crop). */
function SnapGuideLine({ guide: g }: { guide: SnapGuide }) {
  const a = editor.canvasToView(g.axis === "x" ? { x: g.value, y: g.from } : { x: g.from, y: g.value });
  const b = editor.canvasToView(g.axis === "x" ? { x: g.value, y: g.to } : { x: g.to, y: g.value });
  return <line className="snap-guide" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
}

function TransformBox({ layerId, box, outline }: { layerId: string; box: LayerBox; outline: string }) {
  const { transform: t, width: w, height: h } = box;
  const view = (p: Point) => editor.canvasToView(p);
  const centre = view({ x: t.x, y: t.y });

  const startScale = (e: React.PointerEvent, handle: ScaleHandle) => {
    if (e.button !== 0) return;
    // Text scales by its font size (proportionally), so it's drawn afresh and stays sharp.
    const layer = findLayer(docStore.get().root, layerId);
    const text = layer?.kind === "text" ? layer : null;
    const candidates = currentCandidates([layerId]);
    const corner = !!handle.hx && !!handle.hy;
    followDrag(
      e,
      (ev) => {
        let p = canvasPoint(ev);
        let sides = { x: 0, y: 0 };
        if (candidates && shouldSnap(ev)) {
          const proportional = !!text || corner !== ev.shiftKey;
          ({ p, sides } = snapScalePointer(t, w, h, handle, p, ev.shiftKey, proportional, candidates, snapThreshold()));
        }
        if (text) docStore.update((d) => scaleTextLayer(d, text, handle, p), { group: "move:scale" });
        else docStore.update((d) => setTransform(d, layerId, scaleTransform(t, w, h, handle, p, ev.shiftKey)), { group: "move:scale" });
        const scaled = candidates && (sides.x || sides.y) ? findLayer(docStore.get().root, layerId) : null;
        const bounds = scaled && layerBounds(scaled);
        // Text snaps only as finely as its font size steps, so its guides allow a little.
        snapGuides.set(bounds ? scaleGuides(bounds, sides, candidates!, text ? snapThreshold() : undefined) : []);
      },
      endDrag,
    );
  };

  const startRotate = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const from = canvasPoint(e);
    followDrag(
      e,
      (ev) => {
        const turned = rotateTransform(t, from, canvasPoint(ev), ev.shiftKey ? SNAP_DEGREES : 0);
        // Shift's steps already include the quarter turns; otherwise a gentle pull to them.
        const next = !ev.shiftKey && shouldSnap(ev) ? { ...turned, rotation: snapRotation(turned.rotation) } : turned;
        docStore.update((d) => setTransform(d, layerId, next), { group: "move:rotate" });
      },
      endDrag,
    );
  };

  const handles = HANDLES.map((hd) => ({ hd, p: view(handlePoint(t, w, h, hd)) }));
  // Canvas → screen directions go through the output transform's inverse (quarter turns, straighten).
  const toSource = editor.currentOutput()?.toSource;
  const canvasToScreen = toSource ? invert(toSource) : undefined;
  const isCorner = (hd: ScaleHandle) => hd.hx !== 0 && hd.hy !== 0;
  return (
    <>
      <polygon className="move-box" points={outline} />
      {handles.filter(({ hd }) => isCorner(hd)).map(({ hd, p }) => {
        // Just outside the corner, away from the centre.
        const len = Math.hypot(p.x - centre.x, p.y - centre.y) || 1;
        const off = ROTATE_RADIUS * 0.8;
        return (
          <circle
            key={`r${hd.hx},${hd.hy}`}
            className="move-rotate"
            cx={p.x + ((p.x - centre.x) / len) * off}
            cy={p.y + ((p.y - centre.y) / len) * off}
            r={ROTATE_RADIUS}
            style={{ cursor: ROTATE_CURSOR }}
            onPointerDown={startRotate}
          />
        );
      })}
      {[...handles.filter(({ hd }) => !isCorner(hd)), ...handles.filter(({ hd }) => isCorner(hd))].map(({ hd, p }) => (
        <rect
          key={`${hd.hx},${hd.hy}`}
          className="move-handle"
          x={p.x - HANDLE_SIZE / 2}
          y={p.y - HANDLE_SIZE / 2}
          width={HANDLE_SIZE}
          height={HANDLE_SIZE}
          style={{ cursor: resizeCursor(hd, t.rotation, canvasToScreen) }}
          onPointerDown={(e) => startScale(e, hd)}
        />
      ))}
    </>
  );
}

/** Flip and reset for the selection, along the bottom edge like the crop tool's strip. */
function MoveStrip() {
  useDocument();
  useObservable(editor.selection);
  const button = (id: string, label: string, title: string) => (
    <button onClick={() => runCommand(id)} disabled={!isEnabled(id)} title={title}>
      {label}
    </button>
  );
  return (
    <div className="crop-strip move-strip" onPointerDown={(e) => e.stopPropagation()}>
      {button("layer.flip-horizontal", "Flip ↔", "Flip Horizontal")}
      {button("layer.flip-vertical", "Flip ↕", "Flip Vertical")}
      {button("layer.reset-transform", "Reset", "Reset transform: fit the canvas, centred")}
    </div>
  );
}

/** End a drag: one undo step, and no guides left behind. */
function endDrag() {
  docStore.endGroup();
  snapGuides.set([]);
}

// ── Tool ────────────────────────────────────────────────────────────────────

const DOUBLE_CLICK_MS = 400;
/** The last press that hit a layer, to notice a double click. */
let lastClick: { id: string; time: number } | null = null;

export default defineTool({
  id: "move",
  label: "Move",
  shortcut: "v",
  cursor: "default",
  order: 5,
  onPointerDown(e) {
    const start = canvasPoint(e);
    const hit = layerAt(docStore.get().root, start);
    // A second click on a text layer edits its text, with the text tool.
    const now = performance.now();
    const again = hit && lastClick && lastClick.id === hit.layer.id && now - lastClick.time < DOUBLE_CLICK_MS;
    lastClick = hit ? { id: hit.layer.id, time: now } : null;
    if (again && hit.layer.kind === "text") {
      lastClick = null;
      editTextAt(hit.layer, start);
      return;
    }
    if (hit) {
      const current = new Set(selectedIds());
      const inSelection = [hit.layer, ...hit.ancestors].some((l) => current.has(l.id));
      if (!inSelection) editor.select([hit.layer.id]);
    }
    const ids = selectedIds();
    if (!ids.length) return;
    const box = selectionBounds(editor.selectedLayers().filter((l) => l.id !== ROOT_ID));
    const candidates = box && currentCandidates(ids);
    let applied = { x: 0, y: 0 };
    return {
      move(ev) {
        const p = canvasPoint(ev);
        const raw = { x: p.x - start.x, y: p.y - start.y };
        // Whole canvas pixels, so 1:1 layers stay sharp, unless snapped exactly onto a line.
        const total = { x: Math.round(raw.x), y: Math.round(raw.y) };
        if (box && candidates && shouldSnap(ev)) {
          const snap = snapMove(box, raw.x, raw.y, candidates, snapThreshold());
          if (snap.snappedX) total.x = snap.dx;
          if (snap.snappedY) total.y = snap.dy;
          snapGuides.set(snap.guides);
        } else snapGuides.set([]);
        const dx = total.x - applied.x;
        const dy = total.y - applied.y;
        if (!dx && !dy) return;
        applied = total;
        docStore.update((d) => translateLayers(d, ids, dx, dy), { group: "move:drag" });
      },
      up() {
        endDrag();
      },
    };
  },
  Overlay: MoveOverlay,
});
