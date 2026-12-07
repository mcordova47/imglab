import { foregroundColor } from "../app/colors";
import { editor } from "../app/editor";
import { paintTarget } from "../app/paintTarget";
import type { Point } from "../doc/geometry";
import { docStore } from "../doc/store";
import { log } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { brushSettings, setBrushSettings } from "../tools/brushTool";
import { getTool } from "../tools/registry";
import type { DragHandlers } from "../tools/types";
import { flashedFrames, type ShownFrame } from "./flashCheck";

/**
 * Paint, ⌘Z, paint again: the undone stroke must never come back on screen, not
 * even for a frame. Watches what every display pass draws from (a band across the
 * undone strokes, `Renderer.watchDisplay`) while a new stroke starts elsewhere,
 * through the real tools and the real ⌘Z key, at several pacings (no frames
 * between events up to several). Cases: a stroke on the photo (which made a paint
 * layer), a stroke on a paint layer with an earlier one, undoing two strokes, the
 * eraser on a paint layer, and the eraser on the photo (which made a mask).
 *
 * Before ⌘Z the status bar is emptied, as it is once a stroke's hint has gone
 * (after 3 s), so the next stroke's hint ("Painting on a new paint layer…")
 * appears as it does in real use. The canvas must keep its size throughout:
 * resizing it replaces its drawing buffers.
 */
export async function undoFlashSteps(renderer: Renderer, input: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL undo flash: ${msg}`);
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
  const canvasEl = () => document.querySelector<HTMLCanvasElement>(".canvas-wrap canvas")!;
  const pointer = (type: string, p: Point) => {
    const v = editor.canvasToView(p);
    const r = canvasEl().getBoundingClientRect();
    return new PointerEvent(type, { clientX: r.left + v.x, clientY: r.top + v.y, button: 0, pointerId: 1, bubbles: true });
  };
  const undoKey = () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, bubbles: true, cancelable: true }));
  /** A horizontal stroke at `y`, through the tool's real handlers, with `between` after each event. */
  const stroke = async (toolId: string, y: number, between: () => Promise<unknown>, x0 = 500, x1 = 2500) => {
    const handlers = getTool(toolId).onPointerDown!(pointer("pointerdown", { x: x0, y })) as DragHandlers | undefined;
    if (!handlers) throw new Error(`the ${toolId} didn't start a stroke`);
    await between();
    for (let i = 1; i <= 12; i++) {
      handlers.move?.(pointer("pointermove", { x: x0 + ((x1 - x0) * i) / 12, y }));
      await between();
    }
    handlers.up?.(pointer("pointerup", { x: x1, y }));
    await between();
  };
  /** A band across the strokes to undo (they run along y = 1000 and 1100); new strokes go along y = 2000. */
  const band = { x: 1300, y: 900, width: 400, height: 300 };
  const diff = (a: Uint8Array, b: Uint8Array) => {
    let worst = 0;
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    return worst;
  };

  const openPhoto = async () => {
    await editor.openPath(input);
    editor.select([docStore.get().root.children[0].id]);
    paintTarget.set(null);
    await frames(2);
  };
  /** The photo with a paint layer above it holding a vertical stroke through the band, selected. */
  const withPaintLayer = async () => {
    await openPhoto();
    editor.activeTool.set("brush");
    foregroundColor.set("#2050ff");
    await stroke("brush", 850, () => Promise.resolve(), 1450, 1450); // a dot, which makes the layer
    editor.select([docStore.get().root.children[1].id]);
    const handlers = getTool("brush").onPointerDown!(pointer("pointerdown", { x: 1450, y: 850 })) as DragHandlers;
    for (let y = 900; y <= 1300; y += 50) handlers.move?.(pointer("pointermove", { x: 1450, y }));
    handlers.up?.(pointer("pointerup", { x: 1450, y: 1300 }));
    await frames(2);
  };
  const cases: { name: string; tool: "brush" | "eraser"; setup: () => Promise<void>; undone: number[] }[] = [
    { name: "brush on the photo (new paint layer)", tool: "brush", setup: openPhoto, undone: [1000] },
    { name: "brush on a paint layer with an earlier stroke", tool: "brush", setup: withPaintLayer, undone: [1000] },
    { name: "two brush strokes undone", tool: "brush", setup: withPaintLayer, undone: [1000, 1100] },
    {
      name: "eraser on a paint layer",
      tool: "eraser",
      setup: async () => {
        await withPaintLayer();
        // Cover the band with paint, so erasing shows.
        foregroundColor.set("#20c040");
        setBrushSettings("brush", { size: 400 });
        await stroke("brush", 1050, () => Promise.resolve(), 1000, 2000);
        setBrushSettings("brush", { size: 40 });
        await frames(2);
      },
      undone: [1000],
    },
    { name: "eraser on the photo (new mask)", tool: "eraser", setup: openPhoto, undone: [1000] },
  ];
  const none = () => Promise.resolve();
  const task = () => new Promise((r) => setTimeout(r, 0));
  /** What runs between events while painting the strokes to undo (`paint`), and from ⌘Z on (`after`). */
  const pacings: { name: string; paint: () => Promise<unknown>; after: () => Promise<unknown> }[] = [
    { name: "no frames", paint: none, after: none },
    { name: "a task", paint: task, after: task },
    { name: "1 frame", paint: () => frames(1), after: () => frames(1) },
    { name: "3 frames", paint: () => frames(3), after: () => frames(3) },
    { name: "1 frame, then none from ⌘Z on", paint: () => frames(1), after: none },
    { name: "1 frame, then a task from ⌘Z on", paint: () => frames(1), after: task },
  ];

  const saved = { brush: brushSettings.brush.get(), eraser: brushSettings.eraser.get(), color: foregroundColor.get() };
  try {
    setBrushSettings("brush", { size: 40, hardness: 1, opacity: 1 });
    setBrushSettings("eraser", { size: 60, hardness: 1, opacity: 1 });
    let runs = 0;
    let skipped = 0;
    for (const c of cases) {
      for (const pacing of pacings) {
        await c.setup();
        editor.activeTool.set(c.tool);
        foregroundColor.set("#ff2020");
        await frames(2);
        const clean = (await renderer.readCanvas(null, band)).data;
        const before = docStore.get();

        for (const y of c.undone) await stroke(c.tool, y, pacing.paint);
        const painted = (await renderer.readCanvas(null, band)).data;
        if (diff(painted, clean) < 64) return fail(`${c.name}: the strokes to undo should show in the band`);
        editor.status.set(""); // the hint has gone, as it does after 3 s
        await frames(2);

        // ⌘Z for each stroke and a new stroke elsewhere, watching every frame and the canvas's size.
        const shown: ShownFrame[] = [];
        void renderer.watchDisplay(band, (data, seq) => shown.push({ seq, worst: diff(data, clean) }));
        const el = canvasEl();
        const size = `${el.clientWidth}×${el.clientHeight}`;
        const sizes = new Set<string>();
        const resized = new ResizeObserver(() => sizes.add(`${el.clientWidth}×${el.clientHeight}`));
        resized.observe(el);
        for (let i = 0; i < c.undone.length; i++) {
          undoKey();
          await pacing.after();
        }
        if (docStore.get() !== before) return fail(`${c.name}: ⌘Z should undo the strokes`);
        await stroke(c.tool, 2000, pacing.after);
        await frames(4);
        await renderer.flush();
        await frames(3);
        await renderer.watchDisplay(null);
        resized.disconnect();
        sizes.delete(size);

        const label = `${c.name}, ${pacing.name} between events`;
        if (sizes.size) return fail(`${label}: the canvas should keep its size while a stroke starts (${size} → ${[...sizes].join(", ")})`);
        if (!shown.length) {
          // The window drew nothing (animation frames paused, as when it's hidden): nothing to judge.
          log(`selftest: undo flash, ${label}: no frames drawn, skipped`);
          skipped++;
          continue;
        }
        const { firstClean, flashes } = flashedFrames(shown);
        log(
          `selftest: undo flash, ${label}: ${shown.length} frames watched, ` +
            `${firstClean < 0 ? "never clean" : `clean from frame ${firstClean + 1}`}, ` +
            `${flashes.length} frame(s) after that showed the undone strokes`,
        );
        if (firstClean < 0) return fail(`${label}: the display never showed the undone state`);
        if (flashes.length) return fail(`${label}: the undone strokes came back on screen (difference up to ${Math.max(...flashes.map((f) => f.worst))})`);
        runs++;
      }
    }
    if (skipped > runs) return fail(`the window drew no frames in ${skipped} of ${runs + skipped} runs`);
    log(`selftest: undo flash OK (${runs} runs${skipped ? `, ${skipped} skipped: no frames drawn` : ""})`);
    return true;
  } finally {
    await renderer.watchDisplay(null);
    setBrushSettings("brush", saved.brush);
    setBrushSettings("eraser", saved.eraser);
    foregroundColor.set(saved.color);
    paintTarget.set(null);
    editor.activeTool.set("hand");
  }
}
