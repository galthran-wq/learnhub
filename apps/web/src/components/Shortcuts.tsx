// The "?" overlay: every hotkey, grouped. On the iPad (coarse pointer, hardware keyboard) the tab keys use ⌘.
import { useEffect } from "react";
import { X } from "lucide-react";
import { keyLabel } from "@/lib/commands";
import { isIpad } from "@/lib/host";
import { createStore, useStore } from "@/lib/store";

export const shortcutsOpen = createStore(false);

const tab = (k: string) => (isIpad ? `Mod+${k}` : `Alt+${k}`);
const GROUPS: [string, [string, string][]][] = [
  ["Reader", [["G", "Go to page"], ["C", "Contents and highlights"], ["V", "View menu"], ["B", "Bookmark this page"], ["Alt+ArrowLeft", "Back"], ["Mod+=", "Zoom in"], ["Mod+-", "Zoom out"], ["Mod+0", "Fit"]]],
  ["Tutor", [["T", "Show or hide the tutor"], ["/", "Ask about this page"], ["Mod+J", "Show or hide the tutor"], ["Alt+J", "Float or dock the tutor"]]],
  ["Tabs", [[tab("1–9"), "Go to tab 1–9"], [isIpad ? "Ctrl+Tab" : "Alt+]", "Next tab"], [isIpad ? "Mod+Shift+[" : "Alt+[", "Previous tab"], [tab("W"), "Close tab"], ["Alt+\\", "Split view"]]],
  ["App", [["Mod+K", "Search files and commands"], ["Mod+,", "Settings"], ["F", "Full screen"], ["Esc", "Leave full screen, close"], ["?", "This list"]]],
];

export function Shortcuts() {
  const open = useStore(shortcutsOpen);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" || e.key === "?") { e.preventDefault(); e.stopPropagation(); shortcutsOpen.set(false); } };
    addEventListener("keydown", k, true);
    return () => removeEventListener("keydown", k, true);
  }, [open]);
  if (!open) return null;
  return (
    <div role="dialog" aria-label="Keyboard shortcuts" data-shortcuts className="fixed inset-0 z-[95] grid place-items-center bg-stone-900/30 p-6" onPointerDown={(e) => { if (e.target === e.currentTarget) shortcutsOpen.set(false); }}>
      <div className="card-in max-h-full w-[min(720px,100%)] overflow-auto rounded-2xl bg-white p-6 shadow-[var(--sh-lg)]">
        <div className="mb-4 flex items-center">
          <h2 className="text-section font-semibold text-stone-900">Keyboard shortcuts</h2>
          <div className="flex-1" />
          <button aria-label="Close" onClick={() => shortcutsOpen.set(false)} className="grid size-8 place-items-center rounded-lg text-stone-600 hover:bg-stone-900/5"><X className="size-4" /></button>
        </div>
        <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
          {GROUPS.map(([g, rows]) => (
            <section key={g}>
              <h3 className="mb-2 text-meta font-medium text-stone-500">{g}</h3>
              {rows.map(([k, l]) => (
                <div key={k + l} className="flex items-center justify-between gap-4 py-1 text-ui text-stone-900">
                  <span>{l}</span>
                  <kbd className="rounded-[5px] border border-b-2 border-stone-200 bg-stone-100 px-1.5 py-0.5 font-sans text-meta font-medium text-stone-600">{k.length === 1 ? k : keyLabel(k).replace("ArrowLeft", "←")}</kbd>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
