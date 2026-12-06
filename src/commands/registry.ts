import type { Command } from "./types";

const modules = import.meta.glob<{ default: Command[] }>("./*.command.ts", { eager: true });

export const commands: ReadonlyMap<string, Command> = new Map(
  Object.values(modules).flatMap((m) => m.default.map((c) => [c.id, c] as const)),
);

export function runCommand(id: string) {
  const c = commands.get(id);
  if (c && (c.enabled?.() ?? true)) c.run();
}

export function isEnabled(id: string): boolean {
  const c = commands.get(id);
  return !!c && (c.enabled?.() ?? true);
}

/** Does this keyboard event match a shortcut like "Mod+Shift+Z"? */
export function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut.split("+");
  const key = parts.pop()!.toLowerCase();
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return (
    e.key.toLowerCase() === key &&
    e.metaKey === mods.has("mod") &&
    e.shiftKey === mods.has("shift") &&
    e.altKey === mods.has("alt") &&
    e.ctrlKey === mods.has("ctrl")
  );
}
