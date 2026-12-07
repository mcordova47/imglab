import { checkBlend } from "./blendCheck";
import { colorToAlphaCases } from "./colorToAlphaCases";
import { compositeCases } from "./compositeCases";
import { effectCases } from "./effectCases";
import { inkCases } from "./inkCases";
import { outlineCases } from "./outlineCases";
import { overlayCases } from "./overlayCases";
import { OVERLAP_ROW, paintCases } from "./paintCases";
import { brushCases } from "./brushCases";
import { selectionCases } from "./selectionCases";
import { linkedMaskCases } from "./linkedMaskCases";
import { textCases } from "./textCases";
import { useDocument, useImage, useOps } from "./scene";
import { invoke } from "@tauri-apps/api/core";
import { createOpInstance, type OpInstance } from "../doc/document";
import { log } from "../io/files";
import { opRegistry } from "../ops/registry";
import { isNumberParam, type ParamValue } from "../ops/types";
import type { Renderer, RGBAImage } from "../render/Renderer";
import { fixtureBitmap } from "./fixture";
import { cropOutput, identityOutput, type Geometry } from "../doc/geometry";
import { checkBoxDownsample, checkExactTurns, checkGeometry, geometryCases } from "./geometryTests";

interface Case {
  name: string;
  ops: OpInstance[];
  /** Crop/rotation; none means the whole image, upright. */
  geometry?: Geometry;
  /** Export size, if resized. */
  size?: { width: number; height: number };
}

/** Every op at each numeric param's min and max, plus each op's own extra cases. */
function cases(): Case[] {
  const out: Case[] = [];
  for (const def of opRegistry.values()) {
    const make = (label: string, params: Record<string, ParamValue>) => {
      const op = createOpInstance(def.id);
      out.push({ name: `${def.id}-${label}`, ops: [{ ...op, params: { ...op.params, ...params } }] });
    };
    for (const p of def.params) {
      if (!isNumberParam(p)) continue; // curves and colours are covered by the op's own `tests`
      make(`${p.key}-min`, { [p.key]: p.min });
      make(`${p.key}-max`, { [p.key]: p.max });
    }
    for (const [label, params] of Object.entries(def.tests ?? {})) make(label, params);
  }
  // All ops present at their defaults must leave the image unchanged.
  out.push({ name: "identity", ops: [...opRegistry.keys()].map(createOpInstance) });
  return out;
}

interface Result {
  status: "match" | "mismatch" | "written";
  max_diff: number;
  diff_pixels: number;
}

/** Returns true if every case matched (or was written). */
export async function runGoldenTests(renderer: Renderer, update: boolean): Promise<boolean> {
  const bitmap = await fixtureBitmap();
  const { width, height } = bitmap;
  useImage(renderer, bitmap);
  const all = [...cases(), ...geometryCases(width, height)];
  let failed = 0;
  let written = 0;

  // The identity case is compared against the untouched fixture itself.
  useOps(renderer, []);
  const fixture = await renderer.exportRGBA();
  await compare("fixture", fixture, update);

  const checks = [
    ...checkGeometry(),
    ...(await checkExactTurns(renderer, fixture)),
    ...(await checkBoxDownsample(renderer)),
  ];
  useImage(renderer, bitmap); // the downsample check used its own image
  for (const f of checks) log(`golden: FAIL geometry: ${f}`);
  if (!checks.length) {
    log("golden: geometry checks passed (pure crop math, exact quarter turns, box downsample)");
  }
  failed += checks.length ? 1 : 0;

  for (const c of all) {
    useOps(renderer, c.ops);
    renderer.setOutput(c.geometry ? cropOutput(c.geometry, width, height) : identityOutput(width, height));
    const image = await renderer.exportRGBA(c.size);
    const isIdentity = c.name === "identity";
    const reference = isIdentity ? "fixture" : c.name;
    const r = await compare(reference, image, update && !isIdentity);
    if (r.status === "mismatch") {
      failed++;
      log(
        `golden: FAIL ${c.name}: ${r.diff_pixels} pixels differ (max ${r.max_diff}/255) → ` +
          `tests/golden/${reference}.actual.png`,
      );
    } else if (r.status === "written") {
      written++;
      log(`golden: wrote ${c.name}`);
    }
  }
  // Layers and compositing, and text layers.
  const composites: (ReturnType<typeof compositeCases>[number] & { check?: (image: RGBAImage) => string | null })[] = [
    ...compositeCases(renderer, { id: "test", name: "fixture", width, height }),
    ...textCases({ id: "test", name: "fixture", width, height }),
    ...effectCases(renderer, { id: "test", name: "fixture", width, height }),
    ...outlineCases(renderer, { id: "test", name: "fixture", width, height }),
    ...overlayCases(renderer, { id: "test", name: "fixture", width, height }),
    ...paintCases(renderer, { id: "test", name: "fixture", width, height }),
    ...brushCases(renderer, { id: "test", name: "fixture", width, height }),
    ...linkedMaskCases(renderer, { id: "test", name: "fixture", width, height }),
    ...inkCases(renderer),
    ...colorToAlphaCases(renderer),
    ...selectionCases(renderer, { id: "test", name: "fixture", width, height }),
  ];
  for (const c of composites) {
    useDocument(renderer, c.doc);
    const image = await renderer.exportRGBA();
    // Layers without effects must cost nothing extra.
    const hasEffects = c.name.startsWith("fx-");
    if (hasEffects !== renderer.lastEffectPasses > 0) {
      failed++;
      log(`golden: FAIL ${c.name}: ${renderer.lastEffectPasses} effect passes`);
    } else if (hasEffects) {
      log(`golden: ${c.name}: ${renderer.lastEffectPasses} effect passes, ${renderer.lastComposites} composites`);
    }
    // Nor do layers without paint or masks: no paint passes, no paint textures.
    const hasPaint = /paint|mask/.test(c.name);
    if (hasPaint !== renderer.lastPaintPasses > 0 || (!hasPaint && renderer.paintTextures > 0)) {
      failed++;
      log(`golden: FAIL ${c.name}: ${renderer.lastPaintPasses} paint passes, ${renderer.paintTextures} paint textures`);
    } else if (hasPaint) {
      log(`golden: ${c.name}: ${renderer.lastPaintPasses} paint passes, ${renderer.paintTextures} paint textures`);
    }
    // Overlapping stamps within one 50% stroke stay at 50%: black over the 128 grey band is 64.
    if (c.name === "paint-overlap-50") {
      let worst = 0;
      for (let x = 60; x <= 190; x++) {
        const i = (OVERLAP_ROW * image.width + x) * 4;
        for (let ch = 0; ch < 3; ch++) worst = Math.max(worst, Math.abs(image.data[i + ch] - 64));
      }
      if (worst > 1) {
        failed++;
        log(`golden: FAIL ${c.name}: overlapping stamps built up (off by up to ${worst}/255 from 64)`);
      } else {
        log(`golden: ${c.name}: overlapping stamps stay at 50% (within ${worst}/255 of 64)`);
      }
    }
    // Cases can check their own result (clean black ink on white paper; colour to alpha's paper gone and ink intact).
    const problem = c.check?.(image);
    if (problem) {
      failed++;
      log(`golden: FAIL ${c.name}: ${problem}`);
    } else if (c.check) {
      log(`golden: ${c.name}: check passed`);
    }
    // Blend modes are also checked against an independent CPU implementation.
    if (c.blend && c.gradient) {
      const check = checkBlend(c.blend, fixture, c.gradient, image);
      if (check.failures) {
        failed++;
        log(`golden: FAIL ${c.name} vs CPU reference: ${check.failures} channels differ (max ${check.maxDiff}/255), first ${check.firstFailure}`);
      } else {
        log(`golden: ${c.name} matches the CPU reference (max ${check.maxDiff}/255, ${check.edges} channels on a threshold)`);
      }
    }
    const r = await compare(c.name, image, update);
    if (r.status === "mismatch") {
      failed++;
      log(`golden: FAIL ${c.name}: ${r.diff_pixels} pixels differ (max ${r.max_diff}/255) → tests/golden/${c.name}.actual.png`);
    } else if (r.status === "written") {
      written++;
      log(`golden: wrote ${c.name}`);
    }
  }
  const total = all.length + composites.length;

  log(
    `golden: ${total - failed}/${total} passed` + (written ? `, ${written} references written` : ""),
  );
  return failed === 0;

  async function compare(name: string, image: { data: Uint8Array; width: number; height: number }, upd: boolean) {
    return invoke<Result>("golden_compare", image.data, {
      headers: {
        "x-name": name,
        "x-width": String(image.width),
        "x-height": String(image.height),
        "x-update": upd ? "1" : "0",
      },
    });
  }
}
