import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { log } from "../io/files";
import { editor } from "./editor";
import { Observable } from "./observable";
import { isCheckDue, percentDone } from "./updateSchedule";

/**
 * Automatic updates from GitHub Releases (tauri-plugin-updater). The app looks
 * quietly on launch and then at most once a day; when there's a newer version, the
 * toolbar offers it (UpdateNotice). Downloads are verified against the public key in
 * tauri.conf.json, so this is off until scripts/setup-updater.mjs has run, and also
 * in development builds and during automated tests (see src-tauri/src/updates.rs).
 */
export type UpdateState =
  | { kind: "available"; version: string }
  | { kind: "downloading"; version: string; percent: number | null }
  /** Installed, but the user kept the app open (they cancelled the unsaved-changes prompt). */
  | { kind: "installed"; version: string }
  | { kind: "failed"; version: string; message: string };

export const updateState = new Observable<UpdateState | null>(null);

/** When a check last found no update (ms since epoch). A check that finds one isn't recorded, so the next launch offers it again. */
const LAST_EMPTY_CHECK_KEY = "imglab.updates.lastEmptyCheck";
/** How often to see whether the daily check is due while the app stays open. */
const POLL_MS = 60 * 60 * 1000;

let pending: Update | null = null;
let checking = false;

/** Called once at startup. Does nothing unless updates are enabled for this build. */
export async function startUpdateChecks() {
  try {
    if (!(await invoke<boolean>("updates_enabled"))) return;
  } catch {
    return;
  }
  void checkIfDue();
  setInterval(() => void checkIfDue(), POLL_MS);
}

async function checkIfDue() {
  if (checking || updateState.get()) return;
  const last = Number(localStorage.getItem(LAST_EMPTY_CHECK_KEY) ?? NaN);
  if (!isCheckDue(Number.isNaN(last) ? null : last, Date.now())) return;
  checking = true;
  try {
    const update = await check({ timeout: 30_000 });
    if (update) {
      pending = update;
      updateState.set({ kind: "available", version: update.version });
    } else {
      localStorage.setItem(LAST_EMPTY_CHECK_KEY, String(Date.now()));
    }
  } catch (e) {
    // Offline, or no release published yet: try again later, quietly.
    log(`Update check failed: ${e}`);
  } finally {
    checking = false;
  }
}

/** The toolbar notice was clicked: download, install and relaunch, asking about unsaved changes first. */
export async function installUpdate() {
  const state = updateState.get();
  if (!state || state.kind === "downloading" || !pending) return;
  const { version } = state;
  if (!(await editor.confirmDiscard())) return;
  if (state.kind === "installed") return relaunch();
  try {
    let total: number | undefined;
    let received = 0;
    updateState.set({ kind: "downloading", version, percent: null });
    await pending.downloadAndInstall((e) => {
      if (e.event === "Started") total = e.data.contentLength;
      if (e.event === "Progress") {
        received += e.data.chunkLength;
        updateState.set({ kind: "downloading", version, percent: percentDone(received, total) });
      }
    });
  } catch (e) {
    log(`Update failed: ${e}`);
    updateState.set({ kind: "failed", version, message: String(e) });
    return;
  }
  // Edits made during the download need the same question again.
  if (await editor.confirmDiscard()) await relaunch();
  else updateState.set({ kind: "installed", version });
}
