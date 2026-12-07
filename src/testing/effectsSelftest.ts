import { editor } from "../app/editor";
import { transformAt } from "../app/textRaster";
import { addLayer, findLayer, textLayer, type TextStyle } from "../doc/document";
import { updateEffect } from "../doc/effects";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";

/**
 * Layer effects on the current 3000×3000 cover, through the real UI: a text layer
 * gets a drop shadow from the Effects section's checkbox; dragging the shadow's
 * size (re-blurs) and distance (doesn't) is timed and is one undo step each; and a
 * project save/open keeps the effect with identical pixels. Writes the result as
 * `<name>-shadow.<ext>` (and `<name>-shadow.imglab`).
 */
export async function effectsSteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL effects: ${msg}`);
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
    text: "dova",
    fontFamily: "Helvetica",
    fontWeight: 700,
    italic: false,
    fontSize: 360,
    tracking: 100,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "solid", color: "#ffffff" },
  };
  const layer = textLayer(style, 0, 0);
  layer.transform = transformAt(style, { x: 1500, y: 1650 }, 0);
  docStore.update((d) => addLayer(d, layer));
  await renderer.flush();
  if (renderer.lastEffectPasses !== 0) return fail(`${renderer.lastEffectPasses} effect passes before any effect`);
  const plain = await renderer.exportRGBA();

  // The Effects section, as a click on its checkbox.
  editor.select([layer.id]);
  await frames(3);
  const row = [...document.querySelectorAll<HTMLElement>(".effects-panel .fx-row")].find((r) =>
    r.textContent?.includes("Drop shadow"),
  );
  const box = row?.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (!box) return fail("no Drop shadow row in the Effects section");
  box.click();
  await frames(3);
  const effect = findLayer(docStore.get().root, layer.id)?.effects[0];
  const controls = !!document.querySelector(".effects-panel .fx-controls input[type=range]");
  if (!effect || effect.kind !== "drop-shadow" || !effect.enabled || !controls) {
    return fail(`checking Drop shadow should add one and show its controls (effect ${JSON.stringify(effect)}, controls ${controls})`);
  }

  // Drags: each step is one evaluation; each whole drag is one undo step.
  const drag = async (label: string, key: string, value: (i: number) => number) => {
    const before = docStore.get();
    const times: number[] = [];
    docStore.endGroup();
    for (let i = 0; i <= 30; i++) {
      docStore.update((d) => updateEffect(d, layer.id, effect.id, {}, { [key]: value(i) }), {
        group: `fx:${effect.id}:${key}`,
      });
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
    return oneStep && docStore.get() === after;
  };
  if (!(await drag("shadow size drag (0→150 px) on a 3000×3000 cover", "size", (i) => i * 5))) {
    return fail("a size drag should be one undo step");
  }
  if (!(await drag("shadow distance drag (0→60 px, no re-blur)", "distance", (i) => i * 2))) {
    return fail("a distance drag should be one undo step");
  }
  docStore.update((d) => updateEffect(d, layer.id, effect.id, { opacity: 0.7 }, { size: 40, distance: 30 }));
  const shadowed = await renderer.exportRGBA();
  // The shadow darkens pixels below and to the right of the text, outside it.
  let darker = 0;
  for (let i = 0; i < plain.data.length; i += 4) if (shadowed.data[i] + 8 < plain.data[i]) darker++;
  log(`selftest: the shadow darkened ${darker} pixels`);
  if (darker < 10000) return fail("the shadow should darken the cover around the text");
  const out = output.replace(/(\.[^./]+)?$/, "-shadow$1");
  await writeImage(out, shadowed);
  log(`selftest: wrote ${out}`);

  // Project round trip.
  const path = output.replace(/(\.[^./]*)?$/, "-shadow.imglab");
  const savedDoc = docStore.get();
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(path))) return fail("couldn't open the project");
  const reopened = await renderer.exportRGBA();
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(savedDoc);
  const kept = findLayer(docStore.get().root, layer.id)?.effects[0];
  const identical =
    reopened.width === shadowed.width &&
    reopened.data.length === shadowed.data.length &&
    reopened.data.every((v, i) => v === shadowed.data[i]);
  log(
    `selftest: effects project round trip: same document ${sameDoc}, shadow kept ${kept?.kind === "drop-shadow"}, ` +
      `identical pixels ${identical}`,
  );
  if (!sameDoc || !kept || !identical) return fail("a project save/open should keep the effect and its pixels");
  log("selftest: effects OK");
  return true;
}
