import { useEffect, useRef, useState } from "react";
import { editor } from "../app/editor";
import { useObservable } from "../app/observable";
import type { Layer, OpInstance } from "../doc/document";

/** Ops that show a histogram of their input above their sliders, and where its markers go (0–255). */
const MARKERS: Record<string, (p: OpInstance["params"]) => { black?: number; mid?: number; white?: number }> = {
  levels: (p) => {
    const b = p.in_black as number;
    const w = p.in_white as number;
    // Where the output is mid-grey: (t)^(1/gamma) = 0.5.
    return { black: b, mid: b + (w - b) * 0.5 ** (p.gamma as number), white: w };
  },
  threshold: (p) => ((p.level as number) > 0 ? { mid: p.level as number } : {}),
};

export const hasHistogram = (opId: string) => opId in MARKERS;

/** Wait this long after the last change before counting again, so drags never wait for it. */
const SETTLE_MS = 200;
const H = 48;

/**
 * A small luminance histogram of what the op receives (the layer with its earlier
 * adjustments, see `Renderer.histogram`), with the op's points marked on it.
 *
 * It's counted on demand, once changes settle, and only when the op's input can
 * have changed: dragging this op's own sliders (or any later op's) never recounts.
 */
export function OpHistogram({ layer, op }: { layer: Layer; op: OpInstance }) {
  const renderer = useObservable(editor.renderer);
  const token = useInputToken(layer, op);
  const [bins, setBins] = useState<Uint32Array | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    if (!renderer) return;
    let cancelled = false;
    let tries = 0;
    const run = () => {
      renderer.histogram(layer.id, op.uid).then((b) => {
        if (cancelled) return;
        if (b) {
          shown.current = true;
          setBins(b);
        } else if (tries++ < 5) {
          timer = setTimeout(run, 400); // the image may still be loading
        }
      }, () => {});
    };
    let timer = setTimeout(run, shown.current ? SETTLE_MS : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `token` stands for everything the histogram depends on.
  }, [renderer, token]);

  const markers = MARKERS[op.opId]?.(op.params) ?? {};
  return (
    <svg className="op-histogram" viewBox={`0 0 256 ${H}`} preserveAspectRatio="none" aria-label="Histogram">
      {bins && <path d={barsPath(bins)} className="op-histogram-bars" />}
      {markers.black !== undefined && <rect x={0} y={0} width={markers.black} height={H} className="op-histogram-clip" />}
      {markers.white !== undefined && (
        <rect x={markers.white} y={0} width={256 - markers.white} height={H} className="op-histogram-clip" />
      )}
      {markers.black !== undefined && <Marker x={markers.black} kind="black" />}
      {markers.mid !== undefined && <Marker x={markers.mid} kind="mid" />}
      {markers.white !== undefined && <Marker x={markers.white} kind="white" />}
    </svg>
  );
}

function Marker({ x, kind }: { x: number; kind: string }) {
  const at = Math.min(255.5, Math.max(0.5, x));
  return <line x1={at} x2={at} y1={0} y2={H} className={`op-histogram-marker ${kind}`} vectorEffect="non-scaling-stroke" />;
}

/** One column per level, square-root scaled so the paper's (or sky's) spike doesn't flatten the rest. */
function barsPath(bins: Uint32Array): string {
  const max = Math.sqrt(Math.max(1, ...bins));
  let d = `M0 ${H}`;
  bins.forEach((n, i) => {
    const y = H - (Math.sqrt(n) / max) * H;
    d += `L${i} ${y.toFixed(2)}L${i + 1} ${y.toFixed(2)}`;
  });
  return `${d}L256 ${H}Z`;
}

/**
 * A number that changes only when the op's input can have: the layer's own
 * content (source, text, paint, children) or an op before this one. Ops keep their
 * identity when another op is edited, so comparing by identity is enough.
 */
function useInputToken(layer: Layer, op: OpInstance): number {
  const index = layer.ops.findIndex((o) => o.uid === op.uid);
  const parts: unknown[] = [layer.id, op.uid, ...layer.ops.slice(0, Math.max(0, index))];
  for (const [key, value] of Object.entries(layer)) {
    if (!OUTSIDE.has(key)) parts.push(value);
  }
  const last = useRef<{ parts: unknown[]; token: number }>({ parts: [], token: 0 });
  const same = last.current.parts.length === parts.length && parts.every((p, i) => p === last.current.parts[i]);
  if (!same) last.current = { parts, token: last.current.token + 1 };
  return last.current.token;
}

/** Layer properties that don't change its pixels before its ops. */
const OUTSIDE = new Set(["ops", "name", "visible", "opacity", "blend", "effects", "mask"]);
