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
      // Several commands can share a shortcut (Delete clears a pixel selection if
      // there is one, else deletes the layer): the first that's enabled gets it.
      const matching = [...commands.values()].filter((c) => c.shortcut && matchesShortcut(e, c.shortcut));
      if (matching.length) {
        e.preventDefault();
        const c = matching.find((m) => m.enabled?.() ?? true);
        if (e.repeat || !c) return;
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
