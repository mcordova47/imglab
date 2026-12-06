import type { Tool } from "./types";

const modules = import.meta.glob<{ default: Tool }>("./*.tool.{ts,tsx}", { eager: true });

export const tools: readonly Tool[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

export function getTool(id: string): Tool {
  return tools.find((t) => t.id === id) ?? tools[0];
}
