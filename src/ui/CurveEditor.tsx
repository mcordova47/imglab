import { useRef, useState, type PointerEvent } from "react";
import {
  CHANNELS,
  IDENTITY_CURVE,
  MIN_GAP,
  monotoneSpline,
  type Channel,
  type Curve,
  type CurvePoint,
  type CurvesValue,
} from "../ops/spline";

const CHANNEL_LABEL: Record<Channel, string> = { master: "Master", r: "R", g: "G", b: "B" };
const CHANNEL_COLOR: Record<Channel, string> = {
  master: "#e6e6e9",
  r: "#ff6b6b",
  g: "#5fd35f",
  b: "#6aa8ff",
};
/** CSS pixels: how close a press must be to grab a point. */
const HIT_RADIUS = 9;
/** CSS pixels: drag a point this far outside the graph to remove it. */
const REMOVE_MARGIN = 24;
/** A second press within this time and distance is a double-click. */
const DOUBLE_MS = 400;
const DOUBLE_PX = 6;
/** The graph is drawn in a 0..100 viewBox, y up. */
const S = 100;

interface Gesture {
  pointerId: number;
  /** The whole value when the press began; every move is computed from it. */
  start: CurvesValue;
  index: number;
}

interface LastPress {
  time: number;
  clientX: number;
  clientY: number;
  /** The existing point the press grabbed, or null if it added one. */
  grabbed: number | null;
}

/**
 * A tone-curve editor: a square graph with a Master/R/G/B switch. Click to add a
 * point, drag to move it, drag it off the graph or double-click it to remove it,
 * double-click empty space to reset the channel.
 *
 * Every edit is exactly one `onChange` call with the complete new value: one per
 * press that adds a point, one per pointermove while dragging.
 */
export function CurveEditor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: CurvesValue;
  onChange: (value: CurvesValue) => void;
}) {
  const [channel, setChannel] = useState<Channel>("master");
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastPress = useRef<LastPress | null>(null);
  const points = value[channel];

  /** Pointer position in graph units (0..1, y up), unclamped. Uses CSS pixels throughout, so it's independent of devicePixelRatio. */
  const toGraph = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width,
      y: 1 - (e.clientY - r.top) / r.height,
      size: r.width,
    };
  };

  const setChannelCurve = (base: CurvesValue, curve: Curve) => onChange({ ...base, [channel]: curve });

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const p = toGraph(e);

    // Our own double-click detection: the first press of a double-click on empty
    // space adds a point, so the native dblclick target would be that new point.
    const last = lastPress.current;
    if (
      last &&
      e.timeStamp - last.time < DOUBLE_MS &&
      Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) < DOUBLE_PX
    ) {
      lastPress.current = null;
      gesture.current = null;
      if (last.grabbed === null) {
        setChannelCurve(value, IDENTITY_CURVE);
      } else if (last.grabbed > 0 && last.grabbed < points.length - 1) {
        setChannelCurve(value, points.filter((_, i) => i !== last.grabbed));
      }
      return;
    }

    // Grab the nearest point within reach, or add one where the press is.
    let index = nearest(points, p.x, p.y, HIT_RADIUS / p.size);
    let grabbed: number | null = index;
    let start = value;
    if (index < 0) {
      const x = clamp01(p.x);
      const at = points.findIndex((q) => q.x > x);
      const i = at < 0 ? points.length : at;
      if (i > 0 && x - points[i - 1].x < MIN_GAP) {
        index = grabbed = i - 1; // too close to a neighbour to add one: grab it instead
      } else if (i < points.length && points[i].x - x < MIN_GAP) {
        index = grabbed = i;
      } else {
        const curve = [...points.slice(0, i), { x, y: clamp01(p.y) }, ...points.slice(i)];
        start = { ...value, [channel]: curve };
        index = i;
        onChange(start);
      }
    }
    lastPress.current = { time: e.timeStamp, clientX: e.clientX, clientY: e.clientY, grabbed };
    gesture.current = { pointerId: e.pointerId, start, index };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    const p = toGraph(e);
    const curve = g.start[channel];
    const i = g.index;
    const endpoint = i === 0 || i === curve.length - 1;
    const m = REMOVE_MARGIN / p.size;
    const outside = p.x < -m || p.x > 1 + m || p.y < -m || p.y > 1 + m;
    if (outside && !endpoint) {
      setChannelCurve(g.start, curve.filter((_, k) => k !== i));
      return;
    }
    const lo = i > 0 ? curve[i - 1].x + MIN_GAP : 0;
    const hi = i < curve.length - 1 ? curve[i + 1].x - MIN_GAP : 1;
    const moved = { x: Math.min(hi, Math.max(lo, p.x)), y: clamp01(p.y) };
    setChannelCurve(g.start, curve.map((q, k) => (k === i ? moved : q)));
  };

  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (gesture.current?.pointerId !== e.pointerId) return;
    gesture.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const color = CHANNEL_COLOR[channel];
  return (
    <div className="curve-editor">
      <div className="curve-header">
        <span className="param-label">{label}</span>
        <div className="segmented" role="radiogroup">
          {CHANNELS.map((c) => (
            <button
              key={c}
              role="radio"
              aria-checked={c === channel}
              className={c === channel ? "on" : ""}
              onClick={() => setChannel(c)}
            >
              {CHANNEL_LABEL[c]}
            </button>
          ))}
        </div>
      </div>
      <svg
        ref={svg}
        className="curve-graph"
        viewBox={`0 0 ${S} ${S}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <rect x={0} y={0} width={S} height={S} className="curve-bg" />
        {[0.25, 0.5, 0.75].map((t) => (
          <g key={t} className="curve-grid">
            <line x1={t * S} y1={0} x2={t * S} y2={S} />
            <line x1={0} y1={t * S} x2={S} y2={t * S} />
          </g>
        ))}
        <line x1={0} y1={S} x2={S} y2={0} className="curve-grid" />
        {CHANNELS.filter((c) => c !== channel && !isIdentity(value[c])).map((c) => (
          <path key={c} d={pathFor(value[c])} className="curve-line other" stroke={CHANNEL_COLOR[c]} />
        ))}
        <path d={pathFor(points)} className="curve-line" stroke={color} />
        {points.map((q, i) => (
          <circle key={i} cx={q.x * S} cy={(1 - q.y) * S} r={2.6} className="curve-point" stroke={color} />
        ))}
      </svg>
    </div>
  );
}

function pathFor(curve: Curve): string {
  const f = monotoneSpline(curve);
  const steps = 128;
  let d = "";
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    d += `${i ? "L" : "M"}${(x * S).toFixed(2)} ${((1 - f(x)) * S).toFixed(2)}`;
  }
  return d;
}

/** Index of the point nearest (x, y) within `radius` (graph units), or -1. */
function nearest(points: readonly CurvePoint[], x: number, y: number, radius: number): number {
  let best = -1;
  let bestDist = radius;
  points.forEach((q, i) => {
    const d = Math.hypot(q.x - x, q.y - y);
    if (d <= bestDist) {
      best = i;
      bestDist = d;
    }
  });
  return best;
}

function isIdentity(c: Curve): boolean {
  return c.length === 2 && c[0].x === 0 && c[0].y === 0 && c[1].x === 1 && c[1].y === 1;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
