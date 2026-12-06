// `tauri dev` on a free port, so several checkouts (git worktrees) can run the app
// and its tests at the same time. Extra arguments are passed to `tauri dev`.
//
//   node scripts/dev.mjs            # same as `npm run tauri dev`, any free port
import { spawn } from "node:child_process";
import net from "node:net";

const isFree = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "localhost", () => server.close(() => resolve(true)));
  });

// Start somewhere random so parallel launches rarely race for the same port.
let port = 1430 + Math.floor(Math.random() * 500);
while (!(await isFree(port))) port++;

const config = {
  build: {
    devUrl: `http://localhost:${port}`,
    beforeDevCommand: `npm run dev -- --port ${port}`,
  },
};
const child = spawn("npx", ["tauri", "dev", "--config", JSON.stringify(config), ...process.argv.slice(2)], {
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 1));
