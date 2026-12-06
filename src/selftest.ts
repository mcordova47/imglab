import { invoke } from "@tauri-apps/api/core";
import { setParam, withImage } from "./doc/document";
import { docStore } from "./doc/store";
import { decodeImage, fileName, log, writeImage } from "./io/files";
import type { Renderer } from "./render/Renderer";

/**
 * Scripted end-to-end check, enabled by env vars:
 *
 *   IMGLAB_SELFTEST_IN=photo.heic IMGLAB_SELFTEST_OUT=out.png npm run tauri dev
 *
 * Loads the image, applies fixed adjustments, simulates a slider drag, exports,
 * logs timings to the terminal, and quits.
 */
export async function runSelfTestIfRequested(renderer: Renderer): Promise<void> {
  const config = await invoke<{ input: string; output: string } | null>("selftest_config");
  if (!config) return;
  const ms = (t0: number) => `${(performance.now() - t0).toFixed(0)}ms`;
  try {
    log(`selftest: GPU = ${renderer.adapterInfo}, max texture = ${renderer.device.limits.maxTextureDimension2D}`);

    let t0 = performance.now();
    const bitmap = await decodeImage(config.input);
    log(`selftest: decoded ${fileName(config.input)} ${bitmap.width}×${bitmap.height} in ${ms(t0)}`);

    t0 = performance.now();
    renderer.setImage(bitmap);
    docStore.update((d) =>
      withImage(d, { id: "selftest", name: fileName(config.input), width: bitmap.width, height: bitmap.height }),
    );
    const firstMs = await renderer.flush();
    log(`selftest: upload + first render ${ms(t0)} (render ${firstMs.toFixed(0)}ms)`);

    // Simulate dragging the saturation slider: one full evaluation per step.
    const [brightness, contrast, saturation] = docStore.get().ops;
    const times: number[] = [];
    for (let i = 0; i <= 30; i++) {
      docStore.update((d) => setParam(d, saturation.uid, "amount", i * 2));
      renderer.setOps(docStore.get().ops);
      times.push(await renderer.flush());
    }
    times.sort((a, b) => a - b);
    log(
      `selftest: slider drag, full re-render per step: median ${times[15].toFixed(1)}ms, ` +
        `worst ${times[times.length - 1].toFixed(1)}ms`,
    );

    docStore.update((d) => setParam(setParam(d, brightness.uid, "amount", 10), contrast.uid, "amount", 25));
    renderer.setOps(docStore.get().ops);
    t0 = performance.now();
    const image = await renderer.exportRGBA();
    log(`selftest: GPU export readback ${ms(t0)}`);
    t0 = performance.now();
    await writeImage(config.output, image);
    log(`selftest: encode + write ${ms(t0)} → ${config.output}`);
    log("selftest: PASS");
  } catch (e) {
    log(`selftest: FAIL ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  } finally {
    await invoke("quit");
  }
}
