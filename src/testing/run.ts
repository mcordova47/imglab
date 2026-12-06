import { invoke } from "@tauri-apps/api/core";
import { log } from "../io/files";
import type { Renderer } from "../render/Renderer";
import { runGoldenTests } from "./golden";
import { runSelfTest } from "./selftest";

type TestConfig =
  | { mode: "selftest"; input: string; output: string }
  | { mode: "golden"; update: boolean };

/**
 * Automated tests run inside the real app (they need the GPU), chosen by env vars
 * that Rust reads. See the "test:*" scripts in package.json and CLAUDE.md.
 * The app quits when done, with exit code 1 on failure.
 */
export async function runTestsIfRequested(renderer: Renderer): Promise<void> {
  const config = await invoke<TestConfig | null>("test_config");
  if (!config) return;
  let ok = false;
  try {
    ok =
      config.mode === "golden"
        ? await runGoldenTests(renderer, config.update)
        : await runSelfTest(renderer, config.input, config.output);
  } catch (e) {
    log(`test: FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
  await invoke("quit", { code: ok ? 0 : 1 });
}
