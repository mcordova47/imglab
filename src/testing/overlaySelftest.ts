import { editor } from "../app/editor";
import { transformAt } from "../app/textRaster";
import { addLayer, findLayer, setTextProps, textLayer, type TextStyle } from "../doc/document";
import { updateEffect } from "../doc/effects";
import { docStore } from "../doc/store";
import type { GradientStops } from "../effects/types";
import { log, writeImage } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";

/**
 * Colour and gradient overlays on the current 3000×3000 cover, through the real
 * Effects section: a white text layer gets a colour overlay from its checkbox,
 * which must look exactly like the same text filled with that colour (no fringe
 * at the antialiased edges); then a gradient overlay, whose style buttons are
 * clicked; an angle drag is timed and is one undo step; and a project save/open
 * keeps both with identical pixels. Writes `<name>-overlay.<ext>`.
 */
export async function overlaySteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL overlays: ${msg}`);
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
  const row = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".effects-panel .fx-row")].find((r) => r.textContent?.includes(name));
  const maxDiff = (a: RGBAImage, b: RGBAImage) => {
    let max = 0;
    for (let i = 0; i < a.data.length; i++) max = Math.max(max, Math.abs(a.data[i] - b.data[i]));
    return max;
  };

  const style: TextStyle = {
    text: "overlay",
    fontFamily: "Helvetica",
    fontWeight: 700,
    italic: false,
    fontSize: 300,
    tracking: 0,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "solid", color: "#ffffff" },
  };
  const layer = textLayer(style, 0, 0);
  layer.transform = transformAt(style, { x: 1500, y: 700 }, 0);
  docStore.update((d) => addLayer(d, layer));
  editor.select([layer.id]);
  await frames(3);

  // Colour overlay, from its checkbox.
  const colorBox = row("Colour overlay")?.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (!colorBox) return fail("no Colour overlay row in the Effects section");
  colorBox.click();
  await frames(3);
  const color = findLayer(docStore.get().root, layer.id)?.effects.find((e) => e.kind === "color-overlay");
  if (!color?.enabled) return fail("checking Colour overlay should add one");
  docStore.update((d) => updateEffect(d, layer.id, color.id, {}, { color: "#e01020" }));
  await renderer.flush();
  const overlaid = await renderer.exportRGBA();
  // The same text filled red, without the overlay.
  const before = docStore.get();
  docStore.update((d) =>
    setTextProps(updateEffect(d, layer.id, color.id, { enabled: false }), layer.id, { fill: { kind: "solid", color: "#e01020" } }),
  );
  await frames(3);
  await renderer.flush();
  const filled = await renderer.exportRGBA();
  docStore.undo();
  if (docStore.get() !== before) return fail("undo should restore the overlay");
  const fringe = maxDiff(overlaid, filled);
  log(`selftest: colour overlay on white text vs red text: max difference ${fringe}/255`);
  if (fringe > 2) return fail("a colour overlay should follow the text's antialiased edges exactly");

  // Gradient overlay, from its checkbox; its controls show.
  const gradientRow = row("Gradient overlay");
  gradientRow?.querySelector<HTMLInputElement>("input[type=checkbox]")?.click();
  await frames(3);
  const gradient = findLayer(docStore.get().root, layer.id)?.effects.find((e) => e.kind === "gradient-overlay");
  const controls = gradientRow?.querySelector(".fx-gradient") && gradientRow.querySelector(".fx-choice");
  if (!gradient?.enabled || !controls) return fail(`checking Gradient overlay should add one and show its controls`);
  const stops: GradientStops = { from: "#ffd23f", fromOpacity: 1, to: "#c0103a", toOpacity: 0.6 };
  docStore.update((d) => updateEffect(d, layer.id, gradient.id, {}, { gradient: stops }));
  // The style buttons.
  const click = async (label: string) => {
    const b = [...(row("Gradient overlay")?.querySelectorAll<HTMLButtonElement>(".fx-choice button") ?? [])].find(
      (x) => x.textContent === label,
    );
    b?.click();
    await frames(2);
    return findLayer(docStore.get().root, layer.id)?.effects.find((e) => e.id === gradient.id)?.params.style;
  };
  if ((await click("Radial")) !== "radial" || (await click("Linear")) !== "linear") {
    return fail("the Linear/Radial buttons should set the gradient's style");
  }

  // An angle drag: each step is one evaluation (no new shape), and one undo step in all.
  {
    const before = docStore.get();
    const times: number[] = [];
    docStore.endGroup();
    for (let i = 0; i <= 30; i++) {
      docStore.update((d) => updateEffect(d, layer.id, gradient.id, {}, { angle: i * 6 }), { group: `fx:${gradient.id}:angle` });
      times.push(await renderer.flush());
    }
    docStore.endGroup();
    const passes = renderer.lastEffectPasses;
    times.sort((a, b) => a - b);
    log(
      `selftest: gradient angle drag (0→180°) on a 3000×3000 cover, full re-render per step: ` +
        `median ${times[15].toFixed(1)}ms, worst ${times[30].toFixed(1)}ms (${passes} effect passes per step)`,
    );
    const after = docStore.get();
    docStore.undo();
    const oneStep = docStore.get() === before;
    docStore.redo();
    if (!oneStep || docStore.get() !== after) return fail("an angle drag should be one undo step");
  }
  // Colour overlay at 40% over the gradient, at 30°.
  docStore.update((d) =>
    updateEffect(updateEffect(d, layer.id, color.id, { opacity: 0.4 }), layer.id, gradient.id, {}, { angle: 30 }),
  );
  const both = await renderer.exportRGBA();
  const out = output.replace(/(\.[^./]+)?$/, "-overlay$1");
  await writeImage(out, both);
  log(`selftest: wrote ${out}`);

  // Project round trip.
  const path = output.replace(/(\.[^./]*)?$/, "-overlay.imglab");
  const savedDoc = docStore.get();
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(path))) return fail("couldn't open the project");
  const reopened = await renderer.exportRGBA();
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(savedDoc);
  const kinds = findLayer(docStore.get().root, layer.id)?.effects.map((e) => e.kind) ?? [];
  const kept = kinds.includes("color-overlay") && kinds.includes("gradient-overlay");
  const identical = reopened.width === both.width && reopened.data.length === both.data.length && maxDiff(reopened, both) === 0;
  log(`selftest: overlays project round trip: same document ${sameDoc}, overlays kept ${kept}, identical pixels ${identical}`);
  if (!sameDoc || !kept || !identical) return fail("a project save/open should keep the overlays and their pixels");
  log("selftest: overlays OK");
  return true;
}
