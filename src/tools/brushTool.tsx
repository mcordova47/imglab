import { useEffect, useRef } from "react";
import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { Observable, useObservable } from "../app/observable";
import { paintTarget } from "../app/paintTarget";
import { addLayerAbove, findLayer, paintLayer, type Document } from "../doc/document";
import type { Point } from "../doc/geometry";
import {
  addMask,
  appendPaintOp,
  extendStroke,
  replacePaintOp,
  strokeOp,
  type PaintMode,
  type PaintTarget,
  type StrokeOp,
  type StrokeStyle,
} from "../doc/paint";
import { docStore, useDocument } from "../doc/store";
import {
  cleanSettings,
  greyOf,
  loadSettings,
  planPaint,
  sizeToSlider,
  sliderToSize,
  stepHardness,
  stepSize,
  StrokeSmoother,
  swapBlackWhite,
  type BrushSettings,
  type PaintPlan,
} from "./brushCore";
import { chain, cleanStabilizer, loadStabilizer, makeStabilizer, MAX_STRENGTH, MIN_STRENGTH, type StabilizerSettings } from "./stabilizer";
import { defineTool, type Tool } from "./types";

/**
 * The brush (B) and eraser (E). Both paint round strokes (src/doc/paint.ts) into a
 * paint layer or a layer mask, chosen by `planPaint` (src/tools/brushCore.ts):
 * the mask or layer in `paintTarget`, else the focused paint layer, else a new
 * paint layer above the focused layer (the brush) or the focused layer's mask
 * (the eraser hides through it). One stroke is one undo step, including a layer
 * or mask it had to add.
 *
 * Shift+click draws a straight line from the end of the previous stroke. `[` / `]`
 * change the size, Shift+`[` / Shift+`]` the hardness, and X swaps black and white
 * while painting a mask. Each tool remembers its own settings.
 *
 * Pointer positions go through `editor.clientToCanvas`, so strokes land in canvas
 * pixels whatever the document's crop and turns; the cursor is a circle of the
 * brush's size at the current zoom.
 *
 * With the stabilizer on (src/tools/stabilizer.ts), pointer samples become brush
 * tip positions first (Rope or Window), and those go through the usual smoothing.
 * While drawing, the cursor sits at the tip; in Rope mode a faint line shows the
 * string to the pointer.
 */

type Kind = "brush" | "eraser";

const DEFAULTS: Record<Kind, BrushSettings> = {
  brush: { size: 20, hardness: 0.8, opacity: 1 },
  eraser: { size: 60, hardness: 0.8, opacity: 1 },
};

const storageKey = (kind: Kind) => `imglab.${kind}`;
const storage = () => (typeof localStorage === "undefined" ? undefined : localStorage);

/** Each tool's settings, remembered between runs. */
export const brushSettings: Record<Kind, Observable<BrushSettings>> = {
  brush: new Observable(loadSettings(storage(), storageKey("brush"), DEFAULTS.brush)),
  eraser: new Observable(loadSettings(storage(), storageKey("eraser"), DEFAULTS.eraser)),
};

export function setBrushSettings(kind: Kind, change: Partial<BrushSettings>) {
  const next = cleanSettings({ ...brushSettings[kind].get(), ...change }, DEFAULTS[kind]);
  brushSettings[kind].set(next);
  try {
    storage()?.setItem(storageKey(kind), JSON.stringify(next));
  } catch {
    // Storage full or unavailable: the setting still applies for this run.
  }
}

const stabilizerKey = (kind: Kind) => `imglab.${kind}.stabilizer`;

/** Each tool's stabilizer, remembered between runs (off by default). */
export const stabilizerSettings: Record<Kind, Observable<StabilizerSettings>> = {
  brush: new Observable(loadStabilizer(storage(), stabilizerKey("brush"))),
  eraser: new Observable(loadStabilizer(storage(), stabilizerKey("eraser"))),
};

export function setStabilizerSettings(kind: Kind, change: Partial<StabilizerSettings>) {
  const next = cleanStabilizer({ ...stabilizerSettings[kind].get(), ...change });
  stabilizerSettings[kind].set(next);
  try {
    storage()?.setItem(stabilizerKey(kind), JSON.stringify(next));
  } catch {
    // As for the brush settings.
  }
}

/** During a stabilized stroke: the brush tip and the pointer (canvas px), for the cursor. */
const stabilized = new Observable<{ tip: Point; pointer: Point; rope: boolean } | null>(null);

/** The pointer over the canvas (client coordinates), for the cursor; null when it's elsewhere. */
const hover = new Observable<{ clientX: number; clientY: number } | null>(null);

/** Where the previous stroke ended (canvas px), for Shift+click lines. */
let lastEnd: { point: Point; canvas: Document["canvas"] } | null = null;

const plan = (mode: PaintMode): PaintPlan => planPaint(docStore.get(), paintTarget.get(), editor.focusedLayer(), mode);

/** True when strokes go into a mask chosen as the target (X then swaps black and white). */
const paintingMask = (mode: PaintMode) => {
  const p = plan(mode);
  return p.kind === "target" && p.target.mask;
};

let hintTimer: ReturnType<typeof setTimeout> | undefined;
function hint(message: string) {
  editor.status.set(message);
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    if (editor.status.get() === message) editor.status.set("");
  }, 3000);
}

const layerName = (doc: Document, id: string) => {
  const l = findLayer(doc.root, id);
  return l?.name || "the layer";
};

/** Start a stroke at a pointer press: returns the drag's handlers, or nothing if there's nowhere to paint. */
function startStroke(kind: Kind, e: PointerEvent) {
  const mode: PaintMode = kind === "eraser" ? "erase" : "paint";
  const doc = docStore.get();
  if (!doc.canvas) return;
  const p = plan(mode);
  if (p.kind === "none") {
    hint(p.reason);
    return;
  }
  const settings = brushSettings[kind].get();
  const fg = foregroundColor.get();
  const style: Partial<StrokeStyle> = { ...settings, mode, color: fg };
  let target: PaintTarget;
  let prepare = (d: Document) => d;
  let message = "";
  if (p.kind === "target") {
    target = p.target;
    if (target.mask) style.color = greyOf(fg);
  } else if (p.kind === "new-layer") {
    const layer = paintLayer();
    target = { layerId: layer.id, mask: false };
    prepare = (d) => addLayerAbove(d, layer, p.anchorId);
    message = `Painting on a new paint layer above ${layerName(doc, p.anchorId)}`;
  } else {
    // The eraser on a photo, text or group: hide through its mask, black (white if inverted).
    const layer = findLayer(doc.root, p.layerId)!;
    target = { layerId: p.layerId, mask: true };
    style.mode = "paint";
    style.color = layer.mask?.inverted ? "#ffffff" : "#000000";
    if (!layer.mask) {
      prepare = (d) => addMask(d, p.layerId);
      message = `Erasing through a new mask on ${layerName(doc, p.layerId)}`;
    }
  }

  const at = editor.clientToCanvas(e.clientX, e.clientY);
  const prev = e.shiftKey && lastEnd?.canvas === doc.canvas ? lastEnd.point : null;
  let op: StrokeOp = prev ? extendStroke(strokeOp(style, prev.x, prev.y), at.x, at.y) : strokeOp(style, at.x, at.y);
  const group = `brush:${op.id}`;
  docStore.update((d) => appendPaintOp(prepare(d), target, op), { group });
  if (p.kind === "new-layer") editor.select([target.layerId]);
  if (message) hint(message);

  const zoom = editor.view.get().zoom;
  const stab = stabilizerSettings[kind].get();
  // Canvas px per screen px here (the crop doesn't scale, but measure rather than assume).
  const b = editor.clientToCanvas(e.clientX + 1, e.clientY);
  const canvasPerScreen = Math.hypot(b.x - at.x, b.y - at.y) || 1 / zoom;
  const stabilizer = makeStabilizer(stab, at, canvasPerScreen);
  const smoother = chain(stabilizer, new StrokeSmoother(at, 0.5 / zoom));
  const show = (pointer: Point) => {
    if (stab.on) stabilized.set({ tip: stabilizer.tip, pointer, rope: stab.mode === "rope" });
  };
  show(at);
  const extend = (points: Point[]) => {
    if (!points.length) return;
    for (const q of points) op = extendStroke(op, q.x, q.y);
    docStore.update((d) => replacePaintOp(d, target, op), { group });
  };
  const track = (ev: PointerEvent) => hover.set({ clientX: ev.clientX, clientY: ev.clientY });
  return {
    move(ev: PointerEvent) {
      track(ev);
      // Every sample since the last event (trackpads report faster than frames).
      const samples = ev.getCoalescedEvents?.() ?? [];
      const points: Point[] = [];
      let pointer = at;
      for (const s of samples.length ? samples : [ev]) {
        pointer = editor.clientToCanvas(s.clientX, s.clientY);
        points.push(...smoother.add(pointer));
      }
      show(pointer);
      extend(points);
    },
    up(ev: PointerEvent) {
      extend(smoother.finish(editor.clientToCanvas(ev.clientX, ev.clientY)));
      stabilized.set(null);
      docStore.endGroup();
      const n = op.points.length;
      lastEnd = { point: { x: op.points[n - 2], y: op.points[n - 1] }, canvas: docStore.get().canvas };
      // Released outside the canvas: no hover follows, so hide the cursor now.
      const r = (ev.currentTarget as HTMLElement | null)?.getBoundingClientRect?.();
      if (r && (ev.clientX < r.left || ev.clientX >= r.right || ev.clientY < r.top || ev.clientY >= r.bottom)) hover.set(null);
    },
  };
}

// ── Keys ────────────────────────────────────────────────────────────────────

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLInputElement && !["range", "checkbox", "button", "color"].includes(t.type)));

/** `[` / `]` size, with Shift hardness; X swaps black and white on a mask. While the tool is active. */
function useBrushKeys(kind: Kind) {
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const dir = e.code === "BracketRight" ? 1 : e.code === "BracketLeft" ? -1 : 0;
      if (dir) {
        e.preventDefault();
        const s = brushSettings[kind].get();
        if (e.shiftKey) setBrushSettings(kind, { hardness: stepHardness(s.hardness, dir) });
        else setBrushSettings(kind, { size: stepSize(s.size, dir) });
      } else if (e.key.toLowerCase() === "x" && !e.shiftKey && !e.repeat && paintingMask(kind === "eraser" ? "erase" : "paint")) {
        e.preventDefault();
        foregroundColor.set(swapBlackWhite(foregroundColor.get()));
      }
    };
    window.addEventListener("keydown", onDown);
    return () => window.removeEventListener("keydown", onDown);
  }, [kind]);
}

// ── Overlay: cursor and settings strip ──────────────────────────────────────

/** Below this radius (CSS px) the circle is joined by a crosshair, so the hot spot stays findable. */
const CROSSHAIR_BELOW = 4;

function BrushCursor({ kind }: { kind: Kind }) {
  const pointerAt = useObservable(hover);
  const stab = useObservable(stabilized);
  const { size } = useObservable(brushSettings[kind]);
  const { zoom } = useObservable(editor.view);
  const ref = useRef<SVGSVGElement>(null);
  const rect = ref.current?.getBoundingClientRect();
  // During a stabilized stroke the circle is at the brush tip, not the pointer.
  const tip = stab && editor.canvasToView(stab.tip);
  const at = tip ?? (pointerAt && rect && { x: pointerAt.clientX - rect.left, y: pointerAt.clientY - rect.top });
  let rope = null;
  if (stab && tip) {
    const p = editor.canvasToView(stab.pointer);
    rope = (
      <g className="brush-rope">
        {stab.rope && <line x1={tip.x} y1={tip.y} x2={p.x} y2={p.y} />}
        <circle className="brush-rope-tip" cx={tip.x} cy={tip.y} r={2} />
        <circle className="brush-rope-pointer" cx={p.x} cy={p.y} r={2.5} />
      </g>
    );
  }
  let content = null;
  if (at) {
    const { x, y } = at;
    const r = (size / 2) * zoom;
    const tiny = r < CROSSHAIR_BELOW;
    const cross = `M${x - 7},${y}h4M${x + 3},${y}h4M${x},${y - 7}v4M${x},${y + 3}v4`;
    content = (
      <g className="brush-cursor">
        <circle className="brush-cursor-dark" cx={x} cy={y} r={Math.max(r, 0.5)} />
        <circle className="brush-cursor-light" cx={x} cy={y} r={Math.max(r, 0.5)} />
        {tiny && <path className="brush-cursor-dark" d={cross} />}
        {tiny && <path className="brush-cursor-light" d={cross} />}
      </g>
    );
  }
  return (
    <svg ref={ref} className="brush-cursor-svg">
      {rope}
      {content}
    </svg>
  );
}

function BrushStrip({ kind }: { kind: Kind }) {
  const s = useObservable(brushSettings[kind]);
  const stab = useObservable(stabilizerSettings[kind]);
  const setStab = (change: Partial<StabilizerSettings>) => setStabilizerSettings(kind, change);
  useDocument();
  useObservable(editor.selection);
  useObservable(paintTarget);
  const onMask = paintingMask(kind === "eraser" ? "erase" : "paint");
  const set = (change: Partial<BrushSettings>) => setBrushSettings(kind, change);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div
      className="crop-strip brush-strip"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={() => hover.set(null)}
      onPointerMove={(e) => e.stopPropagation()}
    >
      <label title="Size ( [ and ] )">
        Size
        <input
          type="range"
          min={0}
          max={1}
          step={0.001}
          value={sizeToSlider(s.size)}
          onChange={(e) => set({ size: sliderToSize(Number(e.target.value)) })}
        />
        <input
          type="number"
          className="brush-size"
          min={1}
          max={2000}
          value={s.size}
          onChange={(e) => e.target.value && set({ size: Number(e.target.value) })}
        />
        px
      </label>
      <label title="Hardness ( Shift+[ and Shift+] )">
        Hardness
        <input type="range" min={0} max={100} value={Math.round(s.hardness * 100)} onChange={(e) => set({ hardness: Number(e.target.value) / 100 })} />
        <span className="brush-value">{pct(s.hardness)}</span>
      </label>
      <label title="Opacity">
        Opacity
        <input type="range" min={1} max={100} value={Math.round(s.opacity * 100)} onChange={(e) => set({ opacity: Number(e.target.value) / 100 })} />
        <span className="brush-value">{pct(s.opacity)}</span>
      </label>
      <label title="Stabilizer: the brush trails the pointer, for steady lines">
        <input type="checkbox" checked={stab.on} onChange={(e) => setStab({ on: e.target.checked })} />
        Stabilizer
      </label>
      {stab.on && (
        <div className="segmented brush-stabilizer-mode">
          <button
            className={stab.mode === "rope" ? "on" : ""}
            title="Rope: the brush only moves when the pointer pulls its string tight"
            onClick={() => setStab({ mode: "rope" })}
          >
            Rope
          </button>
          <button
            className={stab.mode === "window" ? "on" : ""}
            title="Window: the brush follows the average of the pointer's recent path"
            onClick={() => setStab({ mode: "window" })}
          >
            Window
          </button>
        </div>
      )}
      {stab.on && (
        <label title={stab.mode === "rope" ? "The string's length" : "How much of the path is averaged"}>
          <input
            type="range"
            className="brush-stabilizer-strength"
            min={MIN_STRENGTH}
            max={MAX_STRENGTH}
            value={stab.strength}
            onChange={(e) => setStab({ strength: Number(e.target.value) })}
          />
          <span className="brush-value">{stab.strength}</span>
        </label>
      )}
      {onMask && (
        <span className="brush-mask" title="Painting a mask: white shows, black hides. X swaps them.">
          Mask
        </span>
      )}
    </div>
  );
}

function overlayFor(kind: Kind) {
  return function BrushOverlay() {
    useBrushKeys(kind);
    return (
      <div className="brush-overlay">
        <BrushCursor kind={kind} />
        <BrushStrip kind={kind} />
      </div>
    );
  };
}

// Hide the cursor when switching tools.
editor.activeTool.subscribe(() => {
  hover.set(null);
  stabilized.set(null);
});

/** The brush or the eraser, as a tool. */
export function brushTool(kind: Kind, t: Pick<Tool, "id" | "label" | "shortcut" | "order">): Tool {
  return defineTool({
    ...t,
    cursor: "none",
    onPointerMove: (e) => hover.set({ clientX: e.clientX, clientY: e.clientY }),
    onPointerLeave: () => hover.set(null),
    onPointerDown: (e) => startStroke(kind, e),
    Overlay: overlayFor(kind),
  });
}
