import { expect, it } from "vitest";
import { defaultOps, groupLayer, rootGroup, withDefaultOps, type OpInstance } from "./layers";

it("adds the default adjustments a saved layer lacks, in their places", () => {
  const all = defaultOps().map((op) => op.opId);
  expect(all.slice(0, 5)).toEqual(["exposure", "brightness", "contrast", "levels", "curves"]);
  expect(all.slice(all.indexOf("blur"), all.indexOf("blur") + 3)).toEqual(["blur", "threshold", "invert"]);

  const old = (ops: readonly OpInstance[]) => ops.filter((op) => !["levels", "threshold", "invert"].includes(op.opId));
  const inner = groupLayer("inner", []);
  const saved = rootGroup([{ ...inner, ops: old(inner.ops) }]);
  const loaded = withDefaultOps({ ...saved, ops: old(saved.ops) });
  expect(loaded.ops.map((op) => op.opId)).toEqual(all);
  expect((loaded.children[0] as typeof inner).ops.map((op) => op.opId)).toEqual(all);
  // Existing ops keep their uids and identity.
  expect(loaded.ops[0]).toBe(saved.ops[0]);
  // Already complete: nothing changes.
  expect(withDefaultOps(loaded)).toBe(loaded);
});
