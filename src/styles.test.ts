import { expect, it } from "vitest";
// Vite's ?raw import gives the file's text, with no Node types needed.
import stylesheet from "./styles.css?raw";

// A rule left unclosed (easy to cause when resolving a merge conflict) makes the
// browser silently drop every style after it. This was a real bug: catch it here.
it("styles.css has balanced braces and no rule opened inside another", () => {
  const css = stylesheet.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  const problems: string[] = [];
  css.split("\n").forEach((line, i) => {
    for (const ch of line) {
      if (ch === "{") {
        if (depth > 0 && !/^\s*@/.test(line)) problems.push(`line ${i + 1}: "${line.trim()}" opens inside another rule`);
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth < 0) problems.push(`line ${i + 1}: unmatched }`);
      }
    }
  });
  if (depth > 0) problems.push(`${depth} rule(s) never closed`);
  expect(problems).toEqual([]);
});
