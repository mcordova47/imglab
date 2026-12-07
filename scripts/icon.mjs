// Replace the app icon:  npm run icon -- path/to/icon-1024.png
//
// Runs `tauri icon` (a square PNG with transparency, 1024×1024, or an SVG), which
// rewrites src-tauri/icons, then removes the Android and iOS sets it also makes:
// imglab is a Mac app.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const input = process.argv[2];
if (!input) {
  console.error("Usage: npm run icon -- path/to/icon-1024.png");
  process.exit(1);
}
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const icons = join(repoRoot, "src-tauri", "icons");
execFileSync("npx", ["tauri", "icon", resolve(input), "--output", icons], { cwd: repoRoot, stdio: "inherit" });
for (const mobile of ["android", "ios"]) rmSync(join(icons, mobile), { recursive: true, force: true });
console.log("\nUpdated src-tauri/icons. Rebuild the app to see the new icon (the Dock may cache the old one).");
