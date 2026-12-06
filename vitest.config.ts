import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Agent worktrees hold other checkouts of this repo; don't run their copies of the tests.
    exclude: ["**/node_modules/**", ".claude/**"],
  },
});
