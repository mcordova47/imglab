import { useEffect, useRef, useState } from "react";
import { editor } from "../app/editor";
import { Observable, useObservable } from "../app/observable";
import { isEnabled, runCommand } from "../commands/registry";
import { findLayer, ROOT_ID, setTransform, translateLayers, type Transform } from "../doc/document";
import { scaleTextLayer, scaleTextLayerBy } from "../app/textRaster";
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
import {
  boundsBox,
  boundsCentre,
  layersInRect,
  placedLayers,
  rotateLayers,
  scaleBounds,
  scaleLayers,
  selectionUnits,
} from "../doc/multiTransform";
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
import { defineTool, type DragHandlers } from "./types";

/**
 * Move, scale and rotate layers. Click picks the topmost visible layer under the
 * pointer, Shift-click adds it to the selection or takes it out, and dragging
 * moves the selection. Clicking empty canvas selects the whole image; dragging
 * there draws a selection rectangle that picks the layers wholly inside it (⌥:
 * any it touches; Shift: added to the selection). One selected layer gets a box
 * turned with it; several (or a group) get one shared, upright box around them
 * all. Dragging a handle scales, and dragging just outside a corner rotates (a
 * shared box about its centre). Arrow keys nudge. Every drag or held-arrow run is
 * one undo step. The strip aligns and distributes (src/commands/align.command.ts).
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
  const marquee = useObservable(marqueeRect);
  const rotating = useObservable(rotatingBox);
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

  const units = selectionUnits(doc.root, selection);
  const placed = placedLayers(doc.root, selection);
  // One placed layer: its own box, turned with it. Several, or a group: one shared upright box.
  const single = units.length === 1 && placed.length === 1 && units[0] === placed[0] ? placed[0] : null;
  const box = single && layerBox(single);
  const bounds = !single && placed.length ? selectionBounds(units) : null;
  const shared = bounds && (rotating ?? boundsBox(bounds));
  // Each layer in a shared box gets a dashed outline.
  const outlined = shared ? placed.map(layerBox).filter((b): b is LayerBox => !!b) : [];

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
        {single && box && (
          <TransformBox
            box={box}
            outline={outline(box)}
            onScale={(e, hd) => startScale(e, hd, single.id, box)}
            onRotate={(e) => startRotate(e, single.id, box.transform)}
          />
        )}
        {shared && (
          <TransformBox box={shared} outline={outline(shared)} onScale={startSharedScale} onRotate={startSharedRotate} />
        )}
        {guides.map((g, i) => (
          <SnapGuideLine key={i} guide={g} />
        ))}
        {marquee && <MarqueeRect a={marquee.a} b={marquee.b} />}
      </svg>
      <MoveStrip />
    </div>
  );
}

/** The selection rectangle being dragged, in view pixels. */
function MarqueeRect({ a, b }: { a: Point; b: Point }) {
  return (
    <rect
      className="move-marquee"
      x={Math.min(a.x, b.x)}
      y={Math.min(a.y, b.y)}
      width={Math.abs(b.x - a.x)}
      height={Math.abs(b.y - a.y)}
    />
  );
}

/** A matched snap line, from canvas pixels to the view (so it follows the document's turns and crop). */
function SnapGuideLine({ guide: g }: { guide: SnapGuide }) {
  const a = editor.canvasToView(g.axis === "x" ? { x: g.value, y: g.from } : { x: g.from, y: g.value });
  const b = editor.canvasToView(g.axis === "x" ? { x: g.value, y: g.to } : { x: g.to, y: g.value });
  return <line className="snap-guide" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
}

// ── Drags on a box's handles ────────────────────────────────────────────────

/** Scale one layer from its handle. Text scales by its font size (proportionally), so it's drawn afresh and stays sharp. */
function startScale(e: React.PointerEvent, handle: ScaleHandle, layerId: string, box: LayerBox) {
  if (e.button !== 0) return;
  const { transform: t, width: w, height: h } = box;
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
}

/** Rotate one layer about its centre. */
function startRotate(e: React.PointerEvent, layerId: string, t: Transform) {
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
}

/** The selection as it is when a shared-box drag starts: its placed layers and their combined bounds. */
function sharedStart() {
  const ids = selectedIds();
  const root = docStore.get().root;
  const layers = placedLayers(root, ids);
  const bounds = selectionBounds(selectionUnits(root, ids));
  return bounds && { ids, layers, bounds };
}

/**
 * Scale several layers from the shared box's handle: positions and sizes stretch
 * with the box, about the opposite side or corner. With text in the selection
 * the box keeps its aspect ratio, as text does on its own.
 */
function startSharedScale(e: React.PointerEvent, handle: ScaleHandle) {
  if (e.button !== 0) return;
  const start = sharedStart();
  if (!start) return;
  const { ids, layers, bounds: from } = start;
  const box = boundsBox(from);
  const text = layers.some((l) => l.kind === "text");
  const candidates = currentCandidates(ids);
  const corner = !!handle.hx && !!handle.hy;
  followDrag(
    e,
    (ev) => {
      let p = canvasPoint(ev);
      let sides = { x: 0, y: 0 };
      if (candidates && shouldSnap(ev)) {
        const proportional = text || corner !== ev.shiftKey;
        const shift = text ? !corner : ev.shiftKey;
        const { transform: t, width: w, height: h } = box;
        ({ p, sides } = snapScalePointer(t, w, h, handle, p, shift, proportional, candidates, snapThreshold()));
      }
      const to = scaleBounds(from, handle, p, ev.shiftKey, text);
      docStore.update((d) => scaleLayers(d, layers, from, to, scaleTextLayerBy), { group: "move:scale" });
      const after = sides.x || sides.y ? selectionBounds(selectionUnits(docStore.get().root, ids)) : null;
      snapGuides.set(after ? scaleGuides(after, sides, candidates!, text ? snapThreshold() : undefined) : []);
    },
    endDrag,
  );
}

/** The shared box while it's being turned (drawn turned with the layers), or null. */
const rotatingBox = new Observable<LayerBox | null>(null);

/** Rotate several layers together about the shared box's centre. */
function startSharedRotate(e: React.PointerEvent) {
  if (e.button !== 0) return;
  const start = sharedStart();
  if (!start) return;
  const { layers, bounds } = start;
  const box = boundsBox(bounds);
  const centre = boundsCentre(bounds);
  const from = canvasPoint(e);
  followDrag(
    e,
    (ev) => {
      const turned = rotateTransform(box.transform, from, canvasPoint(ev), ev.shiftKey ? SNAP_DEGREES : 0);
      const deg = !ev.shiftKey && shouldSnap(ev) ? snapRotation(turned.rotation) : turned.rotation;
      rotatingBox.set({ ...box, transform: { ...box.transform, rotation: deg } });
      docStore.update((d) => rotateLayers(d, layers, centre, deg), { group: "move:rotate" });
    },
    () => {
      rotatingBox.set(null);
      endDrag();
    },
  );
}

/** A box with scale handles, and rotate areas just outside its corners. */
function TransformBox({
  box,
  outline,
  onScale,
  onRotate,
}: {
  box: LayerBox;
  outline: string;
  onScale: (e: React.PointerEvent, handle: ScaleHandle) => void;
  onRotate: (e: React.PointerEvent) => void;
}) {
  const { transform: t, width: w, height: h } = box;
  const view = (p: Point) => editor.canvasToView(p);
  const centre = view({ x: t.x, y: t.y });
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
            onPointerDown={onRotate}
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
          onPointerDown={(e) => onScale(e, hd)}
        />
      ))}
    </>
  );
}

/** The align and distribute icons: a reference line and the boxes lined up on it, or spread between two. */
const ALIGN_ICONS: { id: string; title: string; line?: [number, number, number, number]; boxes: [number, number, number, number][] }[] = [
  { id: "align.left", title: "Align Left", line: [2, 1, 2, 15], boxes: [[4, 3, 10, 3.5], [4, 9.5, 6, 3.5]] },
  { id: "align.centre", title: "Align Centres", line: [8, 1, 8, 15], boxes: [[3, 3, 10, 3.5], [5, 9.5, 6, 3.5]] },
  { id: "align.right", title: "Align Right", line: [14, 1, 14, 15], boxes: [[2, 3, 10, 3.5], [6, 9.5, 6, 3.5]] },
  { id: "align.top", title: "Align Top", line: [1, 2, 15, 2], boxes: [[3, 4, 3.5, 10], [9.5, 4, 3.5, 6]] },
  { id: "align.middle", title: "Align Middles", line: [1, 8, 15, 8], boxes: [[3, 3, 3.5, 10], [9.5, 5, 3.5, 6]] },
  { id: "align.bottom", title: "Align Bottom", line: [1, 14, 15, 14], boxes: [[3, 2, 3.5, 10], [9.5, 6, 3.5, 6]] },
];
const DISTRIBUTE_ICONS: typeof ALIGN_ICONS = [
  { id: "distribute.horizontal", title: "Distribute Horizontally (equal gaps)", boxes: [[1, 4, 3, 8], [6.5, 2, 3, 12], [12, 5, 3, 6]] },
  { id: "distribute.vertical", title: "Distribute Vertically (equal gaps)", boxes: [[4, 1, 8, 3], [2, 6.5, 12, 3], [5, 12, 6, 3]] },
];

/** Flip, reset, align and distribute for the selection, along the bottom edge like the crop tool's strip. */
function MoveStrip() {
  useDocument();
  useObservable(editor.selection);
  const button = (id: string, label: string, title: string) => (
    <button onClick={() => runCommand(id)} disabled={!isEnabled(id)} title={title}>
      {label}
    </button>
  );
  // Align and distribute show only when they apply (align: any layer; distribute: three or more).
  const icons = (list: typeof ALIGN_ICONS) =>
    list.some((i) => isEnabled(i.id)) && (
      <div className="move-icons">
        {list.map(({ id, title, line, boxes }) => (
          <button key={id} className="icon-button" onClick={() => runCommand(id)} title={title} aria-label={title}>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              {boxes.map(([x, y, w, h], i) => (
                <rect key={i} x={x} y={y} width={w} height={h} rx={0.5} />
              ))}
              {line && <line x1={line[0]} y1={line[1]} x2={line[2]} y2={line[3]} />}
            </svg>
          </button>
        ))}
      </div>
    );
  return (
    <div className="crop-strip move-strip" onPointerDown={(e) => e.stopPropagation()}>
      {button("layer.flip-horizontal", "Flip ↔", "Flip Horizontal")}
      {button("layer.flip-vertical", "Flip ↕", "Flip Vertical")}
      {button("layer.reset-transform", "Reset", "Reset transform: fit the canvas, centred")}
      {icons(ALIGN_ICONS)}
      {icons(DISTRIBUTE_ICONS)}
    </div>
  );
}

/** End a drag: one undo step, and no guides left behind. */
function endDrag() {
  docStore.endGroup();
  snapGuides.set([]);
}

// ── Selection rectangle ─────────────────────────────────────────────────────

/** The selection rectangle being dragged on empty canvas, in view pixels, or null. */
const marqueeRect = new Observable<{ a: Point; b: Point } | null>(null);

/** How far (screen pixels) a press on empty canvas must move to become a rectangle rather than a click. */
const CLICK_SLOP = 3;

/**
 * A press on empty canvas: a click selects the whole image (Shift: keeps the
 * selection); a drag draws a rectangle that selects the layers wholly inside it
 * (⌥: any it touches), added to the selection with Shift.
 */
function startMarquee(e: PointerEvent): DragHandlers {
  const view = (ev: PointerEvent) => editor.canvasToView(canvasPoint(ev));
  const a = view(e);
  const base = e.shiftKey ? selectedIds() : [];
  let dragging = false;
  return {
    move(ev) {
      const b = view(ev);
      if (!dragging && Math.hypot(b.x - a.x, b.y - a.y) < CLICK_SLOP) return;
      dragging = true;
      marqueeRect.set({ a, b });
    },
    up(ev) {
      marqueeRect.set(null);
      if (!dragging) {
        if (!e.shiftKey) editor.select([]);
        return;
      }
      const b = view(ev);
      const rect = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
      const picked = layersInRect(docStore.get().root, rect, (p) => editor.canvasToView(p), ev.altKey ? "intersect" : "contain");
      editor.select([...new Set([...base, ...picked])]);
    },
  };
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
    const again = hit && !e.shiftKey && lastClick && lastClick.id === hit.layer.id && now - lastClick.time < DOUBLE_CLICK_MS;
    lastClick = hit && !e.shiftKey ? { id: hit.layer.id, time: now } : null;
    if (again && hit.layer.kind === "text") {
      lastClick = null;
      editTextAt(hit.layer, start);
      return;
    }
    if (!hit) return startMarquee(e);
    const current = selectedIds();
    // The layer, or a group it's in, may already be selected.
    const selectedAs = [hit.layer, ...hit.ancestors].find((l) => current.includes(l.id));
    if (e.shiftKey) {
      // Shift-click toggles the layer (or the selected group it's in).
      if (selectedAs) {
        editor.select(current.filter((id) => id !== selectedAs.id));
        return;
      }
      editor.select([...current, hit.layer.id]);
    } else if (!selectedAs) editor.select([hit.layer.id]);
    const ids = selectedIds();
    if (!ids.length) return;
    const box = selectionBounds(selectionUnits(docStore.get().root, ids));
    const candidates = box && currentCandidates(ids);
    let applied = { x: 0, y: 0 };
    let moved = false;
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
        moved = true;
        docStore.update((d) => translateLayers(d, ids, dx, dy), { group: "move:drag" });
      },
      up() {
        endDrag();
        // A plain click (no drag) on a layer in a larger selection selects just it.
        if (!moved && !e.shiftKey && selectedAs && current.length > 1) editor.select([selectedAs.id]);
      },
    };
  },
  Overlay: MoveOverlay,
});
