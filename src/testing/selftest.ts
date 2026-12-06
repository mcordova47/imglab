import { rotate90, setCrop, setParam, setStraighten, withImage } from "../doc/document";
import { exportSize } from "../app/exportSize";
import { cropOutput, frameOf } from "../doc/geometry";
import { docStore } from "../doc/store";
import { decodeImage, fileName, log, writeImage } from "../io/files";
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

  docStore.update((d) =>
    setParam(setParam(d, op("brightness"), "amount", 10), op("contrast"), "amount", 25),
  );
  renderer.setOps(docStore.get().ops);

  // Turn clockwise, straighten a little, and crop a centred 3000×3000 square cover.
  docStore.update((d) => {
    const turned = rotate90(d, 1);
    const { fw, fh } = frameOf(turned.geometry, bitmap.width, bitmap.height);
    const side = Math.min(3000, fw, fh);
    const square = { x: (fw - side) / 2, y: (fh - side) / 2, width: side, height: side };
    return setStraighten(setCrop(turned, square), 2);
  });
  const { image: ref, geometry } = docStore.get();
  renderer.setOutput(cropOutput(geometry, ref!.width, ref!.height));
  const expected = Math.min(3000, bitmap.width, bitmap.height);
  log(`selftest: geometry ${JSON.stringify(geometry)}`);

  t0 = performance.now();
  const image = await renderer.exportRGBA();
  log(`selftest: GPU export readback ${ms(t0)} (${image.width}×${image.height})`);
  if (image.width !== expected || image.height !== expected) {
    log(`selftest: FAIL expected a ${expected}×${expected} export, got ${image.width}×${image.height}`);
    return false;
  }
  // Resized export: long edge 1500, box-filtered down from the 3000 px crop.
  t0 = performance.now();
  const small = await renderer.exportRGBA(exportSize({ mode: "longEdge", longEdge: 1500 }, image));
  log(`selftest: resized export readback ${ms(t0)} (${small.width}×${small.height})`);
  if (small.width !== Math.min(1500, expected) || small.height !== Math.min(1500, expected)) {
    log(`selftest: FAIL resized export is ${small.width}×${small.height}`);
    return false;
  }

  t0 = performance.now();
  await writeImage(output, image);
  log(`selftest: encode + write ${ms(t0)} → ${output}`);
  log("selftest: PASS");
  return true;
}
