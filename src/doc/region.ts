import type { FillRegion, ShapeRegion } from "./paint";

/**
 * Fill regions (src/doc/paint.ts) as maths: the box a region can touch, and the
 * coverage of a pixel, matching the renderer's region shader (src/render/paint.ts)
 * so tests and hit checks agree with what's drawn.
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The canvas-pixel box a region can cover (unclipped; "all" and anything after an
 * invert is the whole canvas), or null if it covers nothing.
 */
export function regionBounds(region: FillRegion, canvas: { width: number; height: number }): Box | null {
  const whole: Box = { x0: 0, y0: 0, x1: canvas.width, y1: canvas.height };
  if (region.kind !== "combined") return shapeBounds(region, whole);
  let box: Box | null = null;
  for (const step of region.steps) {
    if (step.op === "invert") box = whole;
    else if (step.op === "add") {
      const b = shapeBounds(step.shape, whole);
      if (b) box = box ? union(box, b) : b;
    }
    // Subtracting only takes away, so the box stays a safe bound.
  }
  return box;
}

function union(a: Box, b: Box): Box {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

function shapeBounds(r: ShapeRegion, whole: Box): Box | null {
  switch (r.kind) {
    case "all":
      return whole;
    case "rect":
    case "ellipse":
      return r.width > 0 && r.height > 0 ? { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height } : null;
    case "polygon": {
      if (r.points.length < 6) return null;
      const b: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (let i = 0; i < r.points.length; i += 2) {
        b.x0 = Math.min(b.x0, r.points[i]);
        b.x1 = Math.max(b.x1, r.points[i]);
        b.y0 = Math.min(b.y0, r.points[i + 1]);
        b.y1 = Math.max(b.y1, r.points[i + 1]);
      }
      return b.x1 > b.x0 && b.y1 > b.y0 ? b : null;
    }
  }
}

/** How much of the canvas point (px, py) (a pixel centre is x + 0.5) a region covers, 0..1. */
export function regionCoverage(region: FillRegion, px: number, py: number): number {
  if (region.kind !== "combined") return shapeCoverage(region, px, py);
  let c = 0;
  for (const step of region.steps) {
    if (step.op === "invert") c = 1 - c;
    else {
      const s = shapeCoverage(step.shape, px, py);
      c = step.op === "add" ? c + s - c * s : c * (1 - s);
    }
  }
  return c;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function shapeCoverage(r: ShapeRegion, px: number, py: number): number {
  switch (r.kind) {
    case "all":
      return 1;
    case "rect": {
      const ax = clamp01(Math.min(px - r.x, r.x + r.width - px) + 0.5);
      const ay = clamp01(Math.min(py - r.y, r.y + r.height - py) + 0.5);
      return ax * ay;
    }
    case "ellipse": {
      const hx = Math.max(r.width / 2, 1e-3);
      const hy = Math.max(r.height / 2, 1e-3);
      const q = Math.hypot((px - r.x - hx) / hx, (py - r.y - hy) / hy);
      return clamp01(0.5 - (q - 1) * Math.min(hx, hy));
    }
    case "polygon": {
      const p = r.points;
      const n = p.length >> 1;
      if (n < 3) return 0;
      let d2 = Infinity;
      let nearLeft = false; // the point is left of the nearest edge
      let winding = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = p[2 * i];
        const ay = p[2 * i + 1];
        const ex = p[2 * j] - ax;
        const ey = p[2 * j + 1] - ay;
        const wx = px - ax;
        const wy = py - ay;
        const t = clamp01((wx * ex + wy * ey) / Math.max(ex * ex + ey * ey, 1e-12));
        const e2 = (wx - ex * t) ** 2 + (wy - ey * t) ** 2;
        const cross = ex * wy - ey * wx;
        if (e2 < d2) {
          d2 = e2;
          nearLeft = cross > 0;
        }
        if (ay <= py) {
          if (ay + ey > py && cross > 0) winding++;
        } else if (ay + ey <= py && cross < 0) winding--;
      }
      // Across the nearest edge the winding number is one less (from its left) or
      // one more: if that's also inside, the edge is inside the shape (a lasso
      // crossing itself) and makes no antialiased seam.
      const across = winding + (nearLeft ? -1 : 1);
      if (winding !== 0 && across !== 0) return 1;
      const d = Math.sqrt(d2);
      return clamp01(0.5 + (winding !== 0 ? d : -d));
    }
  }
}

/**
 * The region as a flat list for the region shader: a header [step count], then 8
 * floats per step (op: 0 add, 1 subtract, 2 invert; kind: 0 all, 1 rect, 2 ellipse,
 * 3 polygon; x, y, w, h; first point's index; point count), then the polygons'
 * points.
 */
export function encodeRegion(region: FillRegion): Float32Array<ArrayBuffer> {
  const steps = region.kind === "combined" ? region.steps : [{ op: "add" as const, shape: region }];
  const header = 4 + steps.length * 8;
  const points = steps.reduce((n, s) => n + (s.op !== "invert" && s.shape.kind === "polygon" ? s.shape.points.length : 0), 0);
  const out = new Float32Array(header + points);
  out[0] = steps.length;
  let at = header;
  steps.forEach((s, i) => {
    const o = 4 + i * 8;
    if (s.op === "invert") {
      out[o] = 2;
      return;
    }
    out[o] = s.op === "add" ? 0 : 1;
    const r = s.shape;
    if (r.kind === "rect" || r.kind === "ellipse") {
      out.set([r.kind === "rect" ? 1 : 2, r.x, r.y, r.width, r.height], o + 1);
    } else if (r.kind === "polygon") {
      out.set([3, 0, 0, 0, 0, at, r.points.length >> 1], o + 1);
      out.set(r.points, at);
      at += r.points.length;
    }
  });
  return out;
}
