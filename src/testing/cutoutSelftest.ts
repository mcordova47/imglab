import { SECTIONS_STORAGE_KEY, sectionChoices } from "../app/adjustmentSections";
import { colorPick } from "../app/colors";
import { cutoutBusy, removeBackground } from "../app/cutout";
import { editor } from "../app/editor";
import { sourceFiles } from "../app/sources";
import { runCommand } from "../commands/registry";
import { findLayer, type Document, type ImageLayer } from "../doc/document";
import { appendPaintOp, strokeOp } from "../doc/paint";
import { docStore } from "../doc/store";
import { fileName, log, writeImage } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";
import { getTool } from "../tools/registry";

/** Bundled with macOS: a photo with a clear subject, for when the self-test's photo has none. */
const SUBJECT_SAMPLE = "/Library/User Pictures/Animals/Parrot.heic";

const frame = () =>
  new Promise((r) => {
    requestAnimationFrame(() => r(null));
    setTimeout(() => r(null), 100);
  });
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await frame();
};

/** Wait for a running cutout to finish. */
async function settled() {
  await frame();
  while (cutoutBusy.get()) await frame();
}

/** Type into a React-controlled input. */
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const alphaAt = (img: RGBAImage, x: number, y: number) => img.data[(Math.floor(y) * img.width + Math.floor(x)) * 4 + 3];

/**
 * Remove background, through the real button and command: on the self-test's
 * photo (a landscape usually has no subject: the message must say so and nothing
 * changes), then on a photo with a subject (the photo itself if it has one, else
 * macOS's bundled parrot). The mask must hide the background (alpha ~0 in a
 * corner) and keep the subject (~255 at its centre), be one undo step, take a
 * brush stroke on top, also work from decoded pixels (no file), and survive a
 * project round trip. Then colour to alpha through the Adjustments panel, with
 * the colour picked by its pipette. Writes `<name>-cutout.png` and `<name>-color-to-alpha.png`.
 */
export async function cutoutSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL cutout: ${msg}`);
    return false;
  };
  const button = () => document.querySelector<HTMLButtonElement>(".layer-props .remove-background");

  // 1. The self-test's photo, through the Mask line's button.
  await editor.openPath(input);
  await frames(2);
  if (!button()) return fail("no “Remove background” button for the selected image layer");
  const before = docStore.get();
  let t0 = performance.now();
  button()!.click();
  await frame();
  const spinning = !!document.querySelector(".remove-background .spinner") || !cutoutBusy.get();
  await settled();
  const firstMs = performance.now() - t0;
  const photo = docStore.get().root.children[0] as ImageLayer;
  let subjectPath = input;
  if (!photo.mask) {
    const status = editor.status.get();
    log(`selftest: cutout on ${fileName(input)}: ${status} (${firstMs.toFixed(0)}ms)`);
    if (!/No subject found/.test(status) || docStore.get() !== before) {
      return fail("with no subject, the status should say so and the document stay unchanged");
    }
    subjectPath = SUBJECT_SAMPLE;
    await editor.openPath(subjectPath);
    await frames(2);
  } else {
    docStore.undo();
  }
  if (!spinning) return fail("the button should show a spinner while it runs");

  // 2. A photo with a subject, through the command.
  const subject = docStore.get().root.children[0] as ImageLayer;
  const { width, height } = docStore.get().canvas!;
  const plain = docStore.get();
  t0 = performance.now();
  runCommand("layer.remove-background");
  await settled();
  const cutMs = performance.now() - t0;
  const masked = findLayer(docStore.get().root, subject.id);
  if (!masked?.mask || masked.mask.base !== "hide" || masked.mask.ops[0]?.type !== "raster") {
    return fail(`no cutout mask on ${fileName(subjectPath)} (status: ${editor.status.get()})`);
  }
  await renderer.flush();
  const cut = await renderer.exportRGBA();
  const corner = alphaAt(cut, 2, 2);
  const centre = alphaAt(cut, width / 2, height / 2);
  log(
    `selftest: cutout of ${fileName(subjectPath)} (${width}×${height}) via the command in ${cutMs.toFixed(0)}ms: ` +
      `alpha at a corner ${corner}, at the centre ${centre}`,
  );
  if (corner > 10 || centre < 245) return fail("the mask should hide the background and keep the subject");
  const out = output.replace(/(\.[^./]+)?$/, "-cutout.png");
  await writeImage(out, cut);
  log(`selftest: wrote ${out}`);

  // One undo step.
  const withCutout = docStore.get();
  docStore.undo();
  const undone = docStore.get() === plain;
  docStore.redo();
  if (!undone || docStore.get() !== withCutout) return fail("the cutout should be exactly one undo step");

  // Still editable: a brush stroke on the mask goes on top of the cutout.
  docStore.update((d) =>
    appendPaintOp(
      d,
      { layerId: subject.id, mask: true },
      strokeOp({ color: "#000000", size: 40 }, width / 2, height / 2),
    ),
  );
  await renderer.flush();
  const stroked = await renderer.exportRGBA();
  const hidden = alphaAt(stroked, width / 2, height / 2);
  docStore.undo();
  if (hidden > 10) return fail(`a black stroke on the mask should hide the subject there (alpha ${hidden})`);

  // From decoded pixels (a source without a file): the same mask, near enough.
  const file = sourceFiles.get(subject.source.id)!;
  sourceFiles.delete(subject.source.id);
  t0 = performance.now();
  const fromPixels = await removeBackground(subject.id);
  const pixelsMs = performance.now() - t0;
  sourceFiles.set(subject.source.id, file);
  await renderer.flush();
  const viaPixels = await renderer.exportRGBA();
  log(
    `selftest: cutout from decoded pixels in ${pixelsMs.toFixed(0)}ms: corner ${alphaAt(viaPixels, 2, 2)}, ` +
      `centre ${alphaAt(viaPixels, width / 2, height / 2)}`,
  );
  docStore.undo();
  if (!fromPixels || alphaAt(viaPixels, 2, 2) > 10 || alphaAt(viaPixels, width / 2, height / 2) < 245) {
    return fail("the cutout should also work from decoded pixels");
  }
  if (docStore.get() !== withCutout) return fail("undo after the pixel cutout should go back to the first cutout");

  // Project round trip: the mask's pixels are saved with it.
  const path = output.replace(/(\.[^./]*)?$/, "-cutout.imglab");
  const saved: Document = docStore.get();
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(path))) return fail("couldn't open the project");
  const reopened = await renderer.exportRGBA();
  const sameDoc = JSON.stringify(docStore.get()) === JSON.stringify(saved);
  const identical = reopened.data.every((v, i) => v === cut.data[i]);
  log(`selftest: cutout project round trip: same document ${sameDoc}, identical pixels ${identical}`);
  if (!sameDoc || !identical) return fail("a project save/open should keep the cutout");
  log("selftest: cutout OK");

  return colorToAlphaSteps(renderer, input, output);
}

/**
 * Colour to alpha through the Adjustments panel: its section starts closed and
 * untouched; open it, pick a colour off the photo with the op's pipette (the
 * section now counts as changed), raise the opacity threshold with its slider, and
 * check the picked spot went transparent, in one undo step per change. The
 * section header's reset puts everything back in one step.
 */
async function colorToAlphaSteps(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const savedChoices = localStorage.getItem(SECTIONS_STORAGE_KEY);
  try {
    return await colorToAlpha(renderer, input, output);
  } finally {
    if (savedChoices === null) localStorage.removeItem(SECTIONS_STORAGE_KEY);
    else localStorage.setItem(SECTIONS_STORAGE_KEY, savedChoices);
    sectionChoices.set(JSON.parse(savedChoices ?? "{}"));
  }
}

async function colorToAlpha(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL colour to alpha: ${msg}`);
    return false;
  };
  await editor.openPath(input);
  sectionChoices.set({}); // start from the defaults: untouched sections closed
  await frames(2);
  const section = document.querySelector<HTMLElement>('.adjustments .op[data-op="color-to-alpha"]');
  if (!section) return fail("no Colour to Alpha section in the Adjustments panel");
  if (!section.classList.contains("closed") || section.querySelector(".op-changed")) {
    return fail("an untouched Colour to Alpha (both thresholds 0) should be closed and not marked changed");
  }
  section.querySelector<HTMLElement>(".op-header")!.click();
  await frames(2);
  const pipette = section.querySelector<HTMLButtonElement>(".param-color .pipette");
  const swatch = section.querySelector<HTMLInputElement>(".param-color input[type=color]");
  if (!pipette || !swatch) return fail("no colour swatch and pipette");

  // The pipette switches to the eyedropper; a click on the canvas sets the op's colour and goes back.
  editor.activeTool.set("hand");
  pipette.click();
  await frames(2);
  if (editor.activeTool.get() !== "eyedropper" || !colorPick.get()) return fail("the pipette should start a pick");
  const wrap = document.querySelector(".canvas-wrap")!.getBoundingClientRect();
  const at = { clientX: wrap.left + wrap.width * 0.5, clientY: wrap.top + wrap.height * 0.3 };
  const ev = (type: string) => new PointerEvent(type, { ...at, button: 0 });
  getTool("eyedropper")!.onPointerDown?.(ev("pointerdown"))?.up?.(ev("pointerup"));
  for (let i = 0; i < 40 && colorPick.get(); i++) await frame();
  await frames(2);
  const op = () => (docStore.get().root.children[0] as ImageLayer).ops.find((o) => o.opId === "color-to-alpha")!;
  const picked = op().params.color as string;
  const p = editor.clientToCanvas(at.clientX, at.clientY);
  const under = await renderer.readPixel(p.x, p.y);
  const want =
    "#" +
    under!
      .slice(0, 3)
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
  log(
    `selftest: colour to alpha pipette picked ${picked} (pixel ${want}), back to ${editor.activeTool.get()}, swatch ${swatch.value}`,
  );
  if (picked !== want || editor.activeTool.get() !== "hand" || swatch.value !== picked) {
    return fail("the pipette should set the op's colour to the pixel and go back to the previous tool");
  }

  if (!section.querySelector(".op-changed")) return fail("a picked (non-default) colour should mark the section changed");

  // The opacity threshold slider, dragged as one undo step, then a little transparency threshold.
  const sliderFor = (label: string) =>
    [...section.querySelectorAll<HTMLLabelElement>("label.param")]
      .find((l) => l.querySelector(".param-label")?.textContent === label)
      ?.querySelector<HTMLInputElement>("input[type=range]");
  const slider = sliderFor("Opacity threshold");
  const tolerance = sliderFor("Transparency threshold");
  if (!slider || !tolerance) return fail("no threshold sliders");
  const beforeDrag = docStore.get();
  const times: number[] = [];
  slider.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  for (let v = 2; v <= 30; v += 2) {
    typeInto(slider, String(v));
    times.push(await renderer.flush());
  }
  window.dispatchEvent(new PointerEvent("pointerup"));
  const afterDrag = docStore.get();
  tolerance.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  typeInto(tolerance, "3");
  window.dispatchEvent(new PointerEvent("pointerup"));
  times.sort((a, b) => a - b);
  const image = await renderer.exportRGBA();
  const q = { x: Math.floor(p.x), y: Math.floor(p.y) };
  const alpha = image.data[(q.y * image.width + q.x) * 4 + 3];
  let clear = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] < 8) clear++;
  log(
    `selftest: colour to alpha at thresholds ${op().params.opacity} / ${op().params.transparency}: picked spot alpha ${alpha}, ` +
      `${((100 * clear) / (image.width * image.height)).toFixed(1)}% of pixels clear; ` +
      `slider drag per step median ${times[Math.floor(times.length / 2)].toFixed(1)}ms, worst ${times[times.length - 1].toFixed(1)}ms`,
  );
  if (op().params.opacity !== 30 || alpha > 3 || !clear) return fail("the picked colour should go transparent");
  const out = output.replace(/(\.[^./]+)?$/, "-color-to-alpha.png");
  await writeImage(out, image);
  log(`selftest: wrote ${out}`);
  docStore.undo();
  const undoneTolerance = docStore.get() === afterDrag;
  docStore.undo();
  if (!undoneTolerance || docStore.get() !== beforeDrag) return fail("one undo should undo each slider's whole drag");

  // The header's reset: every param back to its default (white, both thresholds 0), one undo step.
  section.querySelector<HTMLButtonElement>(".op-reset")!.click();
  await frames(2);
  const reset = op().params;
  const resetOk = reset.color === "#ffffff" && reset.opacity === 0 && reset.transparency === 0 && !section.querySelector(".op-changed");
  docStore.undo();
  if (!resetOk || docStore.get() !== beforeDrag) return fail("the section's reset should restore the defaults in one undo step");
  log("selftest: colour to alpha OK");
  return true;
}
