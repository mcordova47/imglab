import type { EffectDef } from "./types";

// Every `*.effect.ts` file in this folder registers itself; no list to maintain.
const modules = import.meta.glob<{ default: EffectDef }>("./*.effect.ts", { eager: true });

const registry = new Map<string, EffectDef>(Object.values(modules).map((m) => [m.default.kind, m.default]));

/** Every effect kind, in the order the Effects section lists them (see `listOrder` in EffectDef). */
export function effectDefs(): EffectDef[] {
  const rank = (d: EffectDef) => d.listOrder ?? 1000 + (d.placement === "behind" ? 0 : 500) + d.order;
  return [...registry.values()].filter((d) => !hidden.has(d.kind)).sort((a, b) => rank(a) - rank(b));
}

export function findEffect(kind: string): EffectDef | null {
  return registry.get(kind) ?? null;
}

const hidden = new Set<string>();

/**
 * Register an effect that only tests use (not listed in the sidebar), e.g. an
 * inside-placement case before any shipping effect needs one.
 */
export function registerTestEffect(def: EffectDef) {
  registry.set(def.kind, def);
  hidden.add(def.kind);
}
