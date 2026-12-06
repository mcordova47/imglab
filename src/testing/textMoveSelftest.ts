import { editor } from "../app/editor";
import { textSession } from "../app/textEditing";
import { scaleTextLayer, textRasterSize, transformAt } from "../app/textRaster";
import { runCommand } from "../commands/registry";
import {
  addLayer,
  findLayer,
  layerLabel,
  pixelSourceId,
  setLayerProps,
  setTransform,
  textLayer,
  translateLayers,
  type TextLayer,
  type TextStyle,
  type Transform,
} from "../doc/document";
import { docStore } from "../doc/store";
import { handlePoint, layerBox, rotateTransform } from "../doc/transform";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { getTool } from "../tools/registry";

/**
 * The move tool on a text layer, on a blank 3000×3000 cover: clicking selects it
 * (its box is the text raster's), dragging moves it on whole pixels, scaling
 * changes its font size (not its transform), rotating goes through the transform,
 * ⌘J copies share the raster, and a double click edits the text. Writes an "echo"
 * (the text with two fading copies) as `<name>-text-echo.<ext>`.
 */
export async function textMoveSteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL text with the move tool: ${msg}`);
    return false;
  };
  // The next frame, or 100 ms if frames are paused (WebKit stops them while the window is hidden).
  const frame = () =>
    new Promise((r) => {
      requestAnimationFrame(() => r(null));
      setTimeout(() => r(null), 100);
    });
  const text = (id: string) => findLayer(docStore.get().root, id) as TextLayer;
  const onGrid = (l: TextLayer) => {
    const { width, height } = textRasterSize(l);
    const t = l.transform;
    return Number.isInteger(t.x - width / 2) && Number.isInteger(t.y - height / 2) && t.scaleX === 1 && t.scaleY === 1;
  };
  const tool = getTool("move");
  const rect = () => document.querySelector(".canvas-wrap canvas")!.getBoundingClientRect();
  const pointer = (type: string, p: { x: number; y: number }) => {
    const v = editor.canvasToView(p);
    return new PointerEvent(type, { clientX: rect().left + v.x, clientY: rect().top + v.y, button: 0 });
  };

  editor.newCanvas(3000, 3000);
  const style: TextStyle = {
    text: "dova",
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: false,
    fontSize: 200,
    tracking: 500,
    lineHeight: 1.2,
    align: "center",
    // Dark, since a transparent cover exports over white.
    fill: { kind: "solid", color: "#1e1e22" },
  };
  const created = textLayer(style, 0, 0);
  created.transform = transformAt(style, { x: 1500, y: 1000 }, 0);
  docStore.update((d) => addLayer(d, created));
  const id = created.id;
  editor.select([]);
  editor.activeTool.set("move");
  await frame();

  // Click selects it; its box is the text raster.
  const centre = { x: created.transform.x, y: created.transform.y };
  tool.onPointerDown?.(pointer("pointerdown", centre))?.up?.(pointer("pointerup", centre));
  const box = layerBox(text(id));
  const size = textRasterSize(text(id));
  if (editor.selection.get()[0] !== id || box?.width !== size.width || box.height !== size.height) {
    return fail(`clicking should select the text with a ${size.width}×${size.height} box (got ${JSON.stringify(box)})`);
  }

  // Drag through the tool by a fractional amount: it lands on whole pixels, as one undo step.
  const beforeDrag = docStore.get();
  // A pause first, so this press isn't taken as the second click of a double click.
  await new Promise((r) => setTimeout(r, 450));
  const drag = tool.onPointerDown?.(pointer("pointerdown", centre));
  for (let i = 1; i <= 20; i++) drag?.move?.(pointer("pointermove", { x: centre.x + i * 7.37, y: centre.y + i * 3.11 }));
  drag?.up?.(pointer("pointerup", centre));
  const moved = text(id);
  docStore.undo();
  const dragUndone = docStore.get() === beforeDrag;
  docStore.redo();
  log(
    `selftest: text dragged to (${moved.transform.x}, ${moved.transform.y}), on the pixel grid: ${onGrid(moved)}, ` +
      `one undo: ${dragUndone}`,
  );
  if (!onGrid(moved) || !dragUndone || moved.transform.x === created.transform.x) return fail("drag");

  // Scale from the bottom-right corner to 1.5× as one drag: the font size grows, the
  // transform stays 1:1 and on the grid, and the top-left corner stays put.
  const start = text(id);
  const s0 = textRasterSize(start);
  const fixed = handlePoint(start.transform, s0.width, s0.height, { hx: -1, hy: -1 });
  const from = handlePoint(start.transform, s0.width, s0.height, { hx: 1, hy: 1 });
  const to = { x: fixed.x + (from.x - fixed.x) * 1.5, y: fixed.y + (from.y - fixed.y) * 1.5 };
  const beforeScale = docStore.get();
  for (let i = 1; i <= 20; i++) {
    const p = { x: from.x + ((to.x - from.x) * i) / 20, y: from.y + ((to.y - from.y) * i) / 20 };
    docStore.update((d) => scaleTextLayer(d, start, { hx: 1, hy: 1 }, p), { group: "move:scale" });
  }
  docStore.endGroup();
  const scaled = text(id);
  const s1 = textRasterSize(scaled);
  const fixedAfter = handlePoint(scaled.transform, s1.width, s1.height, { hx: -1, hy: -1 });
  const drift = Math.hypot(fixedAfter.x - fixed.x, fixedAfter.y - fixed.y);
  // An edge handle scales text proportionally too.
  const edge = scaleTextLayer(docStore.get(), scaled, { hx: 1, hy: 0 }, handlePoint(scaled.transform, s1.width, s1.height, { hx: 1, hy: 0 }));
  const edgeSame = edge === docStore.get();
  docStore.undo();
  const scaleUndone = docStore.get() === beforeScale;
  docStore.redo();
  log(
    `selftest: text scaled by its corner: font ${start.fontSize} → ${scaled.fontSize} px, scale ${scaled.transform.scaleX}, ` +
      `on the grid ${onGrid(scaled)}, fixed corner moved ${drift.toFixed(2)} px, one undo ${scaleUndone}`,
  );
  if (Math.abs(scaled.fontSize - 300) > 9 || !onGrid(scaled) || drift > 1.5 || !scaleUndone || !edgeSame) {
    return fail("scaling should change the font size, keep 1:1 on the grid and keep the opposite corner");
  }

  // Rotate through the transform.
  const t: Transform = scaled.transform;
  const rotated = rotateTransform(t, { x: t.x + 100, y: t.y }, { x: t.x + 100, y: t.y + 100 }, 15);
  docStore.update((d) => setTransform(d, id, rotated), { group: "move:rotate" });
  docStore.endGroup();
  if (text(id).transform.rotation !== 45) return fail(`rotation is ${text(id).transform.rotation}`);
  docStore.undo();

  // ⌘J: a new text layer with its own id, the same label, and the same raster.
  runCommand("layer.duplicate");
  const copyId = editor.selection.get()[0];
  const copy = text(copyId);
  if (copyId === id || copy?.kind !== "text" || pixelSourceId(copy) !== pixelSourceId(text(id)) || layerLabel(copy) !== "dova") {
    return fail("duplicate should be a text layer labelled by its text, sharing the raster");
  }
  // An echo: two fading copies below.
  docStore.update((d) => setLayerProps(translateLayers(d, [copyId], 0, 330), copyId, { opacity: 0.45 }));
  runCommand("layer.duplicate");
  const copy2 = editor.selection.get()[0];
  docStore.update((d) => setLayerProps(translateLayers(d, [copy2], 0, 330), copy2, { opacity: 0.18 }));
  await renderer.flush();
  const img = await renderer.exportRGBA();
  const path = output.replace(/(\.[^./]+)?$/, (ext) => `-text-echo${ext}`);
  await writeImage(path, img);

  // A double click with the move tool edits the text.
  editor.select([id]);
  const at = { x: text(id).transform.x, y: text(id).transform.y };
  await new Promise((r) => setTimeout(r, 450));
  tool.onPointerDown?.(pointer("pointerdown", at))?.up?.(pointer("pointerup", at));
  tool.onPointerDown?.(pointer("pointerdown", at));
  await frame();
  const editing = editor.activeTool.get() === "text" && textSession.get()?.layerId === id;
  editor.activeTool.set("hand");
  log(`selftest: text duplicated twice (shared raster), double click edits it: ${editing} → ${path}`);
  if (!editing) return fail("double-clicking text with the move tool should edit it");
  log("selftest: text with the move tool OK");
  return true;
}
