import { editor } from "../app/editor";
import { transformAt } from "../app/textRaster";
import { addLayer, findLayer, setTransform, textLayer, type TextStyle } from "../doc/document";
import { updateEffect } from "../doc/effects";
import type { TextLayer } from "../doc/layers";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";

/**
 * The Outline effect on the current 3000×3000 cover, through the real UI: a text
 * layer gets an outline from the Effects section's checkbox (the first distance
 * field is timed); moving the layer (a new field each step), dragging the width
 * (only the band step) and changing the colour (neither) are timed, and each drag
 * is one undo step; the Position control switches to Center in one step; and a
 * project save/open keeps it with identical pixels. Writes `<name>-outline.<ext>`
 * (and `<name>-outline.imglab`).
 */
export async function outlineSteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL outline: ${msg}`);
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

  const style: TextStyle = {
    text: "ink",
    fontFamily: "Helvetica",
    fontWeight: 700,
    italic: false,
    fontSize: 420,
    tracking: 0,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "solid", color: "#ffffff" },
  };
  const layer = textLayer(style, 0, 0);
  layer.transform = transformAt(style, { x: 1500, y: 900 }, 0);
  docStore.update((d) => addLayer(d, layer));
  await renderer.flush();
  const plain = await renderer.exportRGBA();

  // The Effects section, as a click on the Outline checkbox, rendered right away.
  editor.select([layer.id]);
  await frames(3);
  const row = () =>
    [...document.querySelectorAll<HTMLElement>(".effects-panel .fx-row")].find((r) => r.textContent?.includes("Outline"));
  const box = row()?.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (!box) return fail("no Outline row in the Effects section");
  box.click();
  const first = await renderer.flush();
  log(`selftest: first outline (distance field) on a 3000×3000 cover: ${first.toFixed(1)}ms (${renderer.lastEffectPasses} effect passes)`);
  await frames(3);
  const effect = findLayer(docStore.get().root, layer.id)?.effects.find((e) => e.kind === "outline");
  const choice = row()?.querySelector(".fx-choice .segmented");
  if (!effect || !effect.enabled || !choice) {
    return fail(`checking Outline should add one and show its controls (effect ${JSON.stringify(effect)}, position control ${!!choice})`);
  }

  // Drags: each step is one evaluation; each whole drag is one undo step.
  const drag = async (label: string, step: (i: number) => void) => {
    const before = docStore.get();
    const times: number[] = [];
    docStore.endGroup();
    for (let i = 0; i <= 30; i++) {
      step(i);
      times.push(await renderer.flush());
    }
    docStore.endGroup();
    const passes = renderer.lastEffectPasses;
    times.sort((a, b) => a - b);
    log(
      `selftest: ${label}, full re-render per step: median ${times[15].toFixed(1)}ms, ` +
        `worst ${times[30].toFixed(1)}ms (${passes} effect passes per step)`,
    );
    const after = docStore.get();
    docStore.undo();
    const oneStep = docStore.get() === before;
    docStore.redo();
    return { passes, oneStep: oneStep && docStore.get() === after };
  };
  const param = (key: string, v: number | string) =>
    docStore.update((d) => updateEffect(d, layer.id, effect.id, {}, { [key]: v }), { group: `fx:${effect.id}:${key}` });

  const t0 = layer.transform;
  const move = await drag("outlined layer move (new distance field per step)", (i) =>
    docStore.update((d) => setTransform(d, layer.id, { ...t0, x: t0.x + i * 3 }), { group: "move" }),
  );
  const width = await drag("outline width drag (1→100 px, band step only)", (i) => param("width", 1 + Math.round((i * 99) / 30)));
  const colour = await drag("outline colour change (no field, no band)", (i) =>
    param("color", `#${(0xff2000 + i * 6).toString(16)}`),
  );
  if (!move.oneStep || !width.oneStep || !colour.oneStep) return fail("each drag should be one undo step");
  if (!(colour.passes < width.passes && width.passes < move.passes)) {
    return fail(`a colour change shouldn't redo the band, nor a width change the field (passes ${colour.passes}, ${width.passes}, ${move.passes})`);
  }

  // Position, through the segmented control: one click, one undo step.
  docStore.update((d) => updateEffect(d, layer.id, effect.id, {}, { width: 24, color: "#ff2050" }));
  const beforeClick = docStore.get();
  const center = [...(row()?.querySelectorAll<HTMLButtonElement>(".fx-choice button") ?? [])].find((b) => b.textContent === "Center");
  if (!center) return fail("no Center button");
  center.click();
  await frames(3);
  const pos = findLayer(docStore.get().root, layer.id)?.effects.find((e) => e.kind === "outline")?.params.position;
  const afterClick = docStore.get();
  docStore.undo();
  const clickOneStep = docStore.get() === beforeClick;
  docStore.redo();
  if (pos !== "center" || !clickOneStep || docStore.get() !== afterClick) {
    return fail(`Center should set the position in one undo step (position ${pos}, one step ${clickOneStep})`);
  }

  const outlined = await renderer.exportRGBA();
  // The outline turns pixels around the text red.
  let red = 0;
  for (let i = 0; i < plain.data.length; i += 4) {
    const d = outlined.data;
    if (d[i] > 200 && d[i + 1] < 90 && d[i + 2] < 120 && !(plain.data[i] > 200 && plain.data[i + 1] < 90)) red++;
  }
  log(`selftest: the outline coloured ${red} pixels`);
  if (red < 20000) return fail("the outline should colour the cover around the text");
  const out = output.replace(/(\.[^./]+)?$/, "-outline$1");
  await writeImage(out, outlined);
  log(`selftest: wrote ${out}`);

  // Project round trip.
  const path = output.replace(/(\.[^./]*)?$/, "-outline.imglab");
  const savedDoc = docStore.get();
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(path))) return fail("couldn't open the project");
  const reopened = await renderer.exportRGBA();
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(savedDoc);
  const kept = (findLayer(docStore.get().root, layer.id) as TextLayer | null)?.effects.find((e) => e.kind === "outline");
  const identical =
    reopened.width === outlined.width &&
    reopened.data.length === outlined.data.length &&
    reopened.data.every((v, i) => v === outlined.data[i]);
  log(
    `selftest: outline project round trip: same document ${sameDoc}, outline kept ${kept?.params.position === "center"}, ` +
      `identical pixels ${identical}`,
  );
  if (!sameDoc || !kept || !identical) return fail("a project save/open should keep the outline and its pixels");
  log("selftest: outline OK");
  return true;
}
