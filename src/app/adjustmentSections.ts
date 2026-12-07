import { getOp } from "../ops/registry";
import { paramEquals } from "../ops/types";
import type { OpInstance } from "../doc/layers";
import { Observable } from "./observable";

/**
 * Which adjustment sections are open in the Adjustments panel. Not part of the
 * document, so not undone. The user's own choices (by op kind, e.g. "levels") are
 * remembered across launches; a kind the user hasn't chosen for is open when the
 * adjustment has been changed from its defaults, and closed while untouched.
 */

export const SECTIONS_STORAGE_KEY = "imglab.adjustments.open";

export type SectionChoices = Readonly<Record<string, boolean>>;

function load(): SectionChoices {
  try {
    const v = JSON.parse(localStorage.getItem(SECTIONS_STORAGE_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The user's open/closed choices, by op kind. */
export const sectionChoices = new Observable<SectionChoices>(load());
sectionChoices.subscribe(() => localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(sectionChoices.get())));

export function setSectionOpen(opId: string, open: boolean) {
  sectionChoices.set({ ...sectionChoices.get(), [opId]: open });
}

/** Whether any of the op's params differs from its default. */
export function isModified(op: OpInstance): boolean {
  return getOp(op.opId).params.some((p) => !paramEquals(op.params[p.key] ?? p.default, p.default));
}

/**
 * Whether a section shows open: the user's choice for its kind if they made one,
 * else open when the adjustment is changed, or was changed earlier while this
 * layer stayed in the panel (`wasOpen`), so resetting a slider doesn't snap its
 * section shut under the pointer.
 */
export function isSectionOpen(choices: SectionChoices, opId: string, modified: boolean, wasOpen: boolean): boolean {
  return choices[opId] ?? (modified || wasOpen);
}
