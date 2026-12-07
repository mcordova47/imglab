import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { paintTarget } from "../app/paintTarget";
import { runCommand } from "../commands/registry";
import { findLayer, rotate90, setCrop, type Layer } from "../doc/document";
import { apply, type Point } from "../doc/geometry";
import { paintOpsOf, type StrokeOp } from "../doc/paint";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { brushSettings, setBrushSettings } from "../tools/brushTool";
import { getTool } from "../tools/registry";
import type { DragHandlers } from "../tools/types";

/**
 * The brush and eraser through their real pointer handlers and keys, on the
 * 3000×3000 cover: a stroke on the photo makes a paint layer and is one undo step
 * (timing every pointer move), Shift+click draws a line from the last stroke's
 * end, `[` / `]` change the size, the eraser erases, a brush on a mask target
 * hides (X swapping white to black), and strokes land where the pointer is on a
 * cropped, turned document. Writes `<name>-brush.<ext>`.
 */
export async function brushSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL brush: ${msg}`);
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
    return `median ${s[Math.floor(s.length / 2)].toFixed(2)}ms, worst ${s[s.length - 1].toFixed(2)}ms`;
  };
  const canvasEl = () => document.querySelector<HTMLCanvasElement>(".canvas-wrap canvas")!;
  /** Client coordinates of a canvas pixel, through the view and the document's crop and turns. */
  const client = (p: Point) => {
    const v = editor.canvasToView(p);
    const r = canvasEl().getBoundingClientRect();
    return { clientX: r.left + v.x, clientY: r.top + v.y };
  };
  const pointer = (type: string, p: Point, shiftKey = false) =>
    new PointerEvent(type, { ...client(p), shiftKey, button: 0, pointerId: 1, bubbles: true });
  const key = (code: string, k: string, shiftKey = false) =>
    window.dispatchEvent(new KeyboardEvent("keydown", { code, key: k, shiftKey, bubbles: true }));
  /** Press, move through `path`, lift: the real tool's handlers. Returns each move's handler time. */
  const drag = (toolId: string, path: Point[], shiftKey = false, onMove?: () => Promise<void>) =>
    (async () => {
      const tool = getTool(toolId);
      const handlers = tool.onPointerDown!(pointer("pointerdown", path[0], shiftKey)) as DragHandlers | undefined;
      if (!handlers) return null;
      const times: number[] = [];
      for (const p of path.slice(1)) {
        const t0 = performance.now();
        handlers.move?.(pointer("pointermove", p, shiftKey));
        times.push(performance.now() - t0);
        await onMove?.();
      }
      handlers.up?.(pointer("pointerup", path[path.length - 1], shiftKey));
      return times;
    })();
  const layer = (id: string) => findLayer(docStore.get().root, id);
  const strokes = (l: Layer | null | undefined, mask = false) =>
    (l ? (paintOpsOf(docStore.get(), { layerId: l.id, mask }) ?? []) : []) as StrokeOp[];
  const px = async (p: Point) => {
    await renderer.flush();
    return (await renderer.readPixel(p.x, p.y)) ?? [0, 0, 0, 0];
  };
  const near = (a: number[], b: number[], tol: number) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
  const close = (a: Point, x: number, y: number) => Math.hypot(a.x - x, a.y - y) < 0.05;

  const savedSettings = { brush: brushSettings.brush.get(), eraser: brushSettings.eraser.get() };
  const savedColor = foregroundColor.get();
  try {
    await editor.openPath(input);
    const photo = docStore.get().root.children[0];
    editor.select([photo.id]);
    paintTarget.set(null);
    editor.activeTool.set("brush");
    setBrushSettings("brush", { size: 40, hardness: 1, opacity: 1 });
    setBrushSettings("eraser", { size: 80, hardness: 0.8, opacity: 1 });
    foregroundColor.set("#ff2020");
    await frames(3);
    const photoPixel = await px({ x: 1500, y: 1000 });

    // The cursor: a circle of the brush's size at the current zoom.
    getTool("brush").onPointerMove!(pointer("pointermove", { x: 1500, y: 1500 }));
    await frames(2);
    const circle = document.querySelector<SVGCircleElement>(".brush-cursor circle");
    const r = Number(circle?.getAttribute("r"));
    const zoom = editor.view.get().zoom;
    log(`selftest: brush cursor radius ${r.toFixed(2)} CSS px for a 40 px brush at zoom ${zoom.toFixed(3)}`);
    if (!circle || Math.abs(r - Math.max(20 * zoom, 0.5)) > 0.01) return fail("the cursor should be a circle of the brush size");
    if (!document.querySelector(".brush-strip")) return fail("the brush's settings strip should show");

    // A stroke on the photo: a new paint layer above it, selected, as one undo step.
    const before = docStore.get();
    const path: Point[] = [];
    for (let i = 0; i <= 120; i++) path.push({ x: Math.round(500 + (2000 * i) / 120), y: 1000 + (i % 3) - 1 });
    const gpu: number[] = [];
    const moveTimes = await drag("brush", path, false, async () => {
      gpu.push(await renderer.flush());
    });
    if (!moveTimes) return fail("the brush should start a stroke on the photo");
    const top = docStore.get().root.children[1];
    if (top?.kind !== "paint" || editor.selection.get()[0] !== top.id) return fail("the stroke should make and select a paint layer above the photo");
    const [first] = strokes(top);
    if (strokes(top).length !== 1 || first.color !== "#ff2020" || first.size !== 40) return fail("the paint layer should hold one stroke in the foreground colour");
    if (!close({ x: first.points[0], y: first.points[1] }, path[0].x, path[0].y)) return fail("the stroke should start under the pointer");
    const end = { x: first.points[first.points.length - 2], y: first.points[first.points.length - 1] };
    if (!close(end, path[path.length - 1].x, path[path.length - 1].y)) return fail("the stroke should end where the pointer lifted");
    if (!/paint layer/.test(editor.status.get())) return fail(`a hint should say a paint layer was made (status: “${editor.status.get()}”)`);
    log(
      `selftest: brush stroke of ${path.length - 1} pointer moves → ${first.points.length / 2} points; per move: ` +
        `handler (smoothing + document edit) ${stats(moveTimes)}, mean ${(moveTimes.reduce((a, b) => a + b, 0) / moveTimes.length).toFixed(3)}ms; ` +
        `handler + GPU redraw ${stats(moveTimes.map((t, i) => t + gpu[i]))}`,
    );
    const painted = docStore.get();
    if (!near(await px({ x: 1500, y: 1000 }), [255, 32, 32, 255], 2)) return fail("the stroke should show in the foreground colour");
    docStore.undo();
    if (docStore.get() !== before) return fail("one undo should remove the stroke and its new layer");
    docStore.redo();
    if (docStore.get() !== painted) return fail("redo should bring them back");

    // Shift+click: a straight line from where the last stroke ended.
    await drag("brush", [{ x: 1500, y: 2000 }], true);
    const line = strokes(top)[1];
    if (!line || line.points.length !== 4 || !close({ x: line.points[0], y: line.points[1] }, end.x, end.y) || !close({ x: line.points[2], y: line.points[3] }, 1500, 2000)) {
      return fail(`Shift+click should draw a line from the last stroke's end (got ${JSON.stringify(line?.points)})`);
    }
    if (!near(await px({ x: (end.x + 1500) / 2, y: (end.y + 2000) / 2 }), [255, 32, 32, 255], 2)) return fail("the Shift+click line should show");

    // [ and ] change the size; with Shift, the hardness.
    key("BracketRight", "]");
    const bigger = brushSettings.brush.get().size;
    key("BracketLeft", "[");
    key("BracketLeft", "[");
    const smaller = brushSettings.brush.get().size;
    key("BracketLeft", "{", true);
    const softer = brushSettings.brush.get().hardness;
    log(`selftest: brush keys: ] 40 → ${bigger}, [ [ → ${smaller}, Shift+[ hardness 1 → ${softer}`);
    if (bigger !== 45 || smaller !== 35 || softer !== 0.75) return fail("[ / ] should step the size and Shift the hardness");
    setBrushSettings("brush", { size: 40, hardness: 1 });

    // The eraser on the paint layer: back to the photo underneath.
    editor.activeTool.set("eraser");
    await frames(2);
    await drag("eraser", [{ x: 1500, y: 900 }, { x: 1500, y: 1000 }, { x: 1500, y: 1100 }]);
    const erased = strokes(top)[2];
    if (erased?.mode !== "erase") return fail("the eraser should add an erase stroke to the paint layer");
    const after = await px({ x: 1500, y: 1000 });
    if (!near(after, photoPixel, 1)) return fail(`erasing should show the photo again (${after} vs ${photoPixel})`);

    // A mask target: the brush paints its grey levels; X turns white into black, which hides.
    editor.select([photo.id]);
    runCommand("layer.add-mask");
    paintTarget.set({ layerId: photo.id, mask: true });
    editor.activeTool.set("brush");
    foregroundColor.set("#ffffff");
    await frames(2);
    if (!document.querySelector(".brush-strip .brush-mask")) return fail("the strip should say it's painting a mask");
    key("KeyX", "x");
    if (foregroundColor.get() !== "#000000") return fail("X should swap white for black on a mask");
    const layersBefore = docStore.get().root.children.length;
    await drag("brush", [{ x: 600, y: 2500 }, { x: 800, y: 2500 }, { x: 1000, y: 2500 }]);
    const maskStroke = strokes(layer(photo.id), true)[0];
    if (!maskStroke || maskStroke.color !== "#000000" || docStore.get().root.children.length !== layersBefore) {
      return fail("the brush should paint black into the mask, without a new layer");
    }
    const hidden = await px({ x: 800, y: 2500 });
    if (hidden[3] > 2) return fail(`black on the mask should hide the photo (alpha ${hidden[3]})`);
    paintTarget.set(null);
    editor.activeTool.set("hand");
    key("KeyX", "x");
    if (foregroundColor.get() !== "#000000") return fail("X should do nothing when the brush isn't active");

    // Cropped and turned: strokes land under the pointer, in canvas pixels.
    docStore.update((d) => setCrop(rotate90(d, 1), { x: 211, y: 157, width: 2400, height: 2500 }));
    editor.select([top.id]);
    editor.activeTool.set("brush");
    foregroundColor.set("#2050ff");
    await frames(3);
    const out = editor.currentOutput()!;
    const P = apply(out.toSource, { x: out.width * 0.3, y: out.height * 0.4 });
    const Q = apply(out.toSource, { x: out.width * 0.6, y: out.height * 0.55 });
    const turnedPath = Array.from({ length: 31 }, (_, i) => ({ x: P.x + ((Q.x - P.x) * i) / 30, y: P.y + ((Q.y - P.y) * i) / 30 }));
    await drag("brush", turnedPath);
    const turned = strokes(top)[strokes(top).length - 1];
    const tn = turned.points.length;
    const okEnds =
      close({ x: turned.points[0], y: turned.points[1] }, P.x, P.y) && close({ x: turned.points[tn - 2], y: turned.points[tn - 1] }, Q.x, Q.y);
    const mid = await px({ x: (P.x + Q.x) / 2, y: (P.y + Q.y) / 2 });
    log(
      `selftest: brush on a turned, cropped document: from (${P.x.toFixed(1)}, ${P.y.toFixed(1)}) to (${Q.x.toFixed(1)}, ${Q.y.toFixed(1)}) ` +
        `→ stroke ends ${okEnds ? "match" : "DON'T match"}, colour at its middle ${mid}`,
    );
    if (!okEnds || !near(mid, [32, 80, 255, 255], 2)) return fail("on a turned, cropped document the stroke should land under the pointer");

    await renderer.flush();
    const file = output.replace(/(\.[^./]+)?$/, "-brush$1");
    await writeImage(file, await renderer.exportRGBA());
    log(`selftest: wrote ${file}`);
    log("selftest: brush OK");
    return true;
  } finally {
    setBrushSettings("brush", savedSettings.brush);
    setBrushSettings("eraser", savedSettings.eraser);
    foregroundColor.set(savedColor);
    paintTarget.set(null);
    editor.activeTool.set("hand");
  }
}
