/** How often the app looks for updates at most. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether it's time to look for an update, given when a check last found none
 * (null if never). A clock that went backwards counts as due.
 */
export function isCheckDue(lastEmptyCheck: number | null, now: number): boolean {
  if (lastEmptyCheck === null || !Number.isFinite(lastEmptyCheck)) return true;
  const elapsed = now - lastEmptyCheck;
  return elapsed < 0 || elapsed >= CHECK_INTERVAL_MS;
}

/** Download progress as a whole percentage, or null while the size is unknown. */
export function percentDone(received: number, total: number | undefined): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.floor((received / total) * 100));
}
