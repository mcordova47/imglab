import { editor } from "../app/editor";
import { SECTIONS_STORAGE_KEY, sectionChoices } from "../app/adjustmentSections";
import type { Layer } from "../doc/document";
import { docStore } from "../doc/store";
import { log, writeImage } from "../io/files";
import type { Renderer } from "../render/Renderer";

/**
 * Levels, threshold and the collapsible adjustment sections on the 3000×3000 cover,
 * through the real Adjustments panel: sections start closed while untouched and
 * open with a click (remembered); the levels histogram shows; dragging the black
 * point and the threshold sliders is timed per step, is one undo step each, and
 * never recounts the histogram; the header's reset is one undo step. Restores the
 * user's remembered sections afterwards. Writes `<name>-levels.<ext>`.
 */
export async function levelsSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const savedChoices = localStorage.getItem(SECTIONS_STORAGE_KEY);
  try {
    return await steps(renderer, input, output);
  } finally {
    if (savedChoices === null) localStorage.removeItem(SECTIONS_STORAGE_KEY);
    else localStorage.setItem(SECTIONS_STORAGE_KEY, savedChoices);
    sectionChoices.set(JSON.parse(savedChoices ?? "{}"));
  }
}

async function steps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL levels: ${msg}`);
    return false;
  };
  const frame = () =>
    new Promise((r) => {
      requestAnimationFrame(() => r(null));
      setTimeout(() => r(null), 100);
    });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (ok: () => boolean, ms = 3000) => {
    const end = performance.now() + ms;
    while (!ok() && performance.now() < end) await wait(20);
    return ok();
  };
  const stats = (times: number[]) => {
    const s = [...times].sort((a, b) => a - b);
    return `median ${s[Math.floor(s.length / 2)].toFixed(1)}ms, worst ${s[s.length - 1].toFixed(1)}ms`;
  };

  sectionChoices.set({}); // start from the defaults: untouched sections closed
  await editor.openPath(input);
  const { width, height } = docStore.get().canvas!;
  if (width !== 3000 || height !== 3000) log(`selftest: levels steps on a ${width}×${height} image (expected 3000×3000)`);
  await frame();
  await frame();

  const photo = () => docStore.get().root.children[0] as Layer;
  const op = (id: string) => photo().ops.find((o) => o.opId === id)!;
  const section = (id: string) => document.querySelector<HTMLElement>(`.adjustments .op[data-op="${id}"]`);
  const isOpen = (id: string) => !!section(id)?.classList.contains("open") && !!section(id)?.querySelector(".op-body");
  const slider = (id: string, label: string) =>
    [...(section(id)?.querySelectorAll<HTMLLabelElement>(".param") ?? [])]
      .find((l) => l.querySelector(".param-label")?.textContent === label)
      ?.querySelector<HTMLInputElement>("input[type=range]") ?? null;

  // 1. Untouched adjustments start closed; every one has a header.
  const headers = document.querySelectorAll(".adjustments .op .op-header").length;
  const openAtStart = [...document.querySelectorAll(".adjustments .op.open")].map((s) => (s as HTMLElement).dataset.op);
  log(`selftest: levels: ${headers} adjustment headers, open at start: [${openAtStart.join(", ")}]`);
  if (headers !== photo().ops.length) return fail(`expected ${photo().ops.length} headers, found ${headers}`);
  if (openAtStart.length) return fail("untouched adjustments should start closed");

  // 2. Clicking the header opens it and remembers that.
  section("levels")!.querySelector<HTMLElement>(".op-twisty")!.click();
  await frame();
  const stored = JSON.parse(localStorage.getItem(SECTIONS_STORAGE_KEY) ?? "{}");
  if (!isOpen("levels") || stored.levels !== true) {
    return fail(`clicking Levels should open it and remember it (open ${isOpen("levels")}, stored ${JSON.stringify(stored)})`);
  }

  // 3. The histogram of the photo shows, and is cheap to count.
  if (!(await until(() => !!section("levels")?.querySelector(".op-histogram-bars")))) {
    return fail("the levels histogram didn't appear");
  }
  const counts: number[] = [];
  let bins: Uint32Array | null = null;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    bins = await renderer.histogram(photo().id, op("levels").uid);
    counts.push(performance.now() - t0);
  }
  const total = bins ? bins.reduce((a, b) => a + b, 0) : 0;
  log(`selftest: levels: histogram of ${total} samples, count + readback ${stats(counts)}`);
  if (total !== Math.min(width, 1024) * Math.min(height, 1024)) return fail(`histogram counted ${total} samples`);

  // Count how often the panel asks for each op's histogram from here on.
  const asked: Record<string, number> = {};
  const counted = (id: string) => asked[op(id).uid] ?? 0;
  const histogram = renderer.histogram.bind(renderer);
  renderer.histogram = (layerId, opUid) => {
    asked[opUid] = (asked[opUid] ?? 0) + 1;
    return histogram(layerId, opUid);
  };

  // 4. Drag a slider through the real input, as a pointer would: press, 31 value
  // changes, release. Each step is timed from the input event to the GPU finishing.
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const drag = async (input: HTMLInputElement, values: number[]) => {
    const times: number[] = [];
    input.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    for (const v of values) {
      const t0 = performance.now();
      setValue.call(input, String(v));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await renderer.flush();
      times.push(performance.now() - t0);
    }
    window.dispatchEvent(new PointerEvent("pointerup"));
    return times;
  };
  const steps31 = (from: number, to: number) => Array.from({ length: 31 }, (_, i) => Math.round(from + ((to - from) * i) / 30));

  const beforeLevels = docStore.get();
  const black = slider("levels", "Black point");
  if (!black) return fail("no Black point slider");
  const levelTimes = await drag(black, steps31(0, 60));
  const afterLevels = docStore.get();
  log(`selftest: levels: black point drag 0→60 through the panel, per step: ${stats(levelTimes)}`);
  if (op("levels").params.in_black !== 60) return fail(`black point is ${op("levels").params.in_black} after the drag`);
  docStore.undo();
  const levelsUndone = docStore.get() === beforeLevels;
  docStore.redo();
  if (!levelsUndone || docStore.get() !== afterLevels) return fail("the levels drag should be one undo step");

  // 5. Threshold: open it, drag the level, one undo step.
  section("threshold")!.querySelector<HTMLElement>(".op-header")!.click();
  await frame();
  const level = slider("threshold", "Threshold");
  if (!isOpen("threshold") || !level) return fail("clicking Threshold's header should open it");
  const beforeThreshold = docStore.get();
  const thresholdTimes = await drag(level, steps31(100, 160));
  log(`selftest: levels: threshold drag 100→160 through the panel, per step: ${stats(thresholdTimes)}`);
  const softTimes = await drag(slider("threshold", "Softness")!, Array.from({ length: 31 }, (_, i) => i * 0.5));
  log(`selftest: levels: threshold softness drag 0→15, per step: ${stats(softTimes)}`);
  const afterThreshold = docStore.get();
  docStore.undo();
  docStore.undo();
  const thresholdUndone = docStore.get() === beforeThreshold;
  docStore.redo();
  docStore.redo();
  if (!thresholdUndone || docStore.get() !== afterThreshold) return fail("each threshold drag should be one undo step");

  // Opening threshold counted its histogram once; neither drag changes what its
  // own op receives, so neither recounted its histogram.
  await wait(400);
  log(
    `selftest: levels: histograms counted since the levels drag began: levels ${counted("levels")}, ` +
      `threshold ${counted("threshold")} (1 on opening)`,
  );
  if (counted("levels") !== 0 || counted("threshold") !== 1) {
    return fail("dragging an op's own sliders shouldn't recount its histogram");
  }

  const t0 = performance.now();
  const image = await renderer.exportRGBA();
  const out = output.replace(/(\.[^./]+)?$/, "-levels$1");
  await writeImage(out, image);
  log(`selftest: levels: exported black point 60 + threshold 160 (softness 15) in ${(performance.now() - t0).toFixed(0)}ms → ${out}`);

  // A change before levels (exposure) recounts it once, after the drag settles.
  section("exposure")!.querySelector<HTMLElement>(".op-header")!.click();
  await frame();
  const exposure = section("exposure")?.querySelector<HTMLInputElement>("input[type=range]");
  if (!exposure) return fail("no exposure slider");
  const exposureTimes = await drag(exposure, Array.from({ length: 31 }, (_, i) => i / 10));
  const during = counted("levels") + counted("threshold") - 1;
  await until(() => counted("levels") > 0 && counted("threshold") > 1, 1500);
  await wait(300);
  const after = counted("levels") + counted("threshold") - 1;
  log(
    `selftest: levels: exposure drag (0→3 stops) with two histograms showing, per step: ${stats(exposureTimes)}; ` +
      `histograms counted during it ${during}, after it settled ${after}`,
  );
  if (during !== 0 || after !== 2) return fail("an earlier op's drag should recount each histogram once, after it ends");
  renderer.histogram = histogram;

  // 6. The header's reset puts levels back as one undo step.
  const beforeReset = docStore.get();
  section("levels")!.querySelector<HTMLButtonElement>(".op-reset")!.click();
  await frame();
  const reset = op("levels");
  const atDefaults = reset.params.in_black === 0 && reset.params.in_white === 255;
  docStore.undo();
  const resetUndone = docStore.get() === beforeReset;
  log(`selftest: levels: header reset → defaults ${atDefaults}, one undo step ${resetUndone}, still open ${isOpen("levels")}`);
  if (!atDefaults || !resetUndone) return fail("the header's reset should restore the defaults as one undo step");

  // 7. Collapsing is remembered too, and a changed adjustment the user hasn't
  // chosen for opens by itself.
  section("levels")!.querySelector<HTMLElement>(".op-header")!.click();
  await frame();
  const collapsed = JSON.parse(localStorage.getItem(SECTIONS_STORAGE_KEY) ?? "{}");
  const shutBody = !isOpen("levels") && !section("levels")!.querySelector("input");
  const changedDot = !!section("levels")!.querySelector(".op-changed");
  sectionChoices.set({});
  editor.select([]); // the whole image, then the photo again: a fresh panel
  await frame();
  editor.select([photo().id]);
  await frame();
  const openByChange = isOpen("levels") && isOpen("threshold") && isOpen("exposure") && !isOpen("curves");
  log(
    `selftest: levels: collapsed (stored ${JSON.stringify(collapsed)}, controls hidden ${shutBody}, changed dot ${changedDot}); ` +
      `with no choices, changed sections open by themselves: ${openByChange}`,
  );
  if (collapsed.levels !== false || !shutBody || !changedDot) return fail("collapsing should hide the controls and be remembered");
  if (!openByChange) return fail("changed adjustments should open by default, untouched ones stay closed");
  return true;
}
