import { describe, expect, it } from "vitest";
import { createOpInstance } from "../doc/layers";
import { IDENTITY_CURVES } from "../ops/spline";
import { isModified, isSectionOpen } from "./adjustmentSections";

describe("adjustment sections", () => {
  it("follow the user's choice, else open only when changed", () => {
    expect(isSectionOpen({}, "levels", false, false)).toBe(false);
    expect(isSectionOpen({}, "levels", true, false)).toBe(true);
    expect(isSectionOpen({}, "levels", false, true)).toBe(true);
    expect(isSectionOpen({ levels: true }, "levels", false, false)).toBe(true);
    expect(isSectionOpen({ levels: false }, "levels", true, true)).toBe(false);
    expect(isSectionOpen({ curves: true }, "levels", false, false)).toBe(false);
  });

  it("count an op as changed when any param is off its default", () => {
    const levels = createOpInstance("levels");
    expect(isModified(levels)).toBe(false);
    expect(isModified({ ...levels, params: { ...levels.params, gamma: 1.2 } })).toBe(true);
    const curves = createOpInstance("curves");
    // An equal but new curve value is still the default.
    expect(isModified({ ...curves, params: { curves: { ...IDENTITY_CURVES, master: [...IDENTITY_CURVES.master] } } })).toBe(false);
  });
});
