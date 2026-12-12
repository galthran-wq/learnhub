// The tab bar (spec 12), the app's only header: Home, the open tabs, and the palette (⌘K). Tabs are dragged with
// pointer events (mouse, finger or Pencil): along the bar to reorder, onto the left or right half of the content to
// show them side by side. Right-click or long-press opens a tab's menu (split, duplicate, close).
import { useEffect, useRef, useState } from "react";
import { BookOpen, LayoutGrid, Library, Search, Settings, SquareCode, SquarePen, Waypoints, X } from "lucide-react";
import { jobs, liveJobs, toggleJobs } from "@/lib/notebooks";
import { Spinner } from "./ui";
import { keyLabel } from "@/lib/commands";
import { coarse } from "@/lib/host";
import { useProject, viewTitle } from "@/lib/project";
import { createStore, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { closeOtherTabs, closeTab, docTabs, HOME, moveTab, placeTab, selectTab, useLayout, type Pane, type View } from "@/lib/workspace";
import { togglePalette } from "./Switcher";
import { Tip } from "./ui";

// The icon dictionary (ui-v4): BookOpen = a book, SquarePen = a note, Waypoints = a map, Library = a collection, SquareCode = a notebook,
// LayoutGrid = Home, Sparkles = the tutor. Each icon means one thing only.
export const kindIcon = (v: View | { kind: "settings" }, cls = "size-4") =>
  v.kind === "source" ? <BookOpen className={cls} /> : v.kind === "map" ? <Waypoints className={cls} /> : v.kind === "notebook" ? <SquareCode className={cls} /> : v.kind === "collection" ? <Library className={cls} />
    : v.kind === "home" ? <LayoutGrid className={cls} /> : v.kind === "settings" ? <Settings className={cls} /> : <SquarePen className={cls} />;

/** A tab being dragged: where the pointer is and what it is over (a spot in the bar, or a side of the content). */
export type DragOver = { kind: "bar"; index: number; x: number } | { kind: "side"; side: number } | null;
export const tabDrag = createStore<{ id: string; x: number; y: number; over: DragOver } | null>(null);

export function TabBar() {
  const d = useProject();
  const l = useLayout();
  const drag = useStore(tabDrag);
  const bar = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const two = l.sides.length === 2;
  const focused = l.sides[l.focus];
  const docs = docTabs(l);

  // ------------------------------------------------------------------ drag
  const press = useRef<{ id: string; x: number; y: number; pid: number; moved: boolean; timer?: ReturnType<typeof setTimeout>; menu?: boolean } | null>(null);
  const suppressClick = useRef(false);
  const overAt = (x: number, y: number): DragOver => {
    const b = bar.current?.getBoundingClientRect();
    const main = document.querySelector("#workspace main")?.getBoundingClientRect();
    if (b && y < b.bottom + 16) {
      const els = [...(strip.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])];
      const sb = strip.current!.getBoundingClientRect();
      let index = l.tabs.length, mark = els.length ? els[els.length - 1].getBoundingClientRect().right + 2 : sb.left;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (x < r.left + r.width / 2) { index = l.tabs.findIndex((t) => t.id === el.dataset.tab); mark = r.left - 2; break; }
      }
      return { kind: "bar", index, x: mark - sb.left };
    }
    if (main && y > b!.bottom + 24 && x >= main.left && x <= main.right && y <= main.bottom) {
      if (two) {
        const div = document.getElementById("pane-divider")?.getBoundingClientRect();
        return { kind: "side", side: x < (div ? div.left : main.left + main.width / 2) ? 0 : 1 };
      }
      return { kind: "side", side: x < main.left + main.width / 2 ? 0 : 1 };
    }
    return null;
  };
  const onDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-tab-close]")) return;
    const p = { id, x: e.clientX, y: e.clientY, pid: e.pointerId, moved: false } as NonNullable<typeof press.current>;
    if (e.pointerType !== "mouse") p.timer = setTimeout(() => { if (press.current === p && !p.moved) { p.menu = true; suppressClick.current = true; setMenu({ id, x: p.x, y: p.y + 12 }); } }, 550);
    press.current = p;
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
  };
  const onMove = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || p.pid !== e.pointerId || p.menu) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
    if (!p.moved) { p.moved = true; clearTimeout(p.timer); }
    if (p.id === HOME) return;
    tabDrag.set({ id: p.id, x: e.clientX, y: e.clientY, over: overAt(e.clientX, e.clientY) });
  };
  const onUp = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || p.pid !== e.pointerId) return;
    clearTimeout(p.timer);
    press.current = null;
    const dr = tabDrag.get();
    tabDrag.set(null);
    if (!p.moved) return; // a click (handled by onClick) or a long press (the menu)
    suppressClick.current = true;
    setTimeout(() => { suppressClick.current = false; }, 0);
    const over = dr?.over;
    if (!dr || !over) return;
    if (over.kind === "bar") moveTab(dr.id, over.index);
    else placeTab(dr.id, over.side);
  };
  const onCancel = () => { if (press.current) clearTimeout(press.current.timer); press.current = null; tabDrag.set(null); };

  // ------------------------------------------------------------------ menu
  useEffect(() => {
    if (!menu) return;
    const off = (e: Event) => { if (!(e.target as HTMLElement).closest?.("[data-tab-menu]")) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    setTimeout(() => addEventListener("pointerdown", off), 0);
    addEventListener("keydown", esc);
    return () => { removeEventListener("pointerdown", off); removeEventListener("keydown", esc); };
  }, [menu]);

  const tabTip = (t: Pane, i: number) => {
    const n = i < 8 ? i + 1 : i === docs.length - 1 ? 9 : 0; // Alt+9 is the last tab
    return n ? `${viewTitle(d, t.view)}  ${keyLabel(`Alt+${n}`)}` : viewTitle(d, t.view);
  };

  return (
    <div ref={bar} id="tabbar" role="tablist" aria-label="Open tabs"
      className={cn("relative z-40 flex shrink-0 select-none items-center gap-1.5 border-b border-stone-200 bg-chrome px-2", coarse ? "h-[52px]" : "h-[42px]")}>
      <Tip label="Home">
        <button data-tab-home aria-label="Home" role="tab" aria-selected={focused === HOME} data-side={l.sides.indexOf(HOME) >= 0 ? l.sides.indexOf(HOME) : undefined}
          onClick={() => selectTab(HOME)}
          className={cn("flex shrink-0 items-center justify-center rounded-lg text-stone-600 transition-colors hover:bg-stone-900/5 hover:text-stone-900", coarse ? "size-11" : "size-[30px]",
            l.sides.includes(HOME) && "bg-white text-stone-900 shadow-[var(--sh-sm)] hover:bg-white")}>
          <LayoutGrid className="size-[18px]" />
        </button>
      </Tip>
      <div ref={strip} className="relative flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {docs.map((t, i) => {
          const side = l.sides.indexOf(t.id);
          const isFocused = t.id === focused;
          const title = viewTitle(d, t.view);
          return (
            <Tip key={t.id} label={tabTip(t, i)}>
              <div data-tab={t.id} data-tab-title={title} role="tab" aria-selected={isFocused} data-active={isFocused ? "" : undefined} data-side={side >= 0 ? side : undefined}
                tabIndex={0}
                onPointerDown={(e) => onDown(e, t.id)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onLostPointerCapture={onCancel}
                onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } selectTab(t.id); }}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectTab(t.id); } }}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } }}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ id: t.id, x: e.clientX, y: e.clientY }); }}
                style={{ touchAction: "none" }}
                className={cn("group relative flex min-w-[76px] max-w-[220px] flex-[0_1_220px] cursor-default items-center gap-2 rounded-lg pl-2.5 pr-1.5 text-ui outline-none transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                  coarse ? "h-10" : "h-[30px]",
                  side >= 0 ? "bg-white text-stone-900 shadow-[var(--sh-sm)]" : "text-stone-700 hover:bg-stone-900/5 hover:text-stone-900",
                  drag?.id === t.id && "opacity-40")}>
                <span className={cn("shrink-0", side >= 0 ? "text-stone-900" : "text-stone-600")}>{kindIcon(t.view, "size-4")}</span>
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <button data-tab-close aria-label={`Close ${title}`} title={coarse ? undefined : `Close tab  ${keyLabel("Alt+W")}`}
                  onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}
                  className={cn("flex shrink-0 items-center justify-center rounded-md text-stone-500 hover:bg-stone-900/10 hover:text-stone-900", coarse ? "size-8" : "size-[22px]",
                    isFocused || coarse ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}>
                  <X className="size-3.5" />
                </button>
                {two && side >= 0 && <span aria-hidden className={cn("absolute inset-x-2.5 -bottom-[5px] h-[2px] rounded-full", isFocused ? "bg-accent" : "bg-accent-line")} />}
              </div>
            </Tip>
          );
        })}
        {drag?.over?.kind === "bar" && <span aria-hidden data-drop-mark className="pointer-events-none absolute inset-y-1.5 w-[2px] rounded-full bg-accent" style={{ left: drag.over.x }} />}
      </div>
      <JobsIndicator />
      <Tip label={`Search and commands  ${keyLabel("Mod+K")}`}>
        <button id="palette-btn" aria-label="Search and commands" onClick={togglePalette}
          className={cn("flex shrink-0 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-900/5 hover:text-stone-900", coarse ? "size-11" : "size-8")}>
          <Search className="size-[18px]" />
        </button>
      </Tip>

      {drag && (
        <div className="pointer-events-none fixed z-[80] flex max-w-[220px] items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-ui font-medium text-stone-800 shadow-lg ring-1 ring-stone-200"
          style={{ left: drag.x + 10, top: drag.y + 12 }} data-drag-ghost>
          {kindIcon(l.tabs.find((t) => t.id === drag.id)?.view ?? { kind: "home" }, "size-3.5")}
          <span className="truncate">{viewTitle(d, l.tabs.find((t) => t.id === drag.id)?.view ?? { kind: "home" })}</span>
        </div>
      )}
      {menu && <TabMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

function TabMenu({ id, x, y, onClose }: { id: string; x: number; y: number; onClose: () => void }) {
  const l = useLayout();
  const two = l.sides.length === 2;
  const side = l.sides.indexOf(id);
  const item = cn("flex w-full items-center justify-between gap-6 rounded-lg px-2 text-left text-ui text-stone-900 hover:bg-stone-900/5", coarse ? "min-h-11" : "min-h-8");
  const act = (f: () => void) => () => { f(); onClose(); };
  const otherSide = two ? (side >= 0 ? 1 - side : 1 - l.focus) : 1;
  return (
    <div data-tab-menu role="menu" className="card-in fixed z-[75] w-56 rounded-xl bg-white p-1.5 shadow-[var(--sh-lg)]"
      style={{ left: Math.min(x, innerWidth - 232), top: Math.min(y, innerHeight - 200) }}>
      <button role="menuitem" data-menu="split" className={item} onClick={act(() => placeTab(id, otherSide))}>{two ? (otherSide === 0 ? "Show on the left" : "Show on the right") : "Open in split"}</button>
      <div className="mx-1 my-1.5 h-px bg-stone-200" />
      <button role="menuitem" data-menu="close" className={item} onClick={act(() => closeTab(id))}>Close<kbd className="text-meta text-stone-500">{keyLabel("Alt+W")}</kbd></button>
      <button role="menuitem" data-menu="close-others" className={item} onClick={act(() => closeOtherTabs(id))}>Close other tabs</button>
    </div>
  );
}

/** Something runs in the background (a notebook build, a headless run): a quiet spinner and count that opens the
 *  jobs panel. Nothing shows when nothing runs. */
function JobsIndicator() {
  const n = useStore(jobs, (s) => liveJobs(s).length);
  if (!n) return null;
  const label = `${n} job${n === 1 ? "" : "s"} running`;
  return (
    <Tip label={label}>
      <button data-jobs-indicator aria-label={label} onClick={toggleJobs}
        className={cn("flex shrink-0 items-center gap-1.5 rounded-lg px-2 text-meta text-stone-600 hover:bg-stone-900/5 hover:text-stone-900", coarse ? "h-11" : "h-8")}>
        <Spinner className="size-3" /><span>{n}</span>
      </button>
    </Tip>
  );
}
