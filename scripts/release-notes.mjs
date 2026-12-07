// Release notes from pull requests: each PR's description has a "## Release note"
// section (see .github/pull_request_template.md and CONTRIBUTING.md). These pure
// helpers find that line and put a release's notes together; scripts/release.mjs
// does the git and GitHub part.

const KINDS = ["New", "Improved", "Fixed"];

/**
 * The PR number of a squash-merged commit, from its subject ("Add brushes (#27)").
 * @param {string} subject
 * @returns {number | null}
 */
export function prNumber(subject) {
  const m = /\(#(\d+)\)\s*$/.exec(subject);
  return m ? Number(m[1]) : null;
}

/**
 * The release note in a PR description: the text under "## Release note", with
 * HTML comments (the template's instructions) left out. "none" (any case, with or
 * without punctuation) means the change isn't worth a note. Returns null when the
 * section is missing or empty.
 * @param {string} body
 * @returns {{ none: true } | { none: false, text: string } | null}
 */
export function extractNote(body) {
  const lines = body.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?(-->|$)/g, "").split("\n");
  const start = lines.findIndex((l) => /^#{1,6}\s*release notes?\s*$/i.test(l.trim()));
  if (start < 0) return null;
  const section = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim()) || line.includes("Generated with [Claude Code]")) break;
    section.push(line);
  }
  const text = section
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .filter(Boolean)
    .join(" ")
    .trim();
  if (!text) return null;
  if (/^none\W*$/i.test(text)) return { none: true };
  return { none: false, text };
}

/**
 * The "What's new" list: New, then Improved, then Fixed, then anything else, each
 * in merge order. One "- " line per note.
 * @param {string[]} notes
 * @returns {string}
 */
export function formatNotes(notes) {
  const kind = (n) => {
    const i = KINDS.findIndex((k) => new RegExp(`^${k}\\b`, "i").test(n));
    return i < 0 ? KINDS.length : i;
  };
  return notes
    .map((text, i) => ({ text, i }))
    .sort((a, b) => kind(a.text) - kind(b.text) || a.i - b.i)
    .map(({ text }) => `- ${text}`)
    .join("\n");
}
