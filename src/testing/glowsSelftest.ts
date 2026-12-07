import { editor } from "../app/editor";
import { findLayer, type Layer } from "../doc/document";
import { updateEffect } from "../doc/effects";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";

/**
 * Outer glow, inner shadow and inner glow, after `effectsSteps` (whose project, a
 * 3000×3000 cover with shadowed text, is still open): each is switched on through
 * the Effects section, so the text ends with all four effects; the inner glow's
 * Source switch works; a size drag of each is timed and is one undo step; and a
 * project save/open keeps them all with identical pixels. Writes
 * `<name>-glows.<ext>` (and `<name>-glows.imglab`).
 */
export async function glowsSteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL glows: ${msg}`);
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

  const find = (l: Layer): Layer | null =>
    l.kind === "text" && l.effects.some((e) => e.kind === "drop-shadow")
      ? l
      : l.kind === "group"
        ? l.children.reduce<Layer | null>((hit, c) => hit ?? find(c), null)
        : null;
  const text = find(docStore.get().root);
  if (!text) return fail("no shadowed text layer left by the effects steps");
  const layerId = text.id;
  const effects = () => findLayer(docStore.get().root, layerId)!.effects;
  await renderer.flush();
  const before = await renderer.exportRGBA();

  editor.select([layerId]);
  await frames(3);
  const rows = () => [...document.querySelectorAll<HTMLElement>(".effects-panel .fx-row")];
  const names = rows().map((r) => r.querySelector(".fx-toggle span")?.textContent ?? "");
  const expected = ["Drop shadow", "Inner shadow", "Outer glow", "Inner glow"];
  if (expected.some((n, i) => names[i] !== n)) return fail(`the Effects section lists ${names.join(", ")}`);

  // Each through its checkbox.
  const kinds = { "Inner shadow": "inner-shadow", "Outer glow": "outer-glow", "Inner glow": "inner-glow" };
  for (const [name, kind] of Object.entries(kinds)) {
    const box = rows()
      .find((r) => r.textContent?.includes(name))
      ?.querySelector<HTMLInputElement>("input[type=checkbox]");
    if (!box) return fail(`no ${name} row`);
    box.click();
    await frames(3);
    if (!effects().some((e) => e.kind === kind && e.enabled)) return fail(`checking ${name} should add one`);
  }

  // The inner glow's Source: a click on Center is one undo step.
  const glowRow = rows().find((r) => r.textContent?.includes("Inner glow"));
  const center = [...(glowRow?.querySelectorAll<HTMLButtonElement>(".fx-choice button") ?? [])].find(
    (b) => b.textContent === "Center",
  );
  if (!center) return fail("no Source control on the inner glow");
  const preCenter = docStore.get();
  center.click();
  await frames(2);
  const source = () => effects().find((e) => e.kind === "inner-glow")!.params.source;
  if (source() !== "center") return fail(`Center should set the source (got ${source()})`);
  docStore.undo();
  if (docStore.get() !== preCenter || source() !== "edge") return fail("undo should bring back Edge in one step");

  // Size drags: each step re-blurs; each whole drag is one undo step.
  const drag = async (kind: string, label: string, value: (i: number) => number) => {
    const id = effects().find((e) => e.kind === kind)!.id;
    const start = docStore.get();
    const times: number[] = [];
    docStore.endGroup();
    for (let i = 0; i <= 30; i++) {
      docStore.update((d) => updateEffect(d, layerId, id, {}, { size: value(i) }), { group: `fx:${id}:size` });
      times.push(await renderer.flush());
    }
    docStore.endGroup();
    const passes = renderer.lastEffectPasses;
    times.sort((a, b) => a - b);
    log(
      `selftest: ${label} with all four effects on, full re-render per step: median ${times[15].toFixed(1)}ms, ` +
        `worst ${times[30].toFixed(1)}ms (${passes} effect passes per step)`,
    );
    const end = docStore.get();
    docStore.undo();
    const oneStep = docStore.get() === start;
    docStore.redo();
    return oneStep && docStore.get() === end;
  };
  if (!(await drag("outer-glow", "outer glow size drag (0→150 px)", (i) => i * 5))) return fail("an outer glow size drag should be one undo step");
  if (!(await drag("inner-shadow", "inner shadow size drag (0→60 px)", (i) => i * 2))) return fail("an inner shadow size drag should be one undo step");
  if (!(await drag("inner-glow", "inner glow size drag (0→90 px)", (i) => i * 3))) return fail("an inner glow size drag should be one undo step");

  // Settings that show on white text over a photo.
  const idOf = (kind: string) => effects().find((e) => e.kind === kind)!.id;
  docStore.update((d) => updateEffect(d, layerId, idOf("outer-glow"), { opacity: 1 }, { size: 60, spread: 10 }));
  docStore.update((d) => updateEffect(d, layerId, idOf("inner-shadow"), { opacity: 0.8 }, { size: 20, distance: 18 }));
  docStore.update((d) => updateEffect(d, layerId, idOf("inner-glow"), { blend: "normal", opacity: 0.9 }, { size: 40, color: "#ff6a00" }));
  const glowed = await renderer.exportRGBA();
  let changed = 0;
  for (let i = 0; i < before.data.length; i += 4) if (Math.abs(glowed.data[i + 2] - before.data[i + 2]) > 8) changed++;
  log(`selftest: the glows and inner shadow changed ${changed} pixels`);
  if (changed < 10000) return fail("the effects should visibly change the text and around it");
  const out = output.replace(/(\.[^./]+)?$/, "-glows$1");
  await writeImage(out, glowed);
  log(`selftest: wrote ${out}`);

  // Project round trip.
  const path = output.replace(/(\.[^./]*)?$/, "-glows.imglab");
  const saved = docStore.get();
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(path))) return fail("couldn't open the project");
  const reopened = await renderer.exportRGBA();
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(saved);
  const kept = findLayer(docStore.get().root, layerId)?.effects.map((e) => e.kind).sort().join(", ");
  const identical =
    reopened.width === glowed.width &&
    reopened.data.length === glowed.data.length &&
    reopened.data.every((v, i) => v === glowed.data[i]);
  log(`selftest: glows project round trip: same document ${sameDoc}, effects kept: ${kept}, identical pixels ${identical}`);
  if (!sameDoc || kept !== "drop-shadow, inner-glow, inner-shadow, outer-glow" || !identical) {
    return fail("a project save/open should keep all four effects and their pixels");
  }
  log("selftest: glows OK");
  return true;
}
