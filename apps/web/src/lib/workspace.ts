// The workspace: up to two panes side by side, each showing one view (a book, a note, a map, a collection or
// the project home), with its own back stack. The layout is remembered per project in localStorage.
// The chat is a separate side panel. In iPad panel mode there is one pane (the shell owns the layout).
import { createStore, useStore } from "./store";
import type { LhTarget } from "./lhlink";
import type { Ann } from "./annotations";
import type { Rect } from "./glyphs";

export type View =
  | { kind: "home" }
  | { kind: "source"; source: string; page?: number; nav?: { page: number; quote?: string; y?: number; seq: number } }
  | { kind: "note"; path: string }
  | { kind: "map"; path: string }
  | { kind: "collection"; name: string };

export interface BackEntry { view: View; label: string; sticky: boolean; scroll?: { page: number; y: number } }
export interface Pane { id: string; view: View; back: BackEntry[] }
export interface Layout { panes: Pane[]; active: number; split: number }

export const sameView = (a: View, b: View) =>
  a.kind === b.kind && (a.kind === "home" || (a.kind === "source" && a.source === (b as { source: string }).source) ||
    (a.kind === "note" && a.path === (b as { path: string }).path) || (a.kind === "map" && a.path === (b as { path: string }).path) ||
    (a.kind === "collection" && a.name === (b as { name: string }).name));

let navSeq = 1;
let paneSeq = 1;
const newPane = (view: View): Pane => ({ id: `pane${paneSeq++}`, view, back: [] });
const key = (project: string) => `lh.layout.${project}`;

function restore(project: string): Layout | null {
  try {
    const l = JSON.parse(localStorage.getItem(key(project)) ?? "null") as Layout | null;
    if (!l?.panes?.length) return null;
    return { panes: l.panes.slice(0, 2).map((p) => ({ ...newPane(stripNav(p.view)) })), active: Math.min(l.active ?? 0, l.panes.length - 1), split: l.split || 0.5 };
  } catch { return null; }
}
const stripNav = (v: View): View => (v.kind === "source" ? { kind: "source", source: v.source, page: v.page } : v);

interface WsState { project: string | null; layout: Layout }
export const ws = createStore<WsState>({ project: null, layout: { panes: [newPane({ kind: "home" })], active: 0, split: 0.5 } });

function save() {
  const { project, layout } = ws.get();
  if (!project) return;
  localStorage.setItem(key(project), JSON.stringify({ ...layout, panes: layout.panes.map((p) => ({ view: stripNav(p.view) })) }));
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function setLayout(f: (l: Layout) => Layout) {
  ws.set((s) => ({ ...s, layout: f(s.layout) }));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 200);
}

/** Enter a project; `view` (from the URL) goes into the active pane unless a pane shows it already. */
export function enterProject(project: string, view: View, single = false) {
  const cur = ws.get();
  if (cur.project !== project) {
    const restored = !single ? restore(project) : null;
    ws.set({ project, layout: restored ?? { panes: [newPane(view)], active: 0, split: 0.5 } });
    if (restored && view.kind === "home") return; // the bare project URL reopens the remembered layout
  }
  const l = ws.get().layout;
  // the active pane first: with the same book in both panes the URL is the active one's, not the first one's
  const i = sameView(l.panes[l.active].view, view) ? l.active : l.panes.findIndex((p) => sameView(p.view, view));
  if (i >= 0) {
    const p = l.panes[i];
    const jump = view.kind === "source" && !!view.page && view.page !== (p.view as { page?: number }).page;
    if (l.active === i && !jump) return;
    setLayout((x) => ({ ...x, active: i, panes: x.panes.map((q, k) => (k === i && jump && view.kind === "source" ? { ...q, view: { ...view, nav: { page: view.page!, seq: navSeq++ } } } : q)) }));
  } else setLayout((x) => ({ ...x, panes: x.panes.map((p, k) => (k === x.active ? { ...p, view: view.kind === "source" && view.page ? { ...view, nav: { page: view.page, seq: navSeq++ } } : view, back: [] } : p)) }));
}

export const useLayout = () => useStore(ws, (s) => s.layout);
export const activePane = () => ws.get().layout.panes[ws.get().layout.active];
export const paneIndex = (id: string) => ws.get().layout.panes.findIndex((p) => p.id === id);

export function setActive(i: number) { if (ws.get().layout.active !== i) setLayout((l) => ({ ...l, active: i })); }

/** Show a view in a pane. `back` pushes a back-pill entry for the pane's current view. */
export function showIn(i: number, view: View, back?: Omit<BackEntry, "view"> & { view?: View }) {
  setLayout((l) => {
    const panes = l.panes.map((p, k) => {
      if (k !== i) return p;
      const entry = back ? [...p.back, { ...back, view: back.view ?? p.view }].slice(-20) : p.back;
      return { ...p, view, back: entry };
    });
    return { ...l, panes, active: i };
  });
}

/** Update the pane's view without navigating (the reader reports its page). */
export function updateView(id: string, patch: Partial<View>) {
  setLayout((l) => ({ ...l, panes: l.panes.map((p) => (p.id === id ? { ...p, view: { ...p.view, ...patch } as View } : p)) }));
}

export function popBack(id: string) {
  const l = ws.get().layout;
  const p = l.panes.find((x) => x.id === id);
  const e = p?.back[p.back.length - 1];
  if (!p || !e) return null;
  setLayout((x) => ({ ...x, panes: x.panes.map((q) => (q.id === id ? { ...q, view: e.view.kind === "source" && e.scroll ? { ...e.view, nav: { page: e.scroll.page, y: e.scroll.y, seq: navSeq++ } } : e.view, back: q.back.slice(0, -1) } : q)) }));
  return e;
}
/** Push a back-pill entry without changing the view (in-book jumps). */
export function pushBack(paneId: string, entry: BackEntry) {
  setLayout((l) => ({ ...l, panes: l.panes.map((p) => (p.id === paneId ? { ...p, back: [...p.back, entry].slice(-20) } : p)) }));
}
export function dropBack(id: string) { setLayout((x) => ({ ...x, panes: x.panes.map((q) => (q.id === id ? { ...q, back: [] } : q)) })); }

export function split(view?: View) {
  setLayout((l) => {
    if (l.panes.length >= 2) return l;
    const v = view ?? stripNav(l.panes[l.active].view);
    return { ...l, panes: [...l.panes, newPane(v)], active: 1 };
  });
}
export function closePane(i: number) {
  setLayout((l) => (l.panes.length < 2 ? l : { ...l, panes: l.panes.filter((_, k) => k !== i), active: 0 }));
}
export function swapPanes() {
  setLayout((l) => (l.panes.length < 2 ? l : { ...l, panes: [l.panes[1], l.panes[0]], active: 1 - l.active }));
}
export function setSplit(f: number) { setLayout((l) => ({ ...l, split: Math.min(0.8, Math.max(0.2, f)) })); }

/** A view for an lh:// target (sources get a nav request so an open reader jumps and highlights). */
export function viewFor(t: LhTarget): View {
  if (t.kind === "source") return { kind: "source", source: t.source, page: t.page, nav: { page: t.page, quote: t.quote, seq: navSeq++ } };
  if (t.kind === "note") return { kind: "note", path: t.path };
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
