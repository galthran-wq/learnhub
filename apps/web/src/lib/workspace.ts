// The workspace (spec 12): tabs across the top, one or two of them on screen side by side. A tab is one file
// (a book, a note, a map, a collection) with its own back stack; Home is a pinned tab that is always there.
// Each side shows one tab; `focus` is the side that clicks, the palette and the URL go to. The layout (tabs, sides,
// focus, divider, recent order) is remembered per project in localStorage. The chat is a separate panel.
import { createStore, useStore } from "./store";
import type { LhTarget } from "./lhlink";
import type { Ann } from "./annotations";
import type { Rect } from "./glyphs";

export type View =
  | { kind: "home" }
  | { kind: "source"; source: string; page?: number; nav?: { page: number; quote?: string; y?: number; seq: number } }
  | { kind: "note"; path: string }
  | { kind: "map"; path: string }
  | { kind: "notebook"; path: string }
  | { kind: "collection"; name: string };

/** A back-pill entry. `tab`: back to that tab (a link switched tabs); else `view` + `scroll`: a spot in this book. */
export interface BackEntry { view: View; label: string; sticky: boolean; scroll?: { page: number; y: number }; tab?: string }
/** A tab (historically "pane": readers, notes and maps take it as `pane`). */
export interface Pane { id: string; view: View; back: BackEntry[] }
export type Tab = Pane;
export interface Layout {
  tabs: Pane[]; // tabs[0] is Home
  sides: string[]; // the tab id shown in each side (1 or 2)
  focus: number; // index into sides
  split: number; // the left side's share of the width
  recent: string[]; // tab ids, most recently shown first
}

export const HOME = "home";
export const sameView = (a: View, b: View) =>
  a.kind === b.kind && (a.kind === "home" || (a.kind === "source" && a.source === (b as { source: string }).source) ||
    (a.kind === "note" && a.path === (b as { path: string }).path) || (a.kind === "map" && a.path === (b as { path: string }).path) ||
    (a.kind === "notebook" && a.path === (b as { path: string }).path) ||
    (a.kind === "collection" && a.name === (b as { name: string }).name));

let navSeq = 1;
const newId = () => `t${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
const newTab = (view: View, id = newId()): Pane => ({ id, view, back: [] });
const homeTab = (): Pane => newTab({ kind: "home" }, HOME);
const key = (project: string) => `lh.layout.${project}`;
const stripNav = (v: View): View => (v.kind === "source" ? { kind: "source", source: v.source, page: v.page } : v);
const withNav = (v: View): View => (v.kind === "source" && v.page && !v.nav ? { ...v, nav: { page: v.page, seq: navSeq++ } } : v);
const fresh = (): Layout => ({ tabs: [homeTab()], sides: [HOME], focus: 0, split: 0.5, recent: [HOME] });

type Saved = { tabs?: { id: string; view: View }[]; sides?: string[]; focus?: number; split?: number; recent?: string[]; panes?: { view: View }[]; active?: number };
/** A saved layout, checked; also reads the older two-pane format ({panes, active, split}). */
function restore(project: string): Layout | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key(project)) ?? "null") as Saved | null;
    if (!raw) return null;
    const tabs: Pane[] = [homeTab()];
    let sides: string[] = [], focus = 0;
    const add = (v: View, id?: string) => {
      if (v.kind === "home") return HOME;
      const t = newTab(stripNav(v), id && id !== HOME && !tabs.some((x) => x.id === id) ? id : undefined);
      tabs.push(t);
      return t.id;
    };
    if (Array.isArray(raw.tabs)) {
      for (const t of raw.tabs) if (t?.view?.kind) add(t.view, t.id);
      sides = (raw.sides ?? []).filter((id, i, a) => tabs.some((t) => t.id === id) && a.indexOf(id) === i).slice(0, 2);
      focus = raw.focus ?? 0;
    } else if (Array.isArray(raw.panes) && raw.panes.length) {
      sides = raw.panes.slice(0, 2).map((p) => add(p.view));
      if (sides.length === 2 && sides[0] === sides[1]) sides = [sides[0]];
      focus = raw.active ?? 0;
    } else return null;
    if (!sides.length) sides = [HOME];
    const known = (id: string) => tabs.some((t) => t.id === id);
    const recent = [...sides, ...(raw.recent ?? []).filter(known), ...tabs.map((t) => t.id)].filter((id, i, a) => a.indexOf(id) === i);
    return { tabs, sides, focus: Math.max(0, Math.min(focus, sides.length - 1)), split: raw.split || 0.5, recent };
  } catch { return null; }
}

interface WsState { project: string | null; layout: Layout }
export const ws = createStore<WsState>({ project: null, layout: fresh() });

function save() {
  const { project, layout } = ws.get();
  if (!project) return;
  const { tabs, ...rest } = layout;
  localStorage.setItem(key(project), JSON.stringify({ ...rest, tabs: tabs.filter((t) => t.id !== HOME).map((t) => ({ id: t.id, view: stripNav(t.view) })) }));
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function setLayout(f: (l: Layout) => Layout) {
  ws.set((s) => ({ ...s, layout: f(s.layout) }));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 200);
}
/** Write the layout now (before the page goes away). */
export function flushLayout() { clearTimeout(saveTimer); save(); }
addEventListener("pagehide", flushLayout);

// ------------------------------------------------------------------------------------------------ reading the layout
export const useLayout = () => useStore(ws, (s) => s.layout);
export const tabById = (l: Layout, id: string) => l.tabs.find((t) => t.id === id);
/** The tabs on screen, left to right. */
export const shownTabs = (l: Layout = ws.get().layout) => l.sides.map((id) => tabById(l, id)!).filter(Boolean);
/** The focused tab (the one the URL, the palette and get_view_state follow). */
export const activePane = () => { const l = ws.get().layout; return tabById(l, l.sides[l.focus]) ?? l.tabs[0]; };
export const sideOf = (id: string, l: Layout = ws.get().layout) => l.sides.indexOf(id);
/** The tabs that are numbered and stepped through: everything but Home. */
export const docTabs = (l: Layout) => l.tabs.filter((t) => t.id !== HOME);
const touch = (recent: string[], id: string) => [id, ...recent.filter((x) => x !== id)];
/** The tab used most recently that is not on screen (and not in `except`), else Home. */
function lastHidden(l: Layout, except: string[] = []) {
  return l.recent.find((id) => id !== HOME && !l.sides.includes(id) && !except.includes(id) && tabById(l, id)) ?? HOME;
}
/** The tab showing a view: the focused one first, then one on screen, then any. */
export function findTab(view: View, l: Layout = ws.get().layout) {
  const f = tabById(l, l.sides[l.focus]);
  if (f && sameView(f.view, view)) return f;
  return shownTabs(l).find((t) => sameView(t.view, view)) ?? l.tabs.find((t) => sameView(t.view, view));
}

// ------------------------------------------------------------------------------------------------ changing it
/** Put tab `id` in side `side` (a tab shown in the other side swaps over) and focus that side. */
function place(l: Layout, id: string, side: number): Layout {
  const sides = [...l.sides];
  const other = sides.indexOf(id);
  if (other >= 0 && other !== side) sides[other] = sides[side];
  sides[side] = id;
  return { ...l, sides, focus: side, recent: touch(l.recent, id) };
}

/** Enter a project; `view` (from the URL) is shown in the focused side: its tab if open, else a new tab. */
export function enterProject(project: string, view: View) {
  if (ws.get().project !== project) {
    const restored = restore(project);
    ws.set({ project, layout: restored ?? fresh() });
    if (restored && view.kind === "home") return; // the bare project URL reopens the remembered layout
  }
  const l = ws.get().layout;
  const t = findTab(view, l);
  if (!t) { openInTab(view, { side: l.focus }); return; }
  const jump = view.kind === "source" && !!view.page && view.page !== (t.view as { page?: number }).page;
  const side = sideOf(t.id, l);
  if (side === l.focus && !jump) return;
  setLayout((x) => {
    let y = side >= 0 ? { ...x, focus: side, recent: touch(x.recent, t.id) } : place(x, t.id, x.focus);
    if (jump && view.kind === "source") y = { ...y, tabs: y.tabs.map((q) => (q.id === t.id ? { ...q, view: { ...view, nav: { page: view.page!, seq: navSeq++ } } } : q)) };
    return y;
  });
}

/** Show a tab (a click on it): where it is already on screen, else in the focused side. */
export function selectTab(id: string) {
  setLayout((l) => {
    if (!tabById(l, id)) return l;
    const s = l.sides.indexOf(id);
    return s >= 0 ? (s === l.focus && l.recent[0] === id ? l : { ...l, focus: s, recent: touch(l.recent, id) }) : place(l, id, l.focus);
  });
}
/** Alt+1–9 / ⌘1–9: the n-th tab after Home; 9 = the last. */
export function selectTabIndex(n: number) {
  const tabs = docTabs(ws.get().layout);
  const t = n >= 9 ? tabs[tabs.length - 1] : tabs[n - 1];
  if (t) selectTab(t.id);
}
/** Alt+[ / Alt+] / Ctrl+Tab: the previous or next tab, wrapping (from Home: the first or the last). */
export function stepTab(dir: number) {
  const l = ws.get().layout;
  const tabs = docTabs(l);
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === l.sides[l.focus]);
  const next = i < 0 ? (dir > 0 ? 0 : tabs.length - 1) : (i + dir + tabs.length) % tabs.length;
  selectTab(tabs[next].id);
}

/** Drop a dragged tab on a side. With one side this splits: the tab goes to `side`, what was shown (or, when that
 *  was this tab, the tab used last, else Home) to the other side. */
export function placeTab(id: string, side: number) {
  setLayout((l) => {
    if (!tabById(l, id)) return l;
    if (l.sides.length === 2) return place(l, id, side);
    const cur = l.sides[0];
    const other = cur === id ? lastHidden(l, [id]) : cur;
    if (other === id) return l;
    return { ...l, sides: side === 1 ? [other, id] : [id, other], focus: side, recent: touch(l.recent, id) };
  });
}

/** Open a view as a tab (its tab if one is open) and show it in `side` (default: the focused side). `back` entries go
 *  on that tab's back stack; `after`: where a new tab goes (default: after the focused tab). Returns the tab id. */
export function openInTab(view: View, opts: { side?: number; back?: BackEntry[]; after?: string } = {}) {
  let id = "";
  setLayout((l) => {
    const side = Math.min(opts.side ?? l.focus, l.sides.length - 1);
    let tabs = l.tabs;
    const t = findTab(view, l);
    if (t) {
      id = t.id;
      tabs = tabs.map((q) => (q.id !== t.id ? q : {
        ...q,
        view: view.kind === "source" && (view.nav || view.page) ? withNav(view) : q.view, // a jump; a bare pick keeps the spot
        back: opts.back?.length ? [...q.back, ...opts.back].slice(-20) : q.back,
      }));
    } else {
      const nt = { ...newTab(withNav(view)), back: opts.back ?? [] };
      id = nt.id;
      const after = tabs.findIndex((q) => q.id === (opts.after ?? l.sides[l.focus]));
      const at = Math.max(1, after >= 0 ? after + 1 : tabs.length);
      tabs = [...tabs.slice(0, at), nt, ...tabs.slice(at)];
    }
    return place({ ...l, tabs }, id, side);
  });
  return id;
}

/** A second tab of the same file (for reading two places of one book side by side), right after it. */
export function duplicateTab(id: string) {
  const t = tabById(ws.get().layout, id);
  if (!t || t.id === HOME) return;
  const nt = newTab(stripNav(t.view));
  setLayout((l) => {
    const i = l.tabs.findIndex((q) => q.id === id);
    return { ...l, tabs: [...l.tabs.slice(0, i + 1), nt, ...l.tabs.slice(i + 1)], recent: [...l.recent, nt.id] };
  });
  return nt.id;
}

/** Close a tab (not Home). Its side shows the tab used last, else Home; in a split with nothing else to show, the
 *  split closes. Back entries pointing at it go too. */
export function closeTab(id: string) {
  if (id === HOME) return;
  setLayout((l) => {
    if (!tabById(l, id)) return l;
    const tabs = l.tabs.filter((t) => t.id !== id).map((t) => (t.back.some((e) => e.tab === id) ? { ...t, back: t.back.filter((e) => e.tab !== id) } : t));
    const recent = l.recent.filter((x) => x !== id);
    const s = l.sides.indexOf(id);
    if (s < 0) return { ...l, tabs, recent };
    const next = lastHidden({ ...l, tabs, recent }, [id]);
    if (l.sides.length === 2 && next === HOME && l.sides[1 - s] !== HOME) return { ...l, tabs, recent, sides: [l.sides[1 - s]], focus: 0 };
    if (l.sides.length === 2 && next === l.sides[1 - s]) return { ...l, tabs, recent, sides: [next], focus: 0 };
    const sides = [...l.sides];
    sides[s] = next;
    return { ...l, tabs, sides, recent: touch(recent, next), focus: s };
  });
}
export function closeOtherTabs(id: string) {
  setLayout((l) => {
    const tabs = l.tabs.filter((t) => t.id === HOME || t.id === id).map((t) => ({ ...t, back: t.back.filter((e) => !e.tab || e.tab === HOME || e.tab === id) }));
    return { ...l, tabs, sides: [id], focus: 0, recent: l.recent.filter((x) => tabs.some((t) => t.id === x)) };
  });
}
/** Move a tab so it lands before the tab now at index `to` (tabs.length: the end). Home stays first. */
export function moveTab(id: string, to: number) {
  setLayout((l) => {
    const i = l.tabs.findIndex((t) => t.id === id);
    if (i <= 0) return l;
    const rest = l.tabs.filter((x) => x.id !== id);
    const at = Math.max(1, Math.min(rest.length, to > i ? to - 1 : to));
    if (at === i) return l;
    return { ...l, tabs: [...rest.slice(0, at), l.tabs[i], ...rest.slice(at)] };
  });
}

export function setFocus(side: number) {
  const l = ws.get().layout;
  if (l.focus !== side && side < l.sides.length) setLayout((x) => ({ ...x, focus: side, recent: touch(x.recent, x.sides[side]) }));
}
/** Split: the new right side shows `id`, else the tab used last, else Home, and gets the focus. */
export function split(id?: string) {
  setLayout((l) => {
    if (l.sides.length >= 2) return l;
    const other = id && id !== l.sides[0] ? id : lastHidden(l);
    if (other === l.sides[0]) return l;
    return { ...l, sides: [l.sides[0], other], focus: 1, recent: touch(l.recent, other) };
  });
}
/** Close side `i` of a split (its tab stays open in the bar). */
export function closePane(i: number) {
  setLayout((l) => (l.sides.length < 2 ? l : { ...l, sides: l.sides.filter((_, k) => k !== i), focus: 0 }));
}
export function toggleSplit() { if (ws.get().layout.sides.length === 2) closePane(1 - ws.get().layout.focus); else split(); }
export function swapPanes() {
  setLayout((l) => (l.sides.length < 2 ? l : { ...l, sides: [l.sides[1], l.sides[0]], focus: 1 - l.focus }));
}
export function setSplit(f: number) { setLayout((l) => ({ ...l, split: Math.min(0.8, Math.max(0.2, f)) })); }

/** Update a tab's view without navigating (the reader reports its page). */
export function updateView(id: string, patch: Partial<View>) {
  setLayout((l) => ({ ...l, tabs: l.tabs.map((p) => (p.id === id ? { ...p, view: { ...p.view, ...patch } as View } : p)) }));
}
/** Replace a tab's file (a note moved to another folder). */
export function setTabView(id: string, view: View) {
  setLayout((l) => ({ ...l, tabs: l.tabs.map((p) => (p.id === id ? { ...p, view } : p)) }));
}

/** Use the newest back entry of a tab: back to another tab (shown in this tab's side), or to a spot in this book. */
export function popBack(id: string) {
  const p = tabById(ws.get().layout, id);
  const e = p?.back[p.back.length - 1];
  if (!p || !e) return null;
  setLayout((x) => {
    const tabs = x.tabs.map((q) => (q.id !== id ? q : {
      ...q, back: q.back.slice(0, -1),
      view: !e.tab && e.scroll && q.view.kind === "source" ? { ...q.view, nav: { page: e.scroll.page, y: e.scroll.y, seq: navSeq++ } } : q.view,
    }));
    const y = { ...x, tabs };
    if (!e.tab || !tabById(y, e.tab)) return y;
    const s = y.sides.indexOf(id);
    return place(y, e.tab, s >= 0 ? s : y.focus);
  });
  return e;
}
/** Push a back-pill entry without changing the view (in-book jumps). */
export function pushBack(paneId: string, entry: BackEntry) {
  setLayout((l) => ({ ...l, tabs: l.tabs.map((p) => (p.id === paneId ? { ...p, back: [...p.back, entry].slice(-20) } : p)) }));
}
export function dropBack(id: string) { setLayout((x) => ({ ...x, tabs: x.tabs.map((q) => (q.id === id ? { ...q, back: [] } : q)) })); }

/** A view for an lh:// target (sources get a nav request so an open reader jumps and highlights). */
export function viewFor(t: LhTarget): View {
  if (t.kind === "source") return { kind: "source", source: t.source, page: t.page, nav: { page: t.page, quote: t.quote, seq: navSeq++ } };
  if (t.kind === "note") return { kind: "note", path: t.path };
  if (t.kind === "notebook") return { kind: "notebook", path: t.path };
  return { kind: "map", path: t.path };
}
export const navView = (source: string, page: number, quote?: string): View => ({ kind: "source", source, page, nav: { page, quote, seq: navSeq++ } });

// ------------------------------------------------------------------------------------------------ shared reader state
/** Mounted readers, so client tools and chat page chips can drive them. */
export interface ReaderHandle {
  paneId: string;
  source: string;
  currentPage(): number;
  /** The reading position (page, y in pt one third down the viewport), for back-stack entries. */
  position?(): { page: number; y: number } | null;
  visiblePages(): number[];
  /** The on-screen part of each visible page, page-normalized 0..1 from the page's top (contract 11, `visible`). */
  visibleRegions(): { page: number; top: number; bottom: number }[];
  /** The highlight the user is on: hovered with its comment shown, open, or last clicked (contract 11). */
  activeAnnotation(): { id: string; quote: string; comment?: string; page: number } | null;
  selection(): { page: number; quote: string; prefix?: string; suffix?: string } | null;
  /** Scroll to a page/quote; resolves the quote (rects or null if not found). */
  navigate(page: number, quote?: string, opts?: { spot?: boolean } & QuoteHints): Promise<{ page: number; rects: Rect[] | null; status: string }>;
  resolve(page: number, quote: string, hints?: QuoteHints): Promise<{ page: number | null; rects: Rect[]; status: string; start?: number | null; end?: number | null }>;
  reveal(targets: { page: number; rects: Rect[] }[]): void;
}
/** Optional tie-breakers and fallback from the server (contract §Client tools): prefix/suffix of page text, rects (pt). */
export interface QuoteHints { prefix?: string; suffix?: string; rects?: Rect[] }
export const readers = new Map<string, ReaderHandle>();

interface ReaderState {
  anns: Record<string, Ann[]>; // transient tutor annotations per source
  spots: Record<string, { id: string; page: number; rects: Rect[] } | null>;
}
export const readerState = createStore<ReaderState>({ anns: {}, spots: {} });
