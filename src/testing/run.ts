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
  // Any UI error (a React render error, an uncaught exception, a WGSL compile error)
  // fails the run, so a broken panel can't pass unnoticed.
  const errors: string[] = [];
  const report = (msg: string) => {
    errors.push(msg);
    log(`test: ERROR ${msg}`);
  };
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    consoleError(...args);
    report(args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(" "));
  };
  window.addEventListener("error", (e) => report(e.message));
  window.addEventListener("unhandledrejection", (e) => report(String(e.reason)));
  let ok = false;
  try {
    ok =
      config.mode === "golden"
        ? await runGoldenTests(renderer, config.update)
        : await runSelfTest(renderer, config.input, config.output);
  } catch (e) {
    log(`test: FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
  if (errors.length) log(`test: FAIL ${errors.length} error(s) reported during the run`);
  await invoke("quit", { code: ok && !errors.length ? 0 : 1 });
}
