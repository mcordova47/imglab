/**
 * A command is an action with an optional keyboard shortcut. Add a file
 * `src/commands/<area>.command.ts` that default-exports an array of
 * `defineCommand(...)`; the registry and keyboard handler pick it up.
 *
 * Shortcut syntax: modifiers joined with "+", then the key — e.g. "Mod+O",
 * "Mod+Shift+Z", "Mod+0", "\\". "Mod" is ⌘ on the Mac. A command with `onRelease`
 * is a hold action: `run` fires on key down (not repeated), `onRelease` on key up.
 */
export interface Command {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void | Promise<void>;
  onRelease?: () => void;
  /** When this returns false, the shortcut is ignored and toolbar buttons disable. */
  enabled?: () => boolean;
}

export const defineCommand = (c: Command): Command => c;
