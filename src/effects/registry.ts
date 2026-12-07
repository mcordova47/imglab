import type { EffectDef } from "./types";

// Every `*.effect.ts` file in this folder registers itself; no list to maintain.
const modules = import.meta.glob<{ default: EffectDef }>("./*.effect.ts", { eager: true });

const registry = new Map<string, EffectDef>(Object.values(modules).map((m) => [m.default.kind, m.default]));

/** Every effect kind, in the order the Effects section lists them (behind first, then by `order`). */
export function effectDefs(): EffectDef[] {
  return [...registry.values()]
    .filter((d) => !hidden.has(d.kind))
    .sort((a, b) => (a.placement === b.placement ? a.order - b.order : a.placement === "behind" ? -1 : 1));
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
