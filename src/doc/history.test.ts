import { describe, expect, it } from "vitest";
import { canRedo, canUndo, closeGroup, createHistory, record, redo, undo } from "./history";

describe("history", () => {
  it("undoes and redoes single edits", () => {
    let h = createHistory("a");
    h = record(h, "b");
    h = record(h, "c");
    h = undo(h);
    expect(h.present).toBe("b");
    h = undo(h);
    expect(h.present).toBe("a");
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h);
    h = redo(h);
    h = redo(h);
    expect(h.present).toBe("c");
    expect(canRedo(h)).toBe(false);
    expect(redo(h)).toBe(h);
  });

  it("ignores an edit that changes nothing", () => {
    const h = createHistory("a");
    expect(record(h, "a")).toBe(h);
  });

  it("clears redo when a new edit is made", () => {
    let h = record(record(createHistory("a"), "b"), "c");
    h = undo(h);
    h = record(h, "x");
    expect(canRedo(h)).toBe(false);
    expect(h.past).toEqual(["a", "b"]);
    expect(h.present).toBe("x");
  });

  it("merges consecutive edits with the same group into one step", () => {
    let h = createHistory(0);
    for (let v = 1; v <= 30; v++) h = record(h, v, "slider");
    expect(h.present).toBe(30);
    expect(h.past).toEqual([0]);
    expect(undo(h).present).toBe(0);
  });

  it("starts a new step after the group is closed", () => {
    let h = record(record(createHistory(0), 1, "slider"), 2, "slider");
    h = closeGroup(h);
    h = record(record(h, 3, "slider"), 4, "slider");
    expect(h.past).toEqual([0, 2]);
    expect(undo(h).present).toBe(2);
  });

  it("starts a new step for a different group or an ungrouped edit", () => {
    let h = record(createHistory(0), 1, "a");
    h = record(h, 2, "b");
    h = record(h, 3);
    h = record(h, 4);
    expect(h.past).toEqual([0, 1, 2, 3]);
  });

  it("does not merge into a step reached by undo or redo", () => {
    let h = record(record(createHistory(0), 1, "s"), 2);
    h = undo(h); // present 1, which was grouped "s"
    h = record(h, 5, "s");
    expect(h.past).toEqual([0, 1]);

    let r = record(createHistory(0), 1, "t");
    r = redo(undo(r)); // present 1 again, reached by redo
    r = record(r, 2, "t");
    expect(r.past).toEqual([0, 1]);
  });

  it("clears redo when a grouped edit merges into the present", () => {
    let h = record(record(createHistory(0), 1, "s"), 2);
    h = undo(h);
    h = record(h, 9, "x");
    h = record(h, 10, "x");
    expect(canRedo(h)).toBe(false);
  });

  it("caps the number of undo steps", () => {
    let h = createHistory(0);
    for (let v = 1; v <= 10; v++) h = record(h, v, null, 3);
    expect(h.past).toEqual([7, 8, 9]);
    h = undo(undo(undo(h)));
    expect(h.present).toBe(7);
    expect(canUndo(h)).toBe(false);
  });
});
