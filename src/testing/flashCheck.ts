/** One display pass, as the self-test watched it: its order, and how far it was from the expected image. */
export interface ShownFrame {
  seq: number;
  /** Largest channel difference (0–255) from what the screen should show once the undo has drawn. */
  worst: number;
}

/**
 * Frames that show an undone edit again after the screen had already shown it
 * undone: a flash. Frames before the first clean one are allowed (the undo can
 * take a frame or two to reach the screen); any later frame more than
 * `tolerance` away is a flash. `firstClean` is -1 if no frame was clean.
 */
export function flashedFrames(shown: readonly ShownFrame[], tolerance = 2): { firstClean: number; flashes: ShownFrame[] } {
  const ordered = [...shown].sort((a, b) => a.seq - b.seq);
  const firstClean = ordered.findIndex((s) => s.worst <= tolerance);
  const flashes = firstClean < 0 ? [] : ordered.slice(firstClean).filter((s) => s.worst > tolerance);
  return { firstClean, flashes };
}
