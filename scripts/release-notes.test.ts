import { describe, expect, it } from "vitest";
import { extractNote, formatNotes, prNumber } from "./release-notes.mjs";

const template = (note: string) => `## What and why

Something.

## Release note

<!--
One line for the release's "What's new", written for people who use the app.
Example: Fixed: undone brush strokes no longer flash back when you paint again.
-->
${note}
`;

describe("prNumber", () => {
  it("reads a squash merge's PR number", () => {
    expect(prNumber("Brush and eraser stabilizer: Rope and Window (#34)")).toBe(34);
  });
  it("is null for commits without one", () => {
    expect(prNumber("Release v0.2.1")).toBeNull();
    expect(prNumber("Fix #12 in the parser")).toBeNull();
  });
});

describe("extractNote", () => {
  it("finds the note and leaves out the template's instructions", () => {
    expect(extractNote(template("Fixed: strokes no longer flash.\n"))).toEqual({
      none: false,
      text: "Fixed: strokes no longer flash.",
    });
  });
  it("stops at the next section and the Claude Code footer", () => {
    const body = template("New: shapes.") + "\n## Testing\n\nRan it.\n";
    expect(extractNote(body)).toEqual({ none: false, text: "New: shapes." });
    expect(extractNote("## Release note\n\nNew: shapes.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)"))
      .toEqual({ none: false, text: "New: shapes." });
  });
  it("accepts a bullet and joins wrapped lines", () => {
    expect(extractNote("## Release note\n- Improved: the brush panel\n  takes less room.")).toEqual({
      none: false,
      text: "Improved: the brush panel takes less room.",
    });
  });
  it("reads none", () => {
    expect(extractNote(template("none"))).toEqual({ none: true });
    expect(extractNote(template("None."))).toEqual({ none: true });
  });
  it("is null when the section is missing or left empty", () => {
    expect(extractNote("## Summary\n\nStuff")).toBeNull();
    expect(extractNote(template(""))).toBeNull();
    expect(extractNote("")).toBeNull();
  });
  it("handles Windows line endings", () => {
    expect(extractNote("## Release note\r\n\r\nNew: curves.\r\n")).toEqual({ none: false, text: "New: curves." });
  });
});

describe("formatNotes", () => {
  it("groups New, Improved, Fixed, then the rest, keeping merge order within each", () => {
    expect(
      formatNotes(["Fixed: a", "New: b", "Something else", "Improved: c", "New: d", "fixed: e"]),
    ).toBe("- New: b\n- New: d\n- Improved: c\n- Fixed: a\n- fixed: e\n- Something else");
  });
  it("is empty for no notes", () => {
    expect(formatNotes([])).toBe("");
  });
});
