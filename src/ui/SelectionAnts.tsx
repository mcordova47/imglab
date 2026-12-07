import { useEffect, useRef } from "react";
import { editor } from "../app/editor";
import { pixelSelection } from "../app/selection";
import type { ShapeRegion } from "../doc/paint";
import { docStore } from "../doc/store";

/** Stripe length of the ants, and how often they march, in CSS px and ms. */
const STRIPE = 4;
const TICK_MS = 90;

/**
 * The pixel selection's outline as marching ants, over the canvas whatever tool
 * is active. The selection's steps are drawn as a mask at screen resolution (so
 * adds, subtracts and inverts combine exactly as the fill will), clipped to the
 * image shown, and the ants run along the mask's edge pixels. The edge is found
 * again only when the selection, the view or the document's crop changes; each
 * tick just recolours the edge pixels. Not interactive (pointer-events: none).
 */
export function SelectionAnts() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    let edges = new Int32Array(0); // pixel indices
    let diag = new Int32Array(0); // x + y of each, for the stripes
    let dirty = { x: 0, y: 0, w: 0, h: 0 };
    let image: ImageData | null = null;
    let phase = 0;
    let frame = 0;

    const draw = () => {
      if (!image || !edges.length) return;
      const data = image.data;
      const period = STRIPE * window.devicePixelRatio;
      for (let i = 0; i < edges.length; i++) {
        const v = Math.floor((diag[i] + phase) / period) & 1 ? 0 : 255;
        const o = edges[i] * 4;
        data[o] = data[o + 1] = data[o + 2] = v;
      }
      ctx.putImageData(image, 0, 0, dirty.x, dirty.y, dirty.w, dirty.h);
    };

    const rebuild = () => {
      const started = performance.now();
      frame = 0;
      const dpr = window.devicePixelRatio;
      const W = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const H = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      } else ctx.clearRect(0, 0, W, H);
      const steps = pixelSelection.get();
      const doc = docStore.get();
      const output = editor.currentOutput();
      edges = new Int32Array(0);
      image = null;
      canvas.dataset.edges = "0";
      if (!steps.length || !doc.canvas || !output) return;

      // The selection as a mask, in device pixels.
      const mask = new OffscreenCanvas(W, H);
      const m = mask.getContext("2d", { willReadFrequently: true })!;
      const o = editor.canvasToView({ x: 0, y: 0 });
      const ex = editor.canvasToView({ x: 1, y: 0 });
      const ey = editor.canvasToView({ x: 0, y: 1 });
      m.setTransform((ex.x - o.x) * dpr, (ex.y - o.y) * dpr, (ey.x - o.x) * dpr, (ey.y - o.y) * dpr, o.x * dpr, o.y * dpr);
      m.fillStyle = "#fff";
      const whole = { kind: "rect", x: 0, y: 0, width: doc.canvas.width, height: doc.canvas.height } as const;
      for (const step of steps) {
        if (step.op === "invert") {
          m.globalCompositeOperation = "xor";
          m.fill(path(whole));
        } else {
          m.globalCompositeOperation = step.op === "add" ? "source-over" : "destination-out";
          m.fill(path(step.shape.kind === "all" ? whole : step.shape));
        }
      }
      // Only what's shown: the document's crop.
      const view = editor.view.get();
      const left = (canvas.clientWidth / 2 - view.cx * view.zoom) * dpr;
      const top = (canvas.clientHeight / 2 - view.cy * view.zoom) * dpr;
      m.setTransform(1, 0, 0, 1, 0, 0);
      m.globalCompositeOperation = "destination-in";
      m.fillRect(left, top, output.width * view.zoom * dpr, output.height * view.zoom * dpr);

      // Edge pixels: inside, with a 4-neighbour outside (or off screen).
      const a = m.getImageData(0, 0, W, H).data;
      const ins = new Uint8Array(W * H);
      for (let i = 0; i < ins.length; i++) ins[i] = a[i * 4 + 3] >= 128 ? 1 : 0;
      const found: number[] = [];
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (!ins[i]) continue;
          const border = x === 0 || y === 0 || x === W - 1 || y === H - 1;
          if (!border && ins[i - 1] && ins[i + 1] && ins[i - W] && ins[i + W]) continue;
          found.push(i);
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
      edges = Int32Array.from(found);
      diag = edges.map((i) => (i % W) + Math.floor(i / W));
      canvas.dataset.edges = String(edges.length);
      canvas.dataset.ms = (performance.now() - started).toFixed(1); // for the self-test
      if (!edges.length) return;
      dirty = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      image = ctx.createImageData(W, H);
      for (const i of edges) image.data[i * 4 + 3] = 255;
      draw();
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(rebuild);
    };
    const unsubscribe = [
      pixelSelection.subscribe(schedule),
      editor.view.subscribe(schedule),
      editor.geometryPreview.subscribe(schedule),
      docStore.subscribe(schedule),
    ];
    const observer = new ResizeObserver(schedule);
    observer.observe(canvas);
    rebuild();
    const timer = window.setInterval(() => {
      if (!edges.length) return;
      phase = (phase + window.devicePixelRatio) % 1e6;
      draw();
    }, TICK_MS);
    return () => {
      unsubscribe.forEach((u) => u());
      observer.disconnect();
      window.clearInterval(timer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return <canvas ref={ref} className="selection-ants" aria-hidden />;
}

/** A shape as a path in canvas pixels. */
function path(r: Exclude<ShapeRegion, { kind: "all" }>): Path2D {
  const p = new Path2D();
  if (r.kind === "rect") p.rect(r.x, r.y, r.width, r.height);
  else if (r.kind === "ellipse") p.ellipse(r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2, 0, 0, Math.PI * 2);
  else {
    for (let i = 0; i < r.points.length; i += 2) p.lineTo(r.points[i], r.points[i + 1]);
    p.closePath();
  }
  return p;
}
