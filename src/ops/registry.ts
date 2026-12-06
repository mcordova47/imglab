import type { OpDef } from "./types";

// Every `*.op.ts` file in this folder registers itself; no list to maintain.
const modules = import.meta.glob<{ default: OpDef }>("./*.op.ts", { eager: true });

export const opRegistry: ReadonlyMap<string, OpDef> = new Map(
  Object.values(modules).map((m) => [m.default.id, m.default]),
);

export function getOp(id: string): OpDef {
  const def = opRegistry.get(id);
  if (!def) throw new Error(`unknown op "${id}"`);
  return def;
}
