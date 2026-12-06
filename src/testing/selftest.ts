import { setParam, withImage } from "../doc/document";
import { docStore } from "../doc/store";
import { decodeImage, fileName, log, writeImage } from "../io/files";
import { IDENTITY_CURVES } from "../ops/spline";
import type { Renderer } from "../render/Renderer";

/**
 * Scripted end-to-end check on a real photo:
 *
 *   IMGLAB_SELFTEST_IN=photo.heic IMGLAB_SELFTEST_OUT=out.png npm run tauri dev
 *
 * Loads the image, simulates a slider drag, applies fixed adjustments, exports,
 * and logs timings to the terminal. Look at the output image afterwards.
 */
export async function runSelfTest(renderer: Renderer, input: string, output: string): Promise<boolean> {
  const ms = (t0: number) => `${(performance.now() - t0).toFixed(0)}ms`;
  log(`selftest: GPU = ${renderer.adapterInfo}, max texture = ${renderer.device.limits.maxTextureDimension2D}`);

  let t0 = performance.now();
  const bitmap = await decodeImage(input);
  log(`selftest: decoded ${fileName(input)} ${bitmap.width}×${bitmap.height} in ${ms(t0)}`);

  t0 = performance.now();
  renderer.setImage(bitmap);
  docStore.update((d) =>
    withImage(d, { id: "selftest", name: fileName(input), width: bitmap.width, height: bitmap.height }),
  );
  const firstMs = await renderer.flush();
  log(`selftest: upload + first render ${ms(t0)} (render ${firstMs.toFixed(0)}ms)`);

  // Untouched ops are skipped, so a fresh document runs no op passes. A curve that
  // is back to identity (a new but equal object) must be skipped too.
  const op = (id: string) => docStore.get().ops.find((o) => o.opId === id)!.uid;
  const passesFor = async () => {
    renderer.setOps(docStore.get().ops);
    await renderer.flush();
    return renderer.lastOpPasses;
  };
  const untouched = await passesFor();
  docStore.update((d) => setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master: [...IDENTITY_CURVES.master] }));
  const identityCurve = await passesFor();
  docStore.update((d) =>
    setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master: [{ x: 0, y: 0.1 }, { x: 1, y: 1 }] }),
  );
  const editedCurve = await passesFor();
  docStore.update((d) => setParam(d, op("curves"), "curves", IDENTITY_CURVES));
  log(
    `selftest: op passes run: untouched document ${untouched}, identity curve ${identityCurve}, ` +
      `edited curve ${editedCurve}`,
  );
  if (untouched !== 0 || identityCurve !== 0 || editedCurve !== 1) {
    log("selftest: FAIL untouched ops should be skipped and edited ones run");
    return false;
  }

  // Simulate dragging a control: one full evaluation per step.
  const drag = async (label: string, step: (i: number) => void) => {
    const times: number[] = [];
    for (let i = 0; i <= 30; i++) {
      step(i);
      renderer.setOps(docStore.get().ops);
      times.push(await renderer.flush());
    }
    times.sort((a, b) => a - b);
    log(
      `selftest: ${label}, full re-render per step: median ${times[15].toFixed(1)}ms, ` +
        `worst ${times[times.length - 1].toFixed(1)}ms`,
    );
  };
  const slide = (opId: string, key: string, value: (i: number) => number) => (i: number) =>
    docStore.update((d) => setParam(d, op(opId), key, value(i)));

  // Only the dragged op is active in these (the others are at defaults and skipped).
  await drag("slider drag (saturation 0→60)", slide("saturation", "amount", (i) => i * 2));
  // Re-bakes the curve lookup table every step.
  await drag("curve drag", (i) => {
    const master = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 + i * 0.005 }, { x: 1, y: 1 }];
    docStore.update((d) => setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master }));
  });
  await drag("blur drag (radius 0→15)", slide("blur", "radius", (i) => i * 0.5));
  await drag("blur drag (radius 50→200)", slide("blur", "radius", (i) => 50 + i * 5));

  // Then every adjustment active, as in a real edit, and drag the blur again.
  let doc = docStore.get();
  for (const [opId, key, v] of [
    ["exposure", "stops", 0.3],
    ["brightness", "amount", 10],
    ["contrast", "amount", 25],
    ["shadows-highlights", "shadows", 30],
    ["shadows-highlights", "highlights", -30],
    ["white-balance", "temperature", 20],
  ] as const) {
    doc = setParam(doc, op(opId), key, v);
  }
  docStore.update(() => doc);
  await drag("blur drag, all adjustments on (radius 50→200)", slide("blur", "radius", (i) => 50 + i * 5));

  // Export with a medium blur, to check the downsampled path on a real photo.
  docStore.update((d) => setParam(d, op("blur"), "radius", 40));
  renderer.setOps(docStore.get().ops);
  t0 = performance.now();
  const image = await renderer.exportRGBA();
  log(`selftest: GPU export readback ${ms(t0)}`);
  t0 = performance.now();
  await writeImage(output, image);
  log(`selftest: encode + write ${ms(t0)} → ${output}`);
  log("selftest: PASS");
  return true;
}
