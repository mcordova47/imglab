/**
 * Undo/redo as a pure value: the past, the present and the future, each an
 * immutable snapshot. Every function returns a new History and never mutates.
 *
 * Grouping: an edit may carry a `group` key. Consecutive edits with the same key
 * replace the present instead of adding a step, so a whole slider drag is one
 * undo step. The group stays open until an edit with a different (or no) key,
 * an undo/redo, or `closeGroup`.
 */
export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
  /** The group of the step at `present`, while later edits with that key still merge into it. */
  readonly openGroup: string | null;
}

/** How many undo steps are kept. Documents are small (no pixels), so this is generous. */
export const DEFAULT_LIMIT = 200;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], openGroup: null };
}

/** Make `next` the present. Clears the redo future. */
export function record<T>(
  h: History<T>,
  next: T,
  group: string | null = null,
  limit = DEFAULT_LIMIT,
): History<T> {
  if (next === h.present) return h;
  if (group !== null && group === h.openGroup) {
    return { ...h, present: next, future: [] };
  }
  const past = [...h.past, h.present];
  return {
    past: past.length > limit ? past.slice(past.length - limit) : past,
    present: next,
    future: [],
    openGroup: group,
  };
}

/** End the open group, so the next edit is a new step even if it has the same key. */
export function closeGroup<T>(h: History<T>): History<T> {
  return h.openGroup === null ? h : { ...h, openGroup: null };
}

export const canUndo = <T>(h: History<T>) => h.past.length > 0;
export const canRedo = <T>(h: History<T>) => h.future.length > 0;

export function undo<T>(h: History<T>): History<T> {
  if (!canUndo(h)) return h;
  return {
    past: h.past.slice(0, -1),
    present: h.past[h.past.length - 1],
    future: [h.present, ...h.future],
    openGroup: null,
  };
}

export function redo<T>(h: History<T>): History<T> {
  if (!canRedo(h)) return h;
  return {
    past: [...h.past, h.present],
    present: h.future[0],
    future: h.future.slice(1),
    openGroup: null,
  };
}
