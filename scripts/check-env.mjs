// Runs automatically before `npm run tauri …` (npm "pretauri" hook) and turns
// missing-toolchain errors into instructions.
import { execSync } from "node:child_process";

const has = (cmd) => {
  try {
    execSync(cmd, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const problems = [];
if (process.platform === "darwin" && !has("xcode-select -p")) {
  problems.push("Apple's command line tools are missing.  Install with:  xcode-select --install");
}
if (!has("cargo --version")) {
  problems.push("Rust (cargo) isn't installed or isn't on your PATH.  Run:  brew bundle   (or: brew install rust)");
}

if (problems.length) {
  console.error("\nimglab can't build yet:\n");
  for (const p of problems) console.error(`  • ${p}`);
  console.error("\nSee README.md → Setup.\n");
  process.exit(1);
}
