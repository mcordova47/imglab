import { invoke } from "@tauri-apps/api/core";
import { unzipSync } from "fflate";
import { editor } from "../app/editor";
import { canvasFontsSettled, canvasFontStatus, cssFontFamily, installedFamily, loadFontFamilies, removeFontFamily } from "../app/fonts";
import { catalog, catalogError, loadCatalog, openFamily, type OpenFont } from "../app/openFonts";
import { layoutText, transformAt } from "../app/textRaster";
import { addEffect } from "../doc/effects";
import { addLayer, findLayer, textLayer, type TextLayer, type TextStyle } from "../doc/document";
import { docStore } from "../doc/store";
import { log, readFile, writeImage } from "../io/files";
import type { Renderer, RGBAImage } from "../render/Renderer";

/**
 * Open fonts, end to end through the real font picker: browse the catalogue,
 * hover a font (the canvas shows the text in it; the document and its history
 * don't change), click it (downloaded, then applied as one undo step, drawn at
 * the DOM's width), save a project (the font is embedded), delete the download,
 * and reopen (the text is still drawn in it, from the project's copy).
 * Skipped with a warning when offline.
 */

/** A distinctive serif display face (OFL), unlikely to be installed already. */
const TEST_FONT = "Bodoni Moda";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 20000): Promise<boolean> {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) return false;
    await wait(30);
  }
  return true;
}

function domWidth(font: string, text: string): number {
  const span = document.createElement("span");
  span.style.cssText = `position:absolute;white-space:pre;font:${font};font-kerning:normal`;
  span.textContent = text;
  document.body.appendChild(span);
  const w = span.getBoundingClientRect().width;
  span.remove();
  return w;
}

function differs(a: RGBAImage, b: RGBAImage): number {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data[i + 3] !== b.data[i + 3] || a.data[i] !== b.data[i]) n++;
  return n;
}

/** Type into a React-controlled input. */
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function openFontSteps(renderer: Renderer, output: string): Promise<boolean> {
  const fail = (msg: string) => {
    log(`selftest: FAIL open fonts: ${msg}`);
    editor.fontPreview.set(null);
    return false;
  };
  const t0 = performance.now();
  await loadCatalog();
  const list = catalog.get();
  if (!list) {
    log(`selftest: WARNING open fonts skipped, the catalogue couldn't be loaded (offline?): ${catalogError.get()}`);
    return true;
  }
  const font = list.find((f) => f.family === TEST_FONT);
  if (!font) return fail(`${TEST_FONT} isn't in the catalogue of ${list.length} families`);
  log(`selftest: open fonts catalogue: ${list.length} families in ${(performance.now() - t0).toFixed(0)}ms`);

  // Start from no download, so the real download path runs.
  await loadFontFamilies();
  const hadIt = !!openFamily(font.family)?.open?.id;
  const forget = async () => {
    await invoke("open_font_remove", { id: font.id });
    removeFontFamily(font.family);
  };
  await forget();
  if (installedFamily(font.family)) {
    log(`selftest: WARNING open fonts skipped, ${font.family} is installed on this Mac`);
    return true;
  }

  // A text layer on a blank cover, selected, so the sidebar shows its Text section.
  editor.newCanvas(3000, 3000);
  const style: TextStyle = {
    text: "red cedar",
    fontFamily: "Times New Roman",
    fontWeight: 400,
    italic: false,
    fontSize: 260,
    tracking: 200,
    lineHeight: 1.2,
    align: "center",
    fill: { kind: "solid", color: "#2a1d14" },
  };
  const layer = textLayer(style, 0, 0);
  layer.transform = transformAt(style, { x: 1500, y: 1600 }, 0);
  docStore.update((d) => addLayer(d, layer));
  docStore.endGroup();
  editor.select([layer.id]);
  const text = () => findLayer(docStore.get().root, layer.id) as TextLayer;
  await renderer.flush();
  const plain = await renderer.exportRGBA();

  // Open the picker's Open fonts tab and search.
  if (!(await until(() => !!document.querySelector(".font-button")))) return fail("no font button");
  (document.querySelector(".font-button") as HTMLButtonElement).click();
  if (!(await until(() => !!document.querySelector(".font-tabs")))) return fail("the picker didn't open");
  const tab = [...document.querySelectorAll<HTMLButtonElement>(".font-tabs button")].find((b) => b.textContent === "Open fonts");
  tab!.click();
  typeInto(document.querySelector(".font-search") as HTMLInputElement, "bodoni");
  const rowOf = () =>
    [...document.querySelectorAll<HTMLElement>(".open-font-item")].find((r) => r.querySelector(".open-font-meta span")?.textContent === font.family);
  if (!(await until(() => !!rowOf()?.querySelector(".open-font-sample:not(.loading)")))) {
    return fail(`the ${font.family} row's preview didn't load`);
  }
  const sample = rowOf()!.querySelector(".open-font-sample")!.textContent;

  // Hover: the canvas shows the text in the font; the document doesn't change.
  const docBefore = docStore.get();
  const undoBefore = docStore.canUndo();
  rowOf()!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  if (!(await until(() => !!editor.fontPreview.get()))) return fail("hovering a font didn't preview it");
  await renderer.flush();
  const previewed = await renderer.exportRGBA();
  const changed = differs(plain, previewed);
  const sameDoc = docStore.get() === docBefore && docStore.canUndo() === undoBefore;
  // Leaving the list restores it.
  rowOf()!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
  await until(() => !editor.fontPreview.get(), 2000);
  await renderer.flush();
  const restored = differs(plain, await renderer.exportRGBA());
  log(
    `selftest: hover preview of ${font.family} (row sample "${sample}"): ${changed} pixels changed, ` +
      `document unchanged ${sameDoc}, after leaving ${restored} pixels differ`,
  );
  if (!changed || !sameDoc || restored) return fail("hover preview should change the canvas only, and leaving should restore it");

  // Click: downloaded, then applied as one undo step.
  rowOf()!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const t1 = performance.now();
  rowOf()!.click();
  const applied = await until(() => text().fontFamily === font.family, 60000);
  const downloaded = openFamily(font.family);
  log(
    `selftest: picked ${font.family}: downloaded and applied in ${(performance.now() - t1).toFixed(0)}ms, ` +
      `${downloaded?.faces.length ?? 0} faces (${downloaded?.faces.map((f) => f.style).join(", ")})`,
  );
  if (!applied || !downloaded) return fail(`${font.family} wasn't downloaded and applied`);
  if (editor.fontPreview.get()) return fail("the preview should end once the font is applied");
  docStore.undo();
  const undone = text().fontFamily === "Times New Roman";
  docStore.redo();
  if (!undone || text().fontFamily !== font.family) return fail("applying the font should be one undo step");

  // Drawn in that font: the raster's width matches the DOM's.
  await canvasFontsSettled();
  await renderer.flush();
  const status = canvasFontStatus(font.family);
  const l = text();
  const rasterW = layoutText(l).boxWidth;
  const noTracking = { ...l, tracking: 0 };
  const w0 = layoutText(noTracking).boxWidth;
  const dom = domWidth(`${l.italic ? "italic " : ""}${l.fontWeight} ${l.fontSize}px ${cssFontFamily(l.fontFamily)}`, l.text);
  const fallbackW = layoutText({ ...noTracking, fontFamily: "Times New Roman" }).boxWidth;
  log(
    `selftest: ${font.family}: status ${status}, width raster ${w0.toFixed(1)} (tracked ${rasterW.toFixed(1)}), ` +
      `DOM ${dom.toFixed(1)}, Times would be ${fallbackW.toFixed(1)}`,
  );
  if (status !== "loaded" || Math.abs(w0 - dom) > 1.5 || Math.abs(w0 - fallbackW) < 2) {
    return fail(`text in ${font.family} isn't drawn in that font`);
  }
  // A drop shadow too: the project must keep effects and embedded fonts together.
  docStore.update((d) => addEffect(d, layer.id, "drop-shadow").doc);
  await renderer.flush();
  const withFont = await renderer.exportRGBA();
  await writeImage(output.replace(/(\.[^./]+)?$/, "-open-font$1"), withFont);

  // Save (the font is embedded), delete the download, reopen.
  const path = output.replace(/(\.[^./]*)?$/, "-open-font.imglab");
  if (!(await editor.saveTo(path))) return fail("couldn't save the project");
  const entries = unzipSync(await readFile(path));
  const fontFiles = Object.keys(entries).filter((p) => p.startsWith("fonts/"));
  await forget();
  editor.newCanvas(100, 100);
  if (!(await editor.openProject(path))) return fail("couldn't reopen the project");
  await canvasFontsSettled();
  await renderer.flush();
  const reopened = await renderer.exportRGBA();
  const embedded = openFamily(font.family);
  const reopenedW = layoutText({ ...text(), tracking: 0 }).boxWidth;
  const diff = differs(withFont, reopened);
  const effects = text().effects.map((e) => e.kind).join(", ") || "none";
  log(
    `selftest: project with ${font.family}: ${fontFiles.length} embedded font files, reopened without the download: ` +
      `status ${canvasFontStatus(font.family)}, from ${embedded?.open?.id ? "a download" : "the project"}, width ${reopenedW.toFixed(1)}, effects ${effects}, ${diff} pixels differ`,
  );
  if (!fontFiles.length || !embedded || embedded.open?.id || Math.abs(reopenedW - w0) > 0.01 || diff || effects !== "drop-shadow") {
    return fail("the reopened project should draw the text, with its shadow, from its embedded font, identically");
  }
  removeFontFamily(font.family); // this session's copy from the project
  // Leave the download as it was.
  if (hadIt) {
    await invoke("open_font_download", {
      request: { id: font.id, family: font.family, license: font.license, weights: font.weights, styles: stylesOf(font) },
    });
  }
  log("selftest: open fonts OK");
  return true;
}

const stylesOf = (f: OpenFont) => [...(f.upright ? ["normal"] : []), ...(f.italic ? ["italic"] : [])];
