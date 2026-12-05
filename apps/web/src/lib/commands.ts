// The command registry behind the ⌘K palette (spec 12): every action is a command with a title, an optional
// hotkey hint and either `run` or `children` (a second list, e.g. the models or the chats). Parts of the app register
// their commands while they are mounted; `query` commands make an item from what was typed ("42" → Go to page 42).
import { createStore } from "./store";

export interface Command {
  id: string;
  title: string;
  /** Section in the palette ("Tabs", "Tutor", "View", …). */
  group: string;
  /** Hotkey in portable form ("Mod+J", "Alt+W", "F"); shown with the platform's symbols. */
  keys?: string;
  hint?: string;
  keywords?: string;
  /** Marked as the current choice in a list of children (the model in use). */
  checked?: boolean;
  when?: () => boolean;
  run?: () => void | Promise<void>;
  children?: () => Command[] | Promise<Command[]>;
  /** A command made from the typed text, or null when it doesn't apply. */
  query?: (q: string) => Command | null;
}

export const commands = createStore<Command[]>([]);

/** Register commands (replacing ones with the same id); returns the unregister function. */
export function registerCommands(list: Command[]) {
  const ids = new Set(list.map((c) => c.id));
  commands.set((cs) => [...cs.filter((c) => !ids.has(c.id)), ...list]);
  return () => commands.set((cs) => cs.filter((c) => !ids.has(c.id) || !list.includes(c)));
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform) || /Macintosh/.test(navigator.userAgent);
/** "Mod+Shift+K" → "⌘⇧K" on a Mac, "Ctrl+Shift+K" elsewhere; "Alt+1" → "⌥1" / "Alt+1". */
export function keyLabel(keys: string) {
  const parts = keys.split("+");
  if (!isMac) return parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
  const sym: Record<string, string> = { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Esc: "Esc" };
  return parts.map((p) => sym[p] ?? p).join("");
}
