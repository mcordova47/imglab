import { useEffect } from "react";
import { editor } from "../app/editor";
import { commands, matchesShortcut } from "../commands/registry";
import type { Command } from "../commands/types";
import { tools } from "../tools/registry";

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable ||
    t instanceof HTMLTextAreaElement ||
    (t instanceof HTMLInputElement && !["range", "checkbox", "button", "color"].includes(t.type)));

/** Routes key presses to command shortcuts and tool shortcuts. Mount once. */
export function useKeyboardShortcuts() {
  useEffect(() => {
    const held = new Map<string, Command>();

    const onDown = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      for (const c of commands.values()) {
        if (!c.shortcut || !matchesShortcut(e, c.shortcut)) continue;
        e.preventDefault();
        if (e.repeat || !(c.enabled?.() ?? true)) return;
        c.run();
        if (c.onRelease) held.set(e.key.toLowerCase(), c);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tool = tools.find((t) => t.shortcut?.toLowerCase() === e.key.toLowerCase());
      if (tool) {
        e.preventDefault();
        editor.activeTool.set(tool.id);
      }
    };

    const onUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const c = held.get(key);
      if (c) {
        held.delete(key);
        c.onRelease?.();
      }
    };

    // Releasing a held key while the window is unfocused never fires keyup.
    const onBlur = () => {
      held.forEach((c) => c.onRelease?.());
      held.clear();
    };

    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}
