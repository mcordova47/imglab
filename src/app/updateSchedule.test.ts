import { describe, expect, it } from "vitest";
import { CHECK_INTERVAL_MS, isCheckDue, percentDone } from "./updateSchedule";

describe("isCheckDue", () => {
  const now = 1_800_000_000_000;

  it("is due when nothing was ever checked", () => {
    expect(isCheckDue(null, now)).toBe(true);
    expect(isCheckDue(NaN, now)).toBe(true);
  });

  it("waits a day after a check that found nothing", () => {
    expect(isCheckDue(now - 60_000, now)).toBe(false);
    expect(isCheckDue(now - CHECK_INTERVAL_MS + 1, now)).toBe(false);
    expect(isCheckDue(now - CHECK_INTERVAL_MS, now)).toBe(true);
  });

  it("is due if the clock went backwards", () => {
    expect(isCheckDue(now + 60_000, now)).toBe(true);
  });
});

describe("percentDone", () => {
  it("is unknown without a total", () => {
    expect(percentDone(10, undefined)).toBeNull();
    expect(percentDone(10, 0)).toBeNull();
  });

  it("rounds down and stops at 100", () => {
    expect(percentDone(1, 3)).toBe(33);
    expect(percentDone(5, 4)).toBe(100);
  });
});
