import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { paintTarget } from "../app/paintTarget";
import { findLayer, rotate90, setCrop } from "../doc/document";
import { apply, type Point } from "../doc/geometry";
import { paintOpsOf, type StrokeOp } from "../doc/paint";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { brushSettings, setBrushSettings, setStabilizerSettings, stabilizerSettings } from "../tools/brushTool";
import { getTool } from "../tools/registry";
import { loadStabilizer, makeStabilizer, ropeLength, type StabilizerSettings } from "../tools/stabilizer";
import type { DragHandlers } from "../tools/types";

/**
 * The brush and eraser stabilizer through the real pointer handlers, on the
 * 3000×3000 cover: a shaky line (screen-space jitter) drawn with the stabilizer
 * off, Rope and Window, by the brush and the eraser. Checks that the stabilized
 * strokes are smoother (total turning angle, deviation from the ideal line), that
 * each stroke is one undo step, that Rope shows its string and keeps the cursor at
 * the tip, that the settings persist per tool, and that a stabilized stroke lands
 * where it should on a cropped, turned document. Times every pointer move.
 * Writes `<name>-stabilizer.<ext>`.
 */
export async function stabilizerSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL stabilizer: ${msg}`);
    return false;
  };
  const frame = () =>
    new Promise((r) => {
      requestAnimationFrame(() => r(null));
      setTimeout(() => r(null), 100);
    });
  const frames = async (n: number) => {
    for (let i = 0; i < n; i++) await frame();
  };
  const stats = (times: number[]) => {
    const s = [...times].sort((a, b) => a - b);
    return `median ${s[Math.floor(s.length / 2)].toFixed(3)}ms, p95 ${s[Math.floor(s.length * 0.95)].toFixed(3)}ms, worst ${s[s.length - 1].toFixed(3)}ms`;
  };
  const canvasEl = () => document.querySelector<HTMLCanvasElement>(".canvas-wrap canvas")!;
  /** Client coordinates of a canvas pixel, through the view and the document's crop and turns. */
  const client = (p: Point) => {
    const v = editor.canvasToView(p);
    const r = canvasEl().getBoundingClientRect();
    return { x: r.left + v.x, y: r.top + v.y };
  };
  const pointer = (type: string, c: Point) => new PointerEvent(type, { clientX: c.x, clientY: c.y, button: 0, pointerId: 1, bubbles: true });

  /** A shaky hand along the canvas segment a → b: a sample every 4 screen px, each off by up to ±4 screen px (seeded). */
  const shaky = (a: Point, b: Point): Point[] => {
    const ca = client(a);
    const cb = client(b);
    const len = Math.hypot(cb.x - ca.x, cb.y - ca.y);
    const n = Math.round(len / 4);
    let seed = 99;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    return Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n;
      const j = i === 0 || i === n ? 0 : 4;
      return { x: ca.x + (cb.x - ca.x) * t + rand() * j, y: ca.y + (cb.y - ca.y) * t + rand() * j };
    });
  };

  /**
   * Press, move through `path` (client px), lift: the real tool's handlers. Returns
   * each move's handler time, and their mean from the total (WebKit's clock ticks
   * in whole ms, too coarse for one move).
   */
  const drag = async (toolId: string, path: Point[], onMove?: (i: number) => Promise<void>) => {
    const handlers = getTool(toolId).onPointerDown!(pointer("pointerdown", path[0])) as DragHandlers | undefined;
    if (!handlers) return null;
    const times: number[] = [];
    let total = 0;
    let t = performance.now();
    for (let i = 1; i < path.length; i++) {
      const t0 = performance.now();
      handlers.move?.(pointer("pointermove", path[i]));
      times.push(performance.now() - t0);
      if (onMove) {
        total += performance.now() - t;
        await onMove(i);
        t = performance.now();
      }
    }
    total += performance.now() - t;
    handlers.up?.(pointer("pointerup", path[path.length - 1]));
    return { times, mean: total / (path.length - 1) };
  };

  const strokesOf = (layerId: string) => (paintOpsOf(docStore.get(), { layerId, mask: false }) ?? []) as StrokeOp[];
  const pointsOf = (op: StrokeOp) => Array.from({ length: op.points.length / 2 }, (_, i) => ({ x: op.points[2 * i], y: op.points[2 * i + 1] }));
  /** The polyline resampled every `step` along its length, so point density doesn't sway the measures. */
  const resample = (pts: Point[], step: number) => {
    const out = [pts[0]];
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      let t = step - carry;
      while (t <= len) {
        out.push({ x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len });
        t += step;
      }
      carry = len - (t - step);
    }
    return out;
  };
  /** Total turning angle (radians) of a polyline, resampled every `step`. */
  const turning = (pts: Point[], step: number) => {
    const q = resample(pts, step);
    let sum = 0;
    for (let i = 2; i < q.length; i++) {
      const a = Math.atan2(q[i - 1].y - q[i - 2].y, q[i - 1].x - q[i - 2].x);
      const b = Math.atan2(q[i].y - q[i - 1].y, q[i].x - q[i - 1].x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      sum += d;
    }
    return sum;
  };
  /** RMS distance (canvas px) of points from the line through a and b. */
  const deviation = (pts: Point[], a: Point, b: Point) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const d2 = pts.map((p) => (((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len) ** 2);
    return Math.sqrt(d2.reduce((s, v) => s + v, 0) / pts.length);
  };

  const saved = {
    brush: brushSettings.brush.get(),
    eraser: brushSettings.eraser.get(),
    stabBrush: stabilizerSettings.brush.get(),
    stabEraser: stabilizerSettings.eraser.get(),
  };
  const savedColor = foregroundColor.get();
  try {
    await editor.openPath(input);
    const photo = docStore.get().root.children[0];
    editor.select([photo.id]);
    paintTarget.set(null);
    editor.activeTool.set("brush");
    setBrushSettings("brush", { size: 24, hardness: 1, opacity: 1 });
    setBrushSettings("eraser", { size: 40, hardness: 1, opacity: 1 });
    foregroundColor.set("#101010");
    await frames(3);
    const zoom = editor.view.get().zoom;
    const cps = 1 / zoom;

    // Settings: per tool, remembered in localStorage.
    setStabilizerSettings("brush", { on: true, mode: "window", strength: 42 });
    setStabilizerSettings("eraser", { on: false, mode: "rope", strength: 17 });
    const stored = (k: string) => loadStabilizer(localStorage, k);
    const sb = stored("imglab.brush.stabilizer");
    const se = stored("imglab.eraser.stabilizer");
    if (sb.mode !== "window" || sb.strength !== 42 || !sb.on || se.on || se.strength !== 17) {
      return fail(`settings should persist per tool (brush ${JSON.stringify(sb)}, eraser ${JSON.stringify(se)})`);
    }
    // The strip: the toggle, then the mode buttons and the strength slider.
    await frames(2);
    const strip = document.querySelector(".brush-strip");
    const modeButtons = strip?.querySelectorAll<HTMLButtonElement>(".brush-stabilizer-mode button");
    if (!strip || modeButtons?.length !== 2 || !strip.querySelector(".brush-stabilizer-strength")) return fail("the strip should show the stabilizer's mode and strength");
    modeButtons[0].click();
    if (stabilizerSettings.brush.get().mode !== "rope" || stored("imglab.brush.stabilizer").mode !== "rope") return fail("the Rope button should choose Rope and remember it");
    const toggle = strip.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    toggle.click();
    await frames(1);
    if (stabilizerSettings.brush.get().on || document.querySelector(".brush-stabilizer-mode")) return fail("the toggle should turn the stabilizer off and hide its controls");

    // A shaky line, drawn off / rope / window, by the brush then the eraser.
    const configs: [string, StabilizerSettings][] = [
      ["off", { on: false, mode: "rope", strength: 30 }],
      ["rope", { on: true, mode: "rope", strength: 30 }],
      ["window", { on: true, mode: "window", strength: 30 }],
    ];
    const results: Record<string, { turn: number; dev: number }> = {};
    let paintLayerId = "";
    let row = 0;
    for (const kind of ["brush", "eraser"] as const) {
      editor.activeTool.set(kind);
      await frames(2);
      for (const [name, s] of configs) {
        setStabilizerSettings(kind, s);
        const y = 600 + row * 330;
        row++;
        const a = { x: 400, y };
        const b = { x: 2600, y };
        const path = shaky(a, b);
        const before = docStore.get();
        let ropeOk = true;
        let ropeSeen = false;
        const timed = await drag(kind, path, async (i) => {
          if (name !== "rope" || i % 40 !== 20) return;
          await frames(1);
          const line = document.querySelector<SVGLineElement>(".brush-rope line");
          const circle = document.querySelector<SVGCircleElement>(".brush-cursor circle");
          if (!line || !circle) {
            ropeOk = false;
            return;
          }
          ropeSeen = true;
          const tip = { x: Number(line.getAttribute("x1")), y: Number(line.getAttribute("y1")) };
          const end = { x: Number(line.getAttribute("x2")), y: Number(line.getAttribute("y2")) };
          const c = { x: Number(circle.getAttribute("cx")), y: Number(circle.getAttribute("cy")) };
          const r = canvasEl().getBoundingClientRect();
          const ptr = { x: path[i].x - r.left, y: path[i].y - r.top };
          // The string runs from the tip (where the brush circle is) to the pointer, and is never longer than its length.
          const len = Math.hypot(end.x - tip.x, end.y - tip.y);
          if (Math.hypot(c.x - tip.x, c.y - tip.y) > 0.01 || Math.hypot(end.x - ptr.x, end.y - ptr.y) > 0.5 || len > ropeLength(30) + 0.5) ropeOk = false;
        });
        if (!timed) return fail(`the ${kind} should start a stroke`);
        const { times, mean } = timed;
        if (name === "rope" && (!ropeOk || !ropeSeen)) return fail(`Rope should show its string from the tip (the cursor) to the pointer (${kind})`);
        if (document.querySelector(".brush-rope")) return fail("the string should go when the stroke ends");
        if (kind === "brush" && !paintLayerId) paintLayerId = docStore.get().root.children[1].id;
        const ops = strokesOf(paintLayerId);
        const op = ops[ops.length - 1];
        if (kind === "eraser" && op.mode !== "erase") return fail("the eraser should add an erase stroke");
        const pts = pointsOf(op);
        // Turning is measured every 4 screen px along the stroke, so the count of points doesn't decide it.
        const turn = turning(pts, 4 * cps);
        const dev = deviation(pts, a, b) / cps;
        results[`${kind} ${name}`] = { turn, dev };
        const last = pts[pts.length - 1];
        // Where the lift really was (the event's coordinates may be rounded to whole px).
        const lift = pointer("pointerup", path[path.length - 1]);
        const liftAt = editor.clientToCanvas(lift.clientX, lift.clientY);
        const endGap = Math.hypot(last.x - liftAt.x, last.y - liftAt.y) / cps;
        log(
          `selftest: stabilizer ${kind} ${name}: ${path.length - 1} moves → ${pts.length} points; turning ${turn.toFixed(2)} rad, ` +
            `RMS off the line ${dev.toFixed(2)} screen px, ends ${endGap.toFixed(1)} screen px from the pointer; per move (handler: stabilizer, smoothing, document edit) mean ${mean.toFixed(3)}ms, ${stats(times)}`,
        );
        const max = Math.max(...times);
        if (max > 8) return fail(`a pointer move took ${max.toFixed(2)}ms`);
        if (name === "rope" && Math.abs(endGap - ropeLength(30)) > 6) return fail(`Rope shouldn't catch up on release (ended ${endGap.toFixed(1)} px away)`);
        if (name !== "rope" && endGap > 0.05) return fail(`the stroke should end at the pointer (${endGap.toFixed(2)} px away)`);
        // One stroke, one undo step.
        const after = docStore.get();
        docStore.undo();
        if (docStore.get() !== before) return fail(`one undo should remove the whole ${kind} ${name} stroke`);
        docStore.redo();
        if (docStore.get() !== after) return fail("redo should bring it back");
      }
      for (const name of ["rope", "window"]) {
        const off = results[`${kind} off`];
        const on = results[`${kind} ${name}`];
        if (!(on.turn < off.turn / 3 && on.dev < off.dev * 0.6)) {
          return fail(`${name} should make the ${kind}'s stroke smoother (turning ${on.turn.toFixed(2)} vs ${off.turn.toFixed(2)}, RMS ${on.dev.toFixed(2)} vs ${off.dev.toFixed(2)})`);
        }
      }
    }

    // The stabilizer stage alone, per pointer sample (many samples, since the clock is coarse).
    for (const s of [configs[1][1], configs[2][1]]) {
      const N = 200000;
      const st = makeStabilizer(s, { x: 0, y: 0 }, cps);
      const t0 = performance.now();
      for (let i = 1; i <= N; i++) st.add({ x: i * 4 * cps, y: Math.sin(i) * 4 * cps });
      st.finish({ x: N * 4 * cps, y: 0 });
      log(`selftest: stabilizer ${s.mode} stage alone: ${(((performance.now() - t0) / N) * 1000).toFixed(3)}µs per pointer sample`);
    }

    // Cropped and turned: the string is in screen px, and the stroke lands under the pointer's path.
    docStore.update((d) => setCrop(rotate90(d, 1), { x: 211, y: 157, width: 2400, height: 2500 }));
    editor.select([paintLayerId]);
    editor.activeTool.set("brush");
    foregroundColor.set("#2050ff");
    setStabilizerSettings("brush", { on: true, mode: "rope", strength: 30 });
    await frames(3);
    const out = editor.currentOutput()!;
    const P = apply(out.toSource, { x: out.width * 0.2, y: out.height * 0.3 });
    const Q = apply(out.toSource, { x: out.width * 0.8, y: out.height * 0.6 });
    const turnedPath = shaky(P, Q);
    const tz = editor.view.get().zoom;
    await drag("brush", turnedPath);
    const ops = strokesOf(paintLayerId);
    const pts = pointsOf(ops[ops.length - 1]);
    const start = pts[0];
    const last = pts[pts.length - 1];
    const dev = deviation(pts, P, Q) * tz;
    const tl = pointer("pointerup", turnedPath[turnedPath.length - 1]);
    const liftAt = editor.clientToCanvas(tl.clientX, tl.clientY);
    const gap = Math.hypot(last.x - liftAt.x, last.y - liftAt.y) * tz;
    // The end lies on the line toward Q, a rope's length short of it.
    const onLine = deviation([last], P, Q) * tz;
    log(
      `selftest: stabilizer on a turned, cropped document: starts ${(Math.hypot(start.x - P.x, start.y - P.y) * tz).toFixed(2)} screen px from the press, ` +
        `RMS off the line ${dev.toFixed(2)} screen px, ends ${gap.toFixed(1)} screen px short (rope ${ropeLength(30)})`,
    );
    if (Math.hypot(start.x - P.x, start.y - P.y) * tz > 1 || dev > 2 || onLine > 2 || Math.abs(gap - ropeLength(30)) > 6) {
      return fail("on a turned, cropped document the stabilized stroke should follow the pointer's path, a rope's length behind");
    }

    await renderer.flush();
    const file = output.replace(/(\.[^./]+)?$/, "-stabilizer$1");
    await writeImage(file, await renderer.exportRGBA());
    log(`selftest: wrote ${file}`);
    if (!findLayer(docStore.get().root, paintLayerId)) return fail("the paint layer should still be there");
    log("selftest: stabilizer OK");
    return true;
  } finally {
    setBrushSettings("brush", saved.brush);
    setBrushSettings("eraser", saved.eraser);
    setStabilizerSettings("brush", saved.stabBrush);
    setStabilizerSettings("eraser", saved.stabEraser);
    foregroundColor.set(savedColor);
    paintTarget.set(null);
    editor.activeTool.set("hand");
  }
}
