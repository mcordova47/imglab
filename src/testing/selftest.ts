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

  // Simulate dragging a slider: one full evaluation per step.
  const op = (id: string) => docStore.get().ops.find((o) => o.opId === id)!.uid;
  const times: number[] = [];
  for (let i = 0; i <= 30; i++) {
    docStore.update((d) => setParam(d, op("saturation"), "amount", i * 2));
    renderer.setOps(docStore.get().ops);
    times.push(await renderer.flush());
  }
  times.sort((a, b) => a - b);
  log(
    `selftest: slider drag, full re-render per step: median ${times[15].toFixed(1)}ms, ` +
      `worst ${times[times.length - 1].toFixed(1)}ms`,
  );

  // Simulate dragging a curve point: re-bakes the curve lookup table every step.
  const curveTimes: number[] = [];
  for (let i = 0; i <= 30; i++) {
    const mid = { x: 0.5, y: 0.5 + i * 0.005 };
    const master = [{ x: 0, y: 0 }, mid, { x: 1, y: 1 }];
    docStore.update((d) => setParam(d, op("curves"), "curves", { ...IDENTITY_CURVES, master }));
    renderer.setOps(docStore.get().ops);
    curveTimes.push(await renderer.flush());
  }
  curveTimes.sort((a, b) => a - b);
  log(
    `selftest: curve drag, full re-render per step: median ${curveTimes[15].toFixed(1)}ms, ` +
      `worst ${curveTimes[curveTimes.length - 1].toFixed(1)}ms`,
  );

  docStore.update((d) =>
    setParam(setParam(d, op("brightness"), "amount", 10), op("contrast"), "amount", 25),
  );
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
