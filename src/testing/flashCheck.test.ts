import { describe, expect, it } from "vitest";
import { flashedFrames } from "./flashCheck";

const frames = (...worst: number[]) => worst.map((w, seq) => ({ seq, worst: w }));

describe("flashedFrames", () => {
  it("allows the undone edit to linger until the first clean frame", () => {
    expect(flashedFrames(frames(160, 160, 0, 1, 0))).toEqual({ firstClean: 2, flashes: [] });
  });

  it("reports a frame that shows the edit again after a clean one", () => {
    const { firstClean, flashes } = flashedFrames(frames(0, 1, 160, 0));
    expect(firstClean).toBe(0);
    expect(flashes).toEqual([{ seq: 2, worst: 160 }]);
  });

  it("orders frames by sequence, whatever order their reads arrived in", () => {
    const shown = [
      { seq: 2, worst: 0 },
      { seq: 0, worst: 160 },
      { seq: 1, worst: 0 },
    ];
    expect(flashedFrames(shown)).toEqual({ firstClean: 1, flashes: [] });
  });

  it("says when no frame was clean", () => {
    expect(flashedFrames(frames(160, 90)).firstClean).toBe(-1);
  });
});
