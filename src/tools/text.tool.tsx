import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import {
  beginEditing,
  beginNewText,
  endTextEditing,
  sessionLayer,
  textSession,
  typeText,
} from "../app/textEditing";
import { layerToCanvas, layoutText, type TextLayout } from "../app/textRaster";
import type { Layer, TextLayer } from "../doc/document";
import { apply, compose, cropOutput, type Affine, type Point } from "../doc/geometry";
import { docStore, useDocument } from "../doc/store";
import { canvasToLayer } from "../render/Renderer";
import { invert } from "../doc/transform";
import { defineTool } from "./types";

/**
 * Text: click on the canvas to start a new text there (its first baseline starts
 * at the click) and type. Click a text layer to edit it. Esc, or a click elsewhere,
 * finishes. See src/app/textEditing.ts for the session and its undo step.
 *
 * While typing, the canvas keeps showing the real render (fill, blend, adjustments)
 * and a transparent textarea laid exactly over it supplies the caret, selection and
 * keyboard input.
 */

/** Output (what the canvas shows) → canvas pixels, and back. */
function outputToCanvas(): Affine | null {
  const doc = docStore.get();
  if (!doc.canvas) return null;
  return cropOutput(doc.geometry, doc.canvas.width, doc.canvas.height).toSource;
}

/** Raster coordinates of a canvas point, for a text layer. */
function toRaster(layer: TextLayer, L: TextLayout, p: Point): Point {
  return apply(canvasToLayer(layer.transform, L.width, L.height), p);
}

/** The topmost visible text layer whose text box (with a margin) contains canvas point `p`. */
function textLayerAt(p: Point): TextLayer | null {
  const visit = (layers: readonly Layer[]): TextLayer | null => {
    for (const l of [...layers].reverse()) {
      if (!l.visible) continue;
      if (l.kind === "group") {
        const hit = visit(l.children);
        if (hit) return hit;
      } else if (l.kind === "text") {
        const L = layoutText(l);
        const q = toRaster(l, L, p);
        const m = l.fontSize * 0.15;
        if (q.x >= L.boxX - m && q.x <= L.boxX + L.boxWidth + m && q.y >= L.boxY - m && q.y <= L.boxY + L.boxHeight + m) {
          return l;
        }
      }
    }
    return null;
  };
  return visit(docStore.get().root.children);
}

/** The character index nearest raster point `q`. */
export function caretAt(L: TextLayout, q: Point): number {
  const li = Math.max(0, Math.min(L.lines.length - 1, Math.floor((q.y - L.boxY) / L.lineHeight)));
  const line = L.lines[li];
  const x = q.x - L.boxX - line.x;
  // Boundaries between letters sit halfway into the tracking gap.
  let best = line.start;
  let bestDist = Math.abs(x);
  line.glyphs.forEach((_g, i) => {
    const next = line.glyphs[i + 1];
    const edge = next ? next.x - L.tracking / 2 : line.width;
    const d = Math.abs(x - edge);
    if (d < bestDist) {
      bestDist = d;
      best = next ? next.index : line.end;
    }
  });
  return best;
}

/** Switch to the text tool and edit `layer`, with the caret nearest canvas point `p` (e.g. the move tool's double click). */
export function editTextAt(layer: TextLayer, p: Point) {
  editor.activeTool.set("text");
  const L = layoutText(layer);
  beginEditing(layer.id, caretAt(L, toRaster(layer, L, p)));
}

// ── Overlay: the textarea over the text being edited ───────────────────────

function TextOverlay() {
  const session = useObservable(textSession);
  const view = useObservable(editor.view);
  useDocument(); // follow edits (the layer's layout and placement)
  const rootRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = rootRef.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const layer = sessionLayer(session);
  const toSource = outputToCanvas();
  // The textarea exists once there is a session, its layer, and a measured overlay.
  const ready = !!(session && layer && toSource && size.width);

  // A new session: focus, and put the caret where the click was (or at the end).
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el || !session) return;
    el.focus({ preventScroll: true });
    const caret = session.caret ?? el.value.length;
    el.setSelectionRange(caret, caret);
  }, [session?.n, ready]);

  // The document changed underneath (undo, say): show its text.
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (el && layer && el.value !== layer.text) el.value = layer.text;
  });

  let editorEl = null;
  if (ready && session && layer && toSource) {
    const L = layoutText(layer);
    // Raster px → canvas → output → overlay px.
    const screen: Affine = [
      view.zoom,
      0,
      0,
      view.zoom,
      size.width / 2 - view.cx * view.zoom,
      size.height / 2 - view.cy * view.zoom,
    ];
    const m = compose(compose(layerToCanvas(layer.transform, L.width, L.height), invert(toSource)), screen);
    // Lay the textarea out at screen scale `k` (so the caret is a crisp 1px), and
    // leave only rotation (and any non-uniform scale) to the CSS transform.
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    const pad = Math.max(6, layer.fontSize * 0.3 * k);
    const family = layer.fontFamily.replace(/["\\]/g, "");
    editorEl = (
      <textarea
        key={session.n}
        ref={areaRef}
        className="text-editor"
        defaultValue={layer.text}
        wrap="off"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        rows={1}
        style={{
          transform:
            `matrix(${m[0] / k}, ${m[1] / k}, ${m[2] / k}, ${m[3] / k}, ${m[4]}, ${m[5]}) ` +
            `translate(${L.boxX * k - pad}px, ${L.boxY * k}px)`,
          width: Math.max(0, (L.boxWidth + L.tracking) * k),
          height: L.boxHeight * k,
          padding: `0 ${pad}px`,
          fontFamily: `"${family}"`,
          fontWeight: layer.fontWeight,
          fontStyle: layer.italic ? "italic" : "normal",
          fontSize: layer.fontSize * k,
          lineHeight: `${L.lineHeight * k}px`,
          letterSpacing: `${L.tracking * k}px`,
          textAlign: layer.align,
        }}
        onInput={(e) => typeText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            endTextEditing();
          }
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) =>
          rootRef.current?.closest(".canvas-wrap")?.querySelector("canvas")?.dispatchEvent(
            new WheelEvent("wheel", e.nativeEvent),
          )
        }
      />
    );
  }
  return (
    <div ref={rootRef} className="text-overlay">
      {editorEl}
    </div>
  );
}

// ── Tool ────────────────────────────────────────────────────────────────────

export default defineTool({
  id: "text",
  label: "Text",
  shortcut: "t",
  cursor: "text",
  order: 20,
  onPointerDown(e) {
    const toSource = outputToCanvas();
    if (!toSource) return;
    const p = apply(toSource, editor.clientToImage(e.clientX, e.clientY));
    // A click elsewhere while typing only finishes the text.
    if (textSession.get()) {
      endTextEditing();
      return;
    }
    const hit = textLayerAt(p);
    if (hit) {
      beginEditing(hit.id, caretAt(layoutText(hit), toRaster(hit, layoutText(hit), p)));
    } else {
      // Upright on the output, even if the canvas is turned or straightened.
      const deg = (Math.atan2(toSource[1], toSource[0]) * 180) / Math.PI;
      beginNewText(p, Math.abs(deg) < 1e-9 ? 0 : deg);
    }
    // Keep focus on the textarea the click is about to create.
    e.preventDefault();
  },
  Overlay: TextOverlay,
});
