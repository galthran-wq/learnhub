// The PC reader (M3): a virtualized pdf.js reader (spike S7) with the ui-v3 interface: classic toolbar (contents,
// highlights, page, zoom, layout, bookmarks), highlights with an inline comment box, margin note cards, "Note here"
// in the margin, the tutor's page annotations, the iPad ink overlay and a back stack.
// Layout: single pages or two-up spreads (Auto decides from the pane width), scrolled or flipped a row at a time.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { BookOpen, Bookmark, Check, ChevronLeft, ChevronRight, File, Highlighter, ListTree, Minus, Plus, Sparkles, SquarePen } from "lucide-react";
import { api, fileUrl, type SourceInfo } from "@/lib/api";
import { annotationsFile, annRefs, COLOR_BG, type Ann, type Annotation, type Color } from "@/lib/annotations";
import { addQuote, chat, walkStep } from "@/lib/chat";
import { useFile, useRecords, useTree } from "@/lib/data";
import { SourceDoc } from "@/lib/doc";
import type { Rect } from "@/lib/glyphs";
import { lhSource } from "@/lib/lhlink";
import { quoteFromSelection, type Quote } from "@/lib/normalize";
import { autoTwoUp, fitZoom as fitZoomFor, layout as layoutRows, loadPrefs, makeRows, PAD_X, rowAt, SPREAD_GAP, savePrefs, sideFor, typical, type Geometry, type ViewPrefs } from "@/lib/spread";
import { createNote } from "@/lib/noteOps";
import { openTarget } from "@/lib/open";
import { useProject } from "@/lib/project";
import { useStore } from "@/lib/store";
import { inkHost } from "@/lib/host";
import { round, scrollport, useInkScroller, usePinch } from "@/lib/ink";
import { toast } from "@/lib/toast";
import { clean, cn, newId, nowIso } from "@/lib/utils";
import { pushBack, readers, readerState, shownTabs, updateView, useLayout, type Pane, type QuoteHints, type ReaderHandle } from "@/lib/workspace";
import { PaneBar } from "../PaneBar";
import { InkFloating } from "../InkTools";
import { Button, Spinner, Tip, popoverCls } from "../ui";
import { PageView } from "./PageView";
import { AnnLayer, CrossArrows, qkey, type Geo } from "./AnnLayer";
import { HighlightList, NoteBox, Toc } from "./Side";
import { WalkPill } from "./WalkPill";

/**
 * `active`: the pane shows this book. Readers stay mounted (hidden) while their pane shows another view, so coming
 * back is instant: same scroll offset, zoom, layout and rendered pages (Workspace keeps the last few per pane).
 */
interface Props { pane: Pane; project: string; source: SourceInfo; active?: boolean }
type Sel = { page: number; quote: Quote; rect: DOMRect };

/** Where a released reader was (page, offset, zoom), so reopening it puts you back there. */
const lastSpot = new Map<string, { page: number; y: number; zoom: number; fit: boolean; nav: string }>();

export function Reader({ pane, project, source, active = true }: Props) {
  const d = useProject();
  const [doc, setDoc] = useState<SourceDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoomState] = useState(1);
  const [fit, setFit] = useState(true);
  const [scroll, setScroll] = useState({ top: 0, height: 800, width: 900 });
  const [side, setSide] = useState<null | "toc" | "highlights">(null);
  const [sel, setSel] = useState<Sel | null>(null);
  const [openHl, setOpenHl] = useState<string | null>(null);
  const [hover, setHover] = useState<null | { id: string; text: string; x: number; y: number }>(null);
  // the highlight the user last clicked or opened (cleared by a click elsewhere); a hovered comment box wins over it
  const [activeHl, setActiveHl] = useState<string | null>(null);
  const [ghost, setGhost] = useState<null | { page: number; y: number; top: number; side: "left" | "right" }>(null);
  const [annRects, setAnnRects] = useState<Record<string, { page: number; rects: Rect[] }>>({});
  const [noteRects, setNoteRects] = useState<Record<string, { page: number; rects: Rect[] }>>({});
  const [geo, setGeo] = useState<Geo>({ rects: new Map(), cols: new Map() });
  const [pageInput, setPageInput] = useState("");
  const editingPage = useRef(false); // the page field has focus: scrolling must not overwrite what is being typed
  const [flash, setFlash] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<ViewPrefs>(() => loadPrefs(project, source.id, source.pages ?? 1));
  const [autoTwo, setAutoTwo] = useState(false); // Auto's decision for this pane's width
  const [prow, setProw] = useState(0); // Pages mode: the row (page or spread) on screen
  const [edge, setEdge] = useState(0); // Pages mode: hovering the left (-1) or right (1) flip zone
  const scroller = useRef<HTMLDivElement>(null);
  const pending = useRef<{ page: number; y?: number } | null>(null);
  /** Pinch: page point (pt) that must stay at viewport point (vx, vy) after the next layout. */
  const anchor = useRef<{ n: number; px: number; py: number; vx: number; vy: number } | null>(null);
  const docRef = useRef<SourceDoc | null>(null); docRef.current = doc;
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const lastColor = useRef<Color>("yellow");
  const started = useRef(false);
  const id = source.id;
  const activeRef = useRef(active); activeRef.current = active;

  const { records: annotations, apply } = useRecords<Annotation>(project, annotationsFile(id));
  const { entries: inkEntries } = useTree(project, `ink/${id}/`);
  const { file: bmFile, setFile: setBmFile } = useFile(project, `bookmarks/${id}.json`);
  const anns = useStore(readerState, (s) => s.anns[id]) ?? EMPTY;
  const spot = useStore(readerState, (s) => s.spots[id]) ?? null;
  const walk = useStore(chat, (c) => c.walk);
  const tray = useStore(chat, (c) => c.tray.length);
  const layout = useLayout();
  const notes = useMemo(() => (d.notes ?? []).filter((n) => n.meta.anchor?.source === id), [d.notes, id]);

  // ---------------------------------------------------------------- open the PDF
  useEffect(() => {
    let cancelled = false;
    SourceDoc.open(id, source.blob, source.sizes).then((x) => { if (!cancelled) setDoc(x); }).catch((e) => !cancelled && setError(String(e?.message ?? e)));
    return () => { cancelled = true; };
  }, [id, source.blob, source.sizes]);

  // ---------------------------------------------------------------- layout
  const sizes = doc?.sizes;
  const pagesMode = prefs.nav === "pages";
  const twoFor = useCallback((auto: boolean) => (prefs.layout === "two" ? (docRef.current?.numPages ?? 2) > 1 : prefs.layout === "single" ? false : auto), [prefs.layout]);
  const two = twoFor(autoTwo);
  const rows = useMemo(() => makeRows(doc?.numPages ?? 0, two, prefs.cover), [doc, two, prefs.cover]);
  const marginW = sizes ? sideFor(two, scroll.width, zoom, typical(sizes)) : 0; // outer margin for note cards
  const narrow = marginW === 0;
  const G: Geometry | null = useMemo(() => (sizes && rows.length
    ? layoutRows({ sizes, rows, two, nav: prefs.nav, zoom, width: scroll.width, height: scroll.height, side: marginW, current: prow })
    : null), [sizes, rows, two, prefs.nav, zoom, scroll.width, scroll.height, marginW, prow]);
  const tops = useMemo(() => G?.tops ?? [], [G]); // per page, content px
  const total = G?.height ?? 0;
  const contentW = G?.width ?? scroll.width;
  const pageLeft = useCallback((n: number) => G?.lefts[n - 1] ?? PAD_X, [G]);
  /** The px free beyond a page's left and right edges: to the content's edges, or to the middle of a spread's gutter. */
  const roomOf = (n: number): [number, number] => {
    const l = pageLeft(n), r = contentW - l - (sizes?.[n - 1]?.w ?? 0) * zoom;
    if (!two || !G) return [l, r];
    return G.sides[n - 1] === "left" ? [l, SPREAD_GAP / 2] : [SPREAD_GAP / 2, r];
  };
  const gRef = useRef(G); gRef.current = G;
  const navRef = useRef(prefs.nav); navRef.current = prefs.nav;
  const prowRef = useRef(prow); prowRef.current = prow;
  /** Fit zoom for a pane size: fit width when scrolling, the whole page or spread in Pages mode. */
  const fitFor = useCallback((w: number, h: number, isTwo = two) => (docRef.current ? fitZoomFor({ sizes: docRef.current.sizes, two: isTwo, nav: prefs.nav, width: w, height: h }) : 1), [two, prefs.nav]);
  const sameRow = useCallback((a: number, b: number) => !!G && G.rowOf[a] === G.rowOf[b], [G]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el || !activeRef.current || el.clientWidth < 100) return; // hidden: keep the last real geometry
    setScroll((s) => (s.top === el.scrollTop && s.height === el.clientHeight && s.width === el.clientWidth ? s : { top: el.scrollTop, height: el.clientHeight, width: el.clientWidth }));
    setHover((h) => (h ? null : h));
  }, []);
  const fitRef = useRef({ fit, fitFor, twoFor, autoTwo }); fitRef.current = { fit, fitFor, twoFor, autoTwo };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth < 100) return;
      const f = fitRef.current, dd = docRef.current;
      let isTwo = f.twoFor(f.autoTwo);
      if (dd && started.current) {
        // each pane decides Auto from its own width (window resize, divider drag, chat panel)
        const auto = autoTwoUp(dd.sizes, el.clientWidth, f.autoTwo);
        if (auto !== f.autoTwo) {
          if (!pending.current) pending.current = position();
          setAutoTwo(auto);
          isTwo = f.twoFor(auto);
        }
      }
      onScroll();
      if (f.fit && started.current) setZoom(f.fitFor(el.clientWidth, el.clientHeight, isTwo), true);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc, onScroll]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Reading position: page and y (pt) one third down the viewport. */
  const position = useCallback(() => {
    const el = scroller.current, g = gRef.current;
    if (!el || !g) return null;
    const at = el.scrollTop + el.clientHeight / 3;
    const row = g.rows[navRef.current === "pages" ? Math.min(prowRef.current, g.rows.length - 1) : rowAt(g, at)];
    if (!row) return null;
    const page = row[0];
    return { page, y: Math.max(0, (at - g.tops[page - 1]) / zoomRef.current) };
  }, []);

  const scrollTo = useCallback((page: number, y?: number, smooth = false) => {
    const el = scroller.current, dd = docRef.current, g = gRef.current;
    // not laid out yet, or a re-layout (zoom, spread) is on its way with a position to restore: the newest target
    // replaces that position, or the restore would undo this jump right after it
    if (!el || !dd || !g || pending.current) { pending.current = { page, y }; return; }
    const p = Math.min(Math.max(1, page), dd.numPages);
    if (navRef.current === "pages") {
      const r = g.rowOf[p];
      if (r !== prowRef.current) { pending.current = { page: p, y }; prowRef.current = r; setProw(r); return; } // flip, then place
      // within the row: only matters when zoomed in past the viewport
      const end = y !== undefined && y >= 1e5;
      el.scrollTo({ top: y === undefined ? 0 : end ? el.scrollHeight : Math.max(0, g.tops[p - 1] + y * zoomRef.current - el.clientHeight / 3), left: end ? el.scrollWidth : y === undefined ? 0 : el.scrollLeft });
      return;
    }
    const top = y !== undefined ? g.tops[p - 1] + y * zoomRef.current - el.clientHeight / 3 : g.tops[p - 1] - 8;
    el.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
    if (!smooth) onScroll(); // page field, URL and virtual window follow now, not on a scroll event (late in WebKit)
  }, [onScroll]);

  // keep the reading position across zoom and layout changes; apply jumps requested before layout. After every
  // commit, not only when the geometry changes: a position left pending (a re-layout that changed nothing) would
  // otherwise be applied at some later layout change, as a delayed jump to an old spot.
  useLayoutEffect(() => {
    const an = anchor.current;
    if (an && G && scroller.current) {
      anchor.current = null;
      pending.current = null;
      const el = scroller.current;
      el.scrollLeft = Math.max(0, G.lefts[an.n - 1] + an.px * zoomRef.current - an.vx);
      el.scrollTop = Math.max(0, G.tops[an.n - 1] + an.py * zoomRef.current - an.vy);
      onScroll();
      return;
    }
    const a = pending.current;
    if (!a || !G || !scroller.current || scroller.current.clientWidth < 100) return; // hidden: keep it for later
    pending.current = null;
    scrollTo(a.page, a.y);
    onScroll();
  });

  function setZoom(z: number, isFit = false) {
    const clamped = Math.round(Math.min(4, Math.max(0.3, z)) * 1000) / 1000;
    if (Math.abs(clamped - zoomRef.current) < 0.002) { anchor.current = null; if (isFit !== fit) setFit(isFit); return; }
    if (!pending.current && !anchor.current) { const pos = position(); if (pos) pending.current = pos; }
    setFit(isFit);
    setZoomState(clamped);
  }

  /** Change the layout or navigation setting (remembered per source), keeping the reading position. */
  const setPrefs = (patch: Partial<ViewPrefs>) => {
    const next = { ...prefs, ...patch };
    if (next.layout === prefs.layout && next.cover === prefs.cover && next.nav === prefs.nav) return;
    if (!pending.current) pending.current = position();
    savePrefs(project, id, next);
    setPrefsState(next);
  };
  // after a layout change: Pages mode starts at fit page; otherwise keep fitting if we were
  const modeKey = `${two}|${prefs.nav}`;
  const lastMode = useRef("");
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!started.current || !el || lastMode.current === modeKey) return;
    const navChanged = lastMode.current.split("|")[1] !== prefs.nav;
    lastMode.current = modeKey;
    if (navChanged || fit) setZoom(fitFor(el.clientWidth, el.clientHeight), true);
  }, [modeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // first layout: Auto from the pane width, fit, then go to the requested page
  useLayoutEffect(() => {
    if (!doc || started.current || !scroller.current || !active || scroller.current.clientWidth < 100) return;
    started.current = true;
    const el = scroller.current;
    const nav = pane.view.kind === "source" ? pane.view.nav : undefined;
    const back = !nav ? lastSpot.get(`${pane.id}|${id}`) : undefined; // released earlier: restore page, offset, zoom
    const auto = autoTwoUp(doc.sizes, el.clientWidth);
    setAutoTwo(auto);
    const isTwo = twoFor(auto);
    lastMode.current = `${isTwo}|${prefs.nav}`;
    const keepZoom = back && !back.fit && back.nav === prefs.nav;
    const z = keepZoom ? back.zoom : fitFor(el.clientWidth, el.clientHeight, isTwo);
    zoomRef.current = z;
    setZoomState(z);
    if (keepZoom) setFit(false);
    setScroll({ top: 0, height: el.clientHeight, width: el.clientWidth });
    pending.current = back ? { page: back.page, y: back.y } : { page: nav?.page ?? (pane.view.kind === "source" ? pane.view.page : undefined) ?? 1, y: nav?.y };
    if (nav?.quote) setTimeout(() => void navigate(nav.page, nav.quote, { spot: true, noBack: true }), 50);
  }, [doc, active]); // eslint-disable-line react-hooks/exhaustive-deps

  // hidden ↔ shown: remember the exact scroll offset (display:none may drop it) and put it back
  const kept = useRef<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (!active) { kept.current = { top: scroll.top, left: el.scrollLeft }; return; }
    const k = kept.current;
    kept.current = null;
    if (k && (Math.abs(el.scrollTop - k.top) > 1 || Math.abs(el.scrollLeft - k.left) > 1)) { el.scrollTop = k.top; el.scrollLeft = k.left; }
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  // released (evicted, closed): keep where we were for the next time this pane opens the book
  const spotRef = useRef<() => void>(() => {});
  spotRef.current = () => { const p = started.current ? position() : null; if (p) lastSpot.set(`${pane.id}|${id}`, { ...p, zoom: zoomRef.current, fit, nav: prefs.nav }); };
  useEffect(() => {
    if (!active || !doc) return;
    const t = setTimeout(() => spotRef.current(), 300);
    return () => clearTimeout(t);
  }, [active, doc, scroll.top, zoom, prow, prefs]); // eslint-disable-line react-hooks/exhaustive-deps

  const curRow = !G ? 0 : pagesMode ? Math.min(prow, G.rows.length - 1) : rowAt(G, scroll.top + scroll.height / 3);
  const visible = useMemo(() => {
    if (!G) return [] as number[];
    if (pagesMode) return G.rows[curRow] ?? [];
    const first = rowAt(G, Math.max(0, scroll.top - scroll.height)), last = rowAt(G, scroll.top + 2 * scroll.height);
    return G.rows.slice(first, last + 1).flat();
  }, [G, pagesMode, curRow, scroll]);
  const curPage = G?.rows[curRow]?.[0] ?? 1;
  const curPageRef = useRef(curPage); curPageRef.current = curPage;

  // report the page (URL, last page on Home, the server's view_state)
  useEffect(() => {
    if (!doc || !active) return;
    if (!editingPage.current) setPageInput(String(curPage));
    const t = setTimeout(() => {
      updateView(pane.id, { page: curPage });
      localStorage.setItem(`lh.page.${project}.${id}`, String(curPage));
    }, 400);
    return () => clearTimeout(t);
  }, [curPage, doc, active, pane.id, project, id]);

  // ---------------------------------------------------------------- resolve highlights, note anchors, tutor markup
  useEffect(() => {
    if (!doc || !annotations) return;
    let cancelled = false;
    (async () => {
      const out: Record<string, { page: number; rects: Rect[] }> = {};
      for (const a of annotations) {
        if (!a.anchor) continue;
        const r = await doc.resolve({ exact: a.anchor.quote, prefix: a.anchor.prefix, suffix: a.anchor.suffix }, a.anchor.page).catch(() => null);
        // fall back to the cached rects when this engine cannot find the quote (0005)
        out[a.id] = r && r.page !== null && r.rects.length ? { page: r.page, rects: r.rects } : { page: a.anchor.page, rects: a.anchor.rects ?? [] };
      }
      if (!cancelled) setAnnRects(out);
    })();
    return () => { cancelled = true; };
  }, [doc, annotations]);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    (async () => {
      const out: Record<string, { page: number; rects: Rect[] }> = {};
      for (const n of notes) {
        const a = n.meta.anchor!;
        if (!a.quote) { out[n.path] = { page: a.page, rects: [] }; continue; }
        const r = await doc.resolve({ exact: a.quote, prefix: a.prefix, suffix: a.suffix }, a.page).catch(() => null);
        out[n.path] = r && r.page !== null ? { page: r.page, rects: r.rects } : { page: a.page, rects: [] };
      }
      if (!cancelled) setNoteRects(out);
    })();
    return () => { cancelled = true; };
  }, [doc, notes]);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    (async () => {
      const rects = new Map<string, Rect[]>();
      const cols = new Map<number, [number, number]>();
      for (const a of anns) for (const ref of annRefs(a)) {
        const k = qkey(ref.page, ref.quote);
        if (rects.has(k)) continue;
        const r = await doc.resolve({ exact: ref.quote }, ref.page).catch(() => null);
        if (r && r.page !== null && r.rects.length) {
          rects.set(k, r.rects);
          if (r.page !== ref.page) rects.set(`${k}|page`, [[r.page, 0, 0, 0]]);
          if (!cols.has(r.page)) cols.set(r.page, await column(doc, r.page));
        }
      }
      if (!cancelled) setGeo({ rects, cols });
    })();
    return () => { cancelled = true; };
  }, [doc, anns]);

  // ---------------------------------------------------------------- navigation
  /** A jump worth a back-stack entry: another page (scroll) or another spread (Pages). Flips are not pushed. */
  const isJump = useCallback((from: number, to: number) => {
    const g = gRef.current;
    return navRef.current === "pages" && g ? g.rowOf[from] !== g.rowOf[to] : from !== to;
  }, []);

  /** Scroll passages into view, clear of the walkthrough's step pill at the bottom while a walkthrough runs. */
  const reveal = useCallback((targets: { page: number; rects: Rect[] }[]) => {
    const el = scroller.current, g = gRef.current;
    if (!el || !g || !targets.length) return;
    // Pages: show the spread with the first passage; scroll within it only when zoomed in
    const first = targets.find((t) => t.rects.length);
    if (navRef.current === "pages" && first && g.rowOf[first.page] !== prowRef.current) { scrollTo(first.page, Math.min(...first.rects.map((r) => r[1]))); return; }
    const z = zoomRef.current;
    const spans = targets.filter((t) => t.rects.length).map((t) => ({ top: g.tops[t.page - 1] + Math.min(...t.rects.map((r) => r[1])) * z, bottom: g.tops[t.page - 1] + Math.max(...t.rects.map((r) => r[3])) * z }));
    if (!spans.length) return;
    let top = Math.min(...spans.map((s) => s.top)), bottom = Math.max(...spans.map((s) => s.bottom));
    const vh = el.clientHeight - (chat.get().walk ? PILL_CLEAR : 0);
    if (bottom - top > vh * 0.8) { top = spans[0].top; bottom = spans[0].bottom; }
    el.scrollTo({ top: Math.max(0, top - Math.max(48, (vh - (bottom - top)) * 0.35)), behavior: "smooth" });
  }, [scrollTo]);

  const navigate = useCallback(async (page: number, quote?: string, opts: { spot?: boolean; noBack?: boolean; smooth?: boolean; y?: number } & QuoteHints = {}) => {
    const dd = docRef.current;
    if (!dd) return { page, rects: null, status: "not_ready" };
    const from = position();
    let target = Math.min(Math.max(1, page), dd.numPages);
    let rects: Rect[] | null = null;
    let status = "ok";
    if (quote) {
      const r = await dd.resolve({ exact: quote, prefix: opts.prefix, suffix: opts.suffix }, target).catch(() => null);
      status = r?.status ?? "not_found";
      if (r && r.page !== null && r.rects.length) { target = r.page; rects = r.rects; }
      else if (opts.rects?.length) { rects = opts.rects; status = "fallback"; } // the server's rects (0005 fallback)
    }
    if (!opts.noBack && from && isJump(from.page, target) && !chat.get().walk)
      pushBack(pane.id, { view: { kind: "source", source: id, page: from.page }, label: "", sticky: false, scroll: { page: from.page, y: from.y } });
    if (rects) {
      // in a walkthrough the whole passage goes above the step pill (scroll mode; in Pages the pill moves aside)
      if (chat.get().walk && navRef.current === "scroll") reveal([{ page: target, rects }]);
      else scrollTo(target, rects[0][1], opts.smooth ?? true);
      if (opts.spot) {
        const s = { id: newId("spot"), page: target, rects };
        readerState.set((st) => ({ ...st, spots: { ...st.spots, [id]: s } }));
        if (!chat.get().walk) setTimeout(() => readerState.set((st) => (st.spots[id]?.id === s.id ? { ...st, spots: { ...st.spots, [id]: null } } : st)), 6000);
      }
    } else scrollTo(target, opts.y, opts.smooth ?? false);
    return { page: target, rects, status };
  }, [position, scrollTo, reveal, isJump, pane.id, id]);

  // a navigation request in the pane's view (lh:// links, chat page chips, client tools)
  const navSeq = active && pane.view.kind === "source" && pane.view.source === id ? pane.view.nav?.seq : undefined;
  useEffect(() => {
    if (!navSeq || !doc || !started.current || pane.view.kind !== "source" || !pane.view.nav) return;
    const nav = pane.view.nav;
    void navigate(nav.page, nav.quote, { spot: !!nav.quote, noBack: true, y: nav.y });
  }, [navSeq, doc]); // eslint-disable-line react-hooks/exhaustive-deps


  // ---------------------------------------------------------------- selection → quote
  const selectionQuote = useCallback(async (): Promise<{ page: number; quote: Quote } | null> => {
    const dd = docRef.current;
    const s = window.getSelection();
    if (!dd || !s || s.isCollapsed || !s.rangeCount) return null;
    const range = s.getRangeAt(0);
    const layerOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".textLayer") as HTMLElement | null;
    const startLayer = layerOf(range.startContainer);
    if (!startLayer || !scroller.current?.contains(startLayer)) return null;
    const page = Number(startLayer.dataset.page);
    const td = await dd.text(page);
    const offset = (node: Node, off: number, isEnd: boolean): number => {
      const el = node instanceof Element ? node : node.parentElement!;
      const span = el.closest("span[data-i]") as HTMLElement | null;
      if (span && node.nodeType === Node.TEXT_NODE) return td.starts[Number(span.dataset.i)] + off;
      if (span) return td.starts[Number(span.dataset.i)] + (off > 0 ? td.items[Number(span.dataset.i)].str.length : 0);
      const layer = layerOf(node);
      if (!layer || layer !== startLayer) return isEnd ? td.text.length : 0;
      const child = node.childNodes[off] ?? null;
      const spans = [...layer.querySelectorAll("span[data-i]")] as HTMLElement[];
      const next = child ? spans.find((x) => child === x || child.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING || child.contains(x)) : null;
      return next ? td.starts[Number(next.dataset.i)] : td.text.length;
    };
    const start = offset(range.startContainer, range.startOffset, false);
    const end = layerOf(range.endContainer) === startLayer ? offset(range.endContainer, range.endOffset, true) : td.text.length;
    if (end <= start) return null;
    const q = quoteFromSelection(td.text, start, end);
    if (!clean(q.exact)) return null;
    return { page, quote: { ...q, exact: clean(q.exact) } };
  }, []);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const h = () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const s = window.getSelection();
        if (!s || s.isCollapsed || !s.rangeCount || !scroller.current?.contains(s.anchorNode)) { setSel(null); return; }
        const q = await selectionQuote();
        if (q) setSel({ ...q, rect: s.getRangeAt(0).getBoundingClientRect() });
      }, 180);
    };
    document.addEventListener("selectionchange", h);
    return () => { document.removeEventListener("selectionchange", h); clearTimeout(t); };
  }, [selectionQuote]);
  const clearSel = () => { window.getSelection()?.removeAllRanges(); setSel(null); };

  // ---------------------------------------------------------------- actions
  const addHighlight = async () => {
    const dd = docRef.current;
    if (!sel || !dd) return;
    const r = await dd.resolve(sel.quote, sel.page);
    const page = r.page ?? sel.page;
    const hid = newId("ann");
    const record = {
      kind: "highlight", color: lastColor.current,
      anchor: { page, quote: sel.quote.exact, ...(sel.quote.prefix ? { prefix: sel.quote.prefix } : {}), ...(sel.quote.suffix ? { suffix: sel.quote.suffix } : {}), rects: r.rects },
      created: nowIso(), author: "you",
    };
    clearSel();
    setAnnRects((m) => ({ ...m, [hid]: { page, rects: r.rects } }));
    try { await apply([{ op: "add", id: hid, record }]); setOpenHl(hid); setActiveHl(hid); } catch (e) { toast(`Could not save the highlight: ${(e as Error).message}`); }
  };

  const quoteBody = (page: number, quote: string, extra = "") => `> ${quote.replace(/\n/g, " ")} [p. ${page}](${lhSource(id, page, quote)})\n\n${extra ? extra + "\n\n" : ""}`;
  const openNoteFromHere = (path: string) => openTarget({ kind: "note", path }, pane.id);

  const noteFromSelection = async () => {
    if (!sel) return;
    const { page, quote } = sel;
    clearSel();
    const path = await createNote(project, d.notePaths, { title: `Note on p. ${page}`, anchor: { source: id, page, quote: quote.exact, prefix: quote.prefix || undefined, suffix: quote.suffix || undefined }, body: quoteBody(page, quote.exact) });
    openNoteFromHere(path);
  };
  const askSelection = () => {
    if (!sel) return;
    addQuote({ source: id, page: sel.page, quote: sel.quote.exact, prefix: sel.quote.prefix, suffix: sel.quote.suffix });
    clearSel();
  };

  const noteHere = async (page: number, y: number) => {
    setGhost(null);
    const dd = docRef.current;
    const line = dd ? await lineAt(dd, page, y) : null;
    const path = await createNote(project, d.notePaths, { title: `Note on p. ${page}`, anchor: { source: id, page, ...(line ? { quote: line } : {}) } });
    openNoteFromHere(path);
  };

  const expand = async (a: Annotation, comment: string) => {
    const path = await createNote(project, d.notePaths, {
      title: `Note on p. ${a.anchor.page}`,
      anchor: { source: id, page: a.anchor.page, quote: a.anchor.quote, prefix: a.anchor.prefix, suffix: a.anchor.suffix },
      body: quoteBody(a.anchor.page, a.anchor.quote, comment),
    });
    await apply([{ op: "update", id: a.id, record: { note: path, ...(comment ? { comment } : {}) } }]).catch(() => {});
    openNoteFromHere(path);
  };

  const pages = doc?.numPages ?? source.pages ?? 1;
  const bookmarks: number[] = useMemo(() => { try { return bmFile ? JSON.parse(bmFile.text).pages ?? [] : []; } catch { return []; } }, [bmFile]);
  const toggleBookmark = async () => {
    const next = bookmarks.includes(curPage) ? bookmarks.filter((x) => x !== curPage) : [...bookmarks, curPage].sort((a, b) => a - b);
    const text = JSON.stringify({ v: 1, pages: next }) + "\n";
    try { const r = await api.write(project, `bookmarks/${id}.json`, text, bmFile?.sha ?? null, "application/json"); setBmFile({ text, sha: r.sha }); }
    catch { toast("Bookmarks changed elsewhere; try again."); }
  };
  const jump = (page: number, y?: number) => {
    const from = position();
    if (from && isJump(from.page, page)) pushBack(pane.id, { view: { kind: "source", source: id, page: from.page }, label: "", sticky: false, scroll: from });
    scrollTo(page, y);
  };
  /** Pages: turn to the next/previous row (not a jump: no back-stack entry). `end` lands at the row's end when zoomed in. */
  const flip = useCallback((dir: number, end = false) => {
    const g = gRef.current;
    if (!g) return false;
    const r = Math.min(g.rows.length - 1, Math.max(0, prowRef.current + dir));
    if (r === prowRef.current) return false;
    setSel(null);
    scrollTo(g.rows[r][0], end ? 1e6 : undefined);
    return true;
  }, [scrollTo]);
  const flipTo = useCallback((r: number) => { const g = gRef.current; if (g) flip(Math.min(g.rows.length - 1, Math.max(0, r)) - prowRef.current); }, [flip]);
  /** Toolbar ‹ ›: a flip in Pages mode, otherwise the next or previous row. */
  const step = (dir: number) => {
    if (pagesMode) { flip(dir); return; }
    const row = G?.rows[curRow + dir];
    if (row) jump(row[0]);
  };

  // ---------------------------------------------------------------- register for client tools and chat chips
  const handle = useRef<ReaderHandle | null>(null);
  handle.current = {
    paneId: pane.id, source: id,
    currentPage: () => position()?.page ?? 1,
    position,
    visiblePages: () => {
      const el = scroller.current;
      if (!el || !docRef.current) return [];
      const out: number[] = [];
      const g = gRef.current;
      if (!g) return out;
      if (navRef.current === "pages") return [...(g.rows[Math.min(prowRef.current, g.rows.length - 1)] ?? [])];
      for (let r = rowAt(g, el.scrollTop); r < g.rows.length && g.rowTop[r] < el.scrollTop + el.clientHeight; r++) out.push(...g.rows[r]);
      return out;
    },
    visibleRegions: () => {
      const el = scroller.current, dd = docRef.current;
      if (!el || !dd) return [];
      const z = zoomRef.current, r3 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
      const out: { page: number; top: number; bottom: number }[] = [];
      for (const page of handle.current!.visiblePages()) {
        const h = dd.sizes[page - 1].h * z;
        const top = r3((el.scrollTop - tops[page - 1]) / h), bottom = r3((el.scrollTop + el.clientHeight - tops[page - 1]) / h);
        if (bottom > top) out.push({ page, top, bottom });
      }
      return out;
    },
    activeAnnotation: () => {
      const aid = hover?.id ?? openHl ?? activeHl;
      const a = aid ? annotations?.find((x) => x.id === aid) : undefined;
      if (!a?.anchor) return null;
      return { id: a.id, quote: a.anchor.quote, ...(a.comment ? { comment: a.comment } : {}), page: annRects[a.id]?.page ?? a.anchor.page };
    },
    selection: () => (sel ? { page: sel.page, quote: sel.quote.exact, prefix: sel.quote.prefix, suffix: sel.quote.suffix } : null),
    navigate: (page, quote, opts) => navigate(page, quote, { ...opts }),
    resolve: async (page, quote, hints) => {
      const dd = docRef.current;
      if (!dd) return { page: null, rects: [], status: "not_ready" };
      const r = await dd.resolve({ exact: quote, prefix: hints?.prefix, suffix: hints?.suffix }, page);
      if ((r.page === null || !r.rects.length) && hints?.rects?.length) return { page, rects: hints.rects, status: "fallback" };
      return { page: r.page, rects: r.rects, status: r.status, start: r.start, end: r.end };
    },
    reveal,
  };
  useEffect(() => {
    if (!doc || !active) return;
    const key = pane.id;
    readers.set(key, { ...handle.current!, currentPage: () => handle.current!.currentPage(), visiblePages: () => handle.current!.visiblePages(), visibleRegions: () => handle.current!.visibleRegions(), activeAnnotation: () => handle.current!.activeAnnotation(), selection: () => handle.current!.selection(), navigate: (...a) => handle.current!.navigate(...a), resolve: (...a) => handle.current!.resolve(...a), reveal: (t) => handle.current!.reveal(t) });
    return () => { readers.delete(key); };
  }, [doc, active, pane.id]);

  // walkthrough keys: only the first reader pane reacts
  const firstReader = active && shownTabs(layout).find((p) => p.view.kind === "source")?.id === pane.id;
  useEffect(() => {
    if (!walk || !firstReader) return;
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea,[contenteditable=true]")) return;
      if (e.key === "ArrowRight") { e.preventDefault(); walkStep("next"); }
      if (e.key === "ArrowLeft") { e.preventDefault(); walkStep("prev"); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [walk, firstReader]);

  // ---------------------------------------------------------------- page interaction
  const hitAt = (e: React.MouseEvent, n: number) => {
    const el = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (e.clientX - el.left) / zoom, y = (e.clientY - el.top) / zoom;
    return annotations?.find((a) => annRects[a.id]?.page === n && annRects[a.id].rects.some(([x1, y1, x2, y2]) => x >= x1 && x <= x2 && y >= y1 - 1 && y <= y2 + 1));
  };
  const onPageClick = useCallback((e: React.MouseEvent, n: number) => {
    if (!window.getSelection()?.isCollapsed || (e.target as HTMLElement).closest("button")) return;
    const hit = hitAt(e, n);
    if (hit) { e.stopPropagation(); setHover(null); setOpenHl(hit.id); setActiveHl(hit.id); }
  }, [annotations, annRects, zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  const onPageMove = useCallback((e: React.MouseEvent, n: number) => {
    const hit = hitAt(e, n);
    (e.currentTarget as HTMLElement).style.cursor = hit ? "pointer" : "";
    if (hit?.comment) setHover({ id: hit.id, text: hit.comment, x: e.clientX, y: e.clientY }); else setHover((h) => (h ? null : h));
  }, [annotations, annRects, zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  // "+ Note here" hint in the outer margin (right of a single page; left or right of a spread's page)
  const onGutterMove = (e: React.MouseEvent) => {
    if (narrow || !G || !doc || (e.target as HTMLElement).closest("[data-note-card],[data-margin-note],.page")) { if (ghost && !(e.target as HTMLElement).closest("#margin-ghost")) setGhost(null); return; }
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - box.left, y = e.clientY - box.top;
    const keep = pagesMode ? 52 : 8; // in Pages mode the strip next to the page flips
    const hit = (G.rows[pagesMode ? curRow : rowAt(G, y)] ?? []).find((n) => {
      const pl = pageLeft(n), pw = doc.sizes[n - 1].w * zoom, ph = doc.sizes[n - 1].h * zoom;
      if (y < tops[n - 1] || y > tops[n - 1] + ph) return false;
      return G.sides[n - 1] === "left" ? x < pl - keep && x > pl - marginW : x > pl + pw + keep && x < pl + pw + marginW;
    });
    if (hit) setGhost({ page: hit, y: (y - tops[hit - 1]) / zoom, top: y, side: G.sides[hit - 1] });
    else if (ghost && !(e.target as HTMLElement).closest("#margin-ghost")) setGhost(null);
  };

  // ---------------------------------------------------------------- Pages mode: keys, wheel, swipe, edge zones
  const isActive = active && layout.sides[layout.focus] === pane.id;
  const keyCtx = useRef({ walk: !!walk, firstReader, isActive }); keyCtx.current = { walk: !!walk, firstReader, isActive };
  useEffect(() => {
    if (!pagesMode || !doc) return;
    const k = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !keyCtx.current.isActive) return;
      const t = e.target as HTMLElement;
      if (t.closest?.("input,textarea,select,[contenteditable=true],[contenteditable=''],.ProseMirror,[role=dialog],[role=menu]")) return;
      const arrows = e.key === "ArrowLeft" || e.key === "ArrowRight";
      if (arrows && keyCtx.current.walk && keyCtx.current.firstReader) return; // the walkthrough owns ← →
      if (e.key === " " && t.closest?.("button,a")) return;
      const g = gRef.current;
      if (!g) return;
      if (e.key === "Home") flipTo(0);
      else if (e.key === "End") flipTo(g.rows.length - 1);
      else if (e.key === "ArrowRight" || e.key === "PageDown" || (e.key === " " && !e.shiftKey)) flip(1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp" || (e.key === " " && e.shiftKey)) flip(-1);
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [pagesMode, doc, flip, flipTo]);

  // wheel and trackpad: pan while the zoomed row can move that way, flip once it is at the edge
  useEffect(() => {
    const el = scroller.current;
    if (!pagesMode || !el) return;
    let acc = 0, axis = "", last = 0, lastPan = 0, lockUntil = 0;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // pinch zoom
      const now = performance.now();
      const gap = now - last;
      last = now;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const d = (horiz ? e.deltaX : e.deltaY) * unit;
      if (!d) return;
      const max = horiz ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
      const pos = horiz ? el.scrollLeft : el.scrollTop;
      if (d > 0 ? pos < max - 1 : pos > 1) { lastPan = now; acc = 0; return; } // native pan
      e.preventDefault();
      // momentum after a flip or a pan into the edge does not flip again; a fresh gesture does
      if (now < lockUntil || now - lastPan < 250) { if (gap < 120) lockUntil = Math.max(lockUntil, now + 120); if (now - lastPan < 250) lastPan = now; return; }
      const ax = horiz ? "x" : "y";
      if (ax !== axis || gap > 300 || Math.sign(d) !== Math.sign(acc)) acc = 0;
      axis = ax;
      acc += d;
      if (Math.abs(acc) >= (horiz ? 40 : 60)) {
        const dir = acc > 0 ? 1 : -1;
        acc = 0;
        lockUntil = now + 380;
        flip(dir, dir < 0 && !horiz);
      }
    };
    // finger swipe: horizontal, at the edge of a zoomed row (or not zoomed), and not while selecting
    let start: { x: number; y: number; t: number; sl: number } | null = null;
    const onStart = (e: TouchEvent) => { start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now(), sl: el.scrollLeft } : null; };
    const onEnd = (e: TouchEvent) => {
      const s = start;
      start = null;
      if (!s || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - s.x, dy = e.changedTouches[0].clientY - s.y;
      if (Math.abs(dx) < 50 || Math.abs(dx) < 1.5 * Math.abs(dy) || performance.now() - s.t > 800) return;
      if (!window.getSelection()?.isCollapsed) return;
      const max = el.scrollWidth - el.clientWidth;
      if (dx < 0 ? s.sl < max - 1 : s.sl > 1) return; // that swipe panned
      flip(dx < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchend", onEnd, { passive: true });
    return () => { el.removeEventListener("wheel", onWheel); el.removeEventListener("touchstart", onStart); el.removeEventListener("touchend", onEnd); };
  }, [pagesMode, doc, flip]);

  /** The flip zone under a point: a thin strip at the outer edge of the row's pages (-1 left, 1 right, 0 none). */
  const edgeAt = (clientX: number, clientY: number) => {
    const el = scroller.current;
    if (!pagesMode || !el || !G || !doc) return 0;
    const row = G.rows[curRow];
    if (!row) return 0;
    const b = el.getBoundingClientRect();
    const x = clientX - b.left + el.scrollLeft, y = clientY - b.top + el.scrollTop;
    if (y < G.rowTop[curRow] - 24 || y > G.rowTop[curRow] + G.rowH[curRow] + 24) return 0;
    const l = Math.min(...row.map((n) => pageLeft(n))), r = Math.max(...row.map((n) => pageLeft(n) + doc.sizes[n - 1].w * zoom));
    const inner = Math.min(44, (r - l) * (row.length > 1 ? 0.03 : 0.06)); // thin: text near the edge stays selectable
    if (x >= l - 48 && x <= l + inner) return -1;
    if (x >= r - inner && x <= r + 48) return 1;
    return 0;
  };
  const down = useRef<{ x: number; y: number } | null>(null);
  const onViewerDown = (e: React.PointerEvent) => { down.current = { x: e.clientX, y: e.clientY }; };
  const onViewerClick = (e: React.MouseEvent) => {
    if (!pagesMode) return;
    const d0 = down.current;
    if (d0 && Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > 5) return; // a drag (text selection) never flips
    if (!window.getSelection()?.isCollapsed) return;
    if ((e.target as HTMLElement).closest("button,a,input,textarea,[data-note-card],[data-margin-note],#margin-ghost")) return;
    const z = edgeAt(e.clientX, e.clientY);
    if (z) flip(z);
  };
  const onViewerMove = (e: React.MouseEvent) => {
    if (!pagesMode) return;
    const z = e.buttons ? 0 : edgeAt(e.clientX, e.clientY);
    if (z !== edge) setEdge(z);
  };

  // Pages: warm the neighbouring rows (page objects and text) so a flip paints quickly
  useEffect(() => {
    if (!pagesMode || !doc || !G) return;
    const t = setTimeout(() => { for (const r of [curRow + 1, curRow - 1]) for (const n of G.rows[r] ?? []) { void doc.page(n); void doc.text(n).catch(() => {}); } }, 300);
    return () => clearTimeout(t);
  }, [pagesMode, doc, G, curRow]);

  const latestAi = useMemo(() => (annotations ?? []).filter((a) => a.kind === "ai").at(-1)?.id ?? null, [annotations]);
  const byPage = useMemo(() => {
    const m = new Map<number, Annotation[]>();
    for (const a of annotations ?? []) { const r = annRects[a.id]; if (r) (m.get(r.page) ?? m.set(r.page, []).get(r.page)!).push(a); }
    return m;
  }, [annotations, annRects]);
  const notesByPage = useMemo(() => {
    const m = new Map<number, { path: string; title: string; excerpt: string; rects: Rect[] }[]>();
    for (const n of notes) { const r = noteRects[n.path] ?? { page: n.meta.anchor!.page, rects: [] }; (m.get(r.page) ?? m.set(r.page, []).get(r.page)!).push({ path: n.path, title: n.meta.title, excerpt: n.excerpt, rects: r.rects }); }
    return m;
  }, [notes, noteRects]);
  const inkByPage = useMemo(() => {
    const m = new Map<number, string>();
    if (inkHost) return m; // the iPad app draws the live ink itself (0023)
    for (const e of inkEntries ?? []) { const mm = /\/(\d+)\.ink\.png$/.exec(e.path); if (mm) m.set(parseInt(mm[1], 10), fileUrl(project, e.path, e.sha)); }
    return m;
  }, [inkEntries, project]);

  // ---------------------------------------------------------------- iPad app: native ink over the pages (0023)
  const inkShas = useMemo(() => {
    if (!inkEntries) return null;
    const m: Record<string, string> = {};
    for (const e of inkEntries) if (e.path.endsWith(".pkdrawing")) m[e.path.slice(0, -".pkdrawing".length)] = e.sha;
    return m;
  }, [inkEntries]);
  const inkId = `reader:${pane.id}:${id}`;
  useInkScroller(inkId, scroller, () => {
    const el = scroller.current, g = gRef.current, dd = docRef.current;
    if (!active || !el || !g || !dd || el.clientWidth < 100 || !el.isConnected) return null;
    const z = zoomRef.current;
    const shown = navRef.current === "pages" ? g.rows[Math.min(prowRef.current, g.rows.length - 1)] ?? [] : null;
    const first = shown ? shown[0] : 1, last = shown ? shown[shown.length - 1] : dd.numPages;
    // a CSS transform on the page layer (a zoom gesture before its re-render) moves the pages: report where they
    // are on screen, in content px (call reportInkLayout() on every frame of such a gesture)
    const port = scrollport(el), layer = el.firstElementChild as HTMLElement | null;
    let k = 1, ox = 0, oy = 0;
    if (layer && layer.offsetWidth > 0 && getComputedStyle(layer).transform !== "none") {
      const lr = layer.getBoundingClientRect();
      k = lr.width / layer.offsetWidth;
      ox = lr.left - port.rect[0] + el.scrollLeft; // the layer sits at the content origin
      oy = lr.top - port.rect[1] + el.scrollTop;
    }
    const rects: number[] = [];
    for (let n = first; n <= last; n++) rects.push(round(ox + g.lefts[n - 1] * k), round(oy + g.tops[n - 1] * k), round(dd.sizes[n - 1].w * z * k), round(dd.sizes[n - 1].h * z * k));
    return { id: inkId, project, ...port, scale: round(z * k * 1e4) / 1e4, zoomable: true, pages: { prefix: `ink/${id}/`, first, rects }, surfaces: [], shas: inkShas };
  }, [G, zoom, active, prow, prefs.nav, inkShas, doc]);
  // the shell's pinch (fingers on the pages): zoom about the fingers, at most once a frame
  const pinch = useRef<{ z0: number; vx: number; vy: number; n: number; px: number; py: number; scale: number; raf: number } | null>(null);
  usePinch(inkId, (phase, scale, x, y) => {
    const el = scroller.current, g = gRef.current, dd = docRef.current;
    if (!el || !g || !dd) return;
    const b = el.getBoundingClientRect();
    const vx = x - b.left - el.clientLeft, vy = y - b.top - el.clientTop;
    if (phase === "begin" || !pinch.current) {
      const z0 = zoomRef.current, cx = vx + el.scrollLeft, cy = vy + el.scrollTop;
      const row = g.rows[navRef.current === "pages" ? Math.min(prowRef.current, g.rows.length - 1) : rowAt(g, cy)] ?? [1];
      const n = row.find((p) => cx < g.lefts[p - 1] + dd.sizes[p - 1].w * z0) ?? row[row.length - 1];
      pinch.current = { z0, vx, vy, n, px: (cx - g.lefts[n - 1]) / z0, py: (cy - g.tops[n - 1]) / z0, scale, raf: 0 };
    }
    const p = pinch.current;
    p.scale = scale; p.vx = vx; p.vy = vy;
    if (phase === "end") { cancelAnimationFrame(p.raf); pinch.current = null; }
    const applyNow = () => { p.raf = 0; anchor.current = { n: p.n, px: p.px, py: p.py, vx: p.vx, vy: p.vy }; setZoom(p.z0 * p.scale); };
    if (phase === "end") applyNow();
    else if (!p.raf) p.raf = requestAnimationFrame(applyNow);
  });

  const hlOpen = annotations?.find((a) => a.id === openHl) ?? null;
  const chapters = useMemo(() => (source.toc ?? []).filter((t) => t.level === 1 && t.page != null).map((t) => ({ title: t.title, page: t.page! })), [source.toc]);
  const compact = scroll.width < 640;

  const tools = (
    <>
      <Tip label="Contents"><Button size="icon-sm" variant={side === "toc" ? "subtle" : "ghost"} aria-label="Contents" data-toc-btn onClick={() => setSide((s) => (s === "toc" ? null : "toc"))}><ListTree /></Button></Tip>
      <Tip label="Highlights"><Button size="icon-sm" variant={side === "highlights" ? "subtle" : "ghost"} aria-label="Highlights" data-highlights-btn onClick={() => setSide((s) => (s === "highlights" ? null : "highlights"))}><Highlighter /></Button></Tip>
      <div className="ml-2 flex shrink-0 items-center gap-0.5">
          {!compact && <Button size="icon-sm" onClick={() => step(-1)} aria-label={two ? "Previous spread" : "Previous page"} data-prev-page><ChevronLeft /></Button>}
          <input aria-label="Page" data-page-input value={pageInput} inputMode="numeric" onChange={(e) => setPageInput(e.target.value)} onFocus={(e) => { editingPage.current = true; e.target.select(); }}
            onBlur={() => { editingPage.current = false; setPageInput(String(curPageRef.current)); }}
            onKeyDown={(e) => { if (e.key === "Enter") { jump(Math.max(1, Math.min(pages, Number(e.currentTarget.value) || 1))); e.currentTarget.blur(); } }}
            className="h-7 w-11 rounded-md border border-stone-200 bg-white text-center text-[13px] tabular-nums focus:border-indigo-400 focus:outline-none" />
          <span className="whitespace-nowrap px-1 text-[13px] tabular-nums text-stone-400">/ {pages}</span>
          {!compact && <Button size="icon-sm" onClick={() => step(1)} aria-label={two ? "Next spread" : "Next page"} data-next-page><ChevronRight /></Button>}
          {!compact && <>
          <div className="mx-1.5 h-5 w-px bg-stone-200" />
          <Button size="icon-sm" onClick={() => setZoom(zoom / 1.2)} aria-label="Zoom out"><Minus /></Button>
          <button onClick={() => setZoom(fitFor(scroll.width, scroll.height), true)} title={pagesMode ? "Fit page" : "Fit width"} data-zoom-label className={cn("h-7 w-12 rounded-md text-center text-[12.5px] tabular-nums", fit ? "text-stone-500" : "text-indigo-600 hover:bg-stone-100")}>{Math.round(zoom * 100)}%</button>
          <Button size="icon-sm" onClick={() => setZoom(zoom * 1.2)} aria-label="Zoom in"><Plus /></Button>
          </>}
      </div>
    </>
  );
  const isBm = bookmarks.includes(curPage);
  const seg = (on: boolean) => cn("flex-1 rounded-md px-2 py-1 text-[12.5px]", on ? "bg-white font-medium text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800");
  const viewMenu = (
    <Popover.Root>
      <Tip label="Page layout"><Popover.Trigger asChild><Button size="icon-sm" aria-label="Page layout" data-layout-btn>{two ? <BookOpen /> : <File />}</Button></Popover.Trigger></Tip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cn(popoverCls, "w-64 p-2.5")} data-layout-menu>
          <div className="px-0.5 pb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-stone-400">Layout</div>
          <div className="flex rounded-lg bg-stone-100 p-0.5">
            {(["auto", "single", "two"] as const).map((l) => <button key={l} data-layout={l} aria-pressed={prefs.layout === l} onClick={() => setPrefs({ layout: l })} className={seg(prefs.layout === l)}>{l === "auto" ? "Auto" : l === "single" ? "Single" : "Two-up"}</button>)}
          </div>
          {prefs.layout === "auto" && <div className="px-0.5 pt-1.5 text-[12px] leading-snug text-stone-500" data-auto-hint>{two ? "Two pages: this pane is wide enough." : "One page: two would be too small here."}</div>}
          <button data-cover aria-pressed={prefs.cover} disabled={prefs.layout === "single"} onClick={() => setPrefs({ cover: !prefs.cover })}
            className="mt-1.5 flex w-full items-start gap-2 rounded-md px-1 py-1.5 text-left hover:bg-stone-50 disabled:opacity-40 disabled:hover:bg-transparent">
            <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border", prefs.cover ? "border-indigo-500 bg-indigo-500 text-white" : "border-stone-300 bg-white")}>{prefs.cover && <Check className="size-3" strokeWidth={3} />}</span>
            <span className="text-[13px] leading-snug text-stone-800">Book cover<span className="block text-[12px] text-stone-500">{prefs.cover ? "Page 1 alone, then 2–3, 4–5" : "Pairs: 1–2, 3–4"}</span></span>
          </button>
          <div className="mx-0.5 my-2 h-px bg-stone-100" />
          <div className="px-0.5 pb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-stone-400">Navigation</div>
          <div className="flex rounded-lg bg-stone-100 p-0.5">
            {(["scroll", "pages"] as const).map((n) => <button key={n} data-nav-mode={n} aria-pressed={prefs.nav === n} onClick={() => setPrefs({ nav: n })} className={seg(prefs.nav === n)}>{n === "scroll" ? "Scroll" : "Pages"}</button>)}
          </div>
          {pagesMode && <div className="px-0.5 pt-1.5 text-[12px] leading-snug text-stone-500">Turn with ← →, Space, a swipe or the page edges.</div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
  const right = (
    <>{viewMenu}<Popover.Root>
      <Tip label="Bookmarks"><Popover.Trigger asChild><Button size="icon-sm" aria-label="Bookmarks" data-bookmarks-btn><Bookmark className={cn(isBm && "fill-amber-400 text-amber-500")} /></Button></Popover.Trigger></Tip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cn(popoverCls, "w-64")}>
          <button data-bookmark-toggle onClick={toggleBookmark} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13.5px] font-medium hover:bg-stone-100"><Bookmark className="size-4 text-stone-500" />{isBm ? `Remove bookmark on p. ${curPage}` : `Bookmark p. ${curPage}`}</button>
          <div className="mx-2 my-1 h-px bg-stone-100" />
          {bookmarks.length === 0 && <div className="px-2.5 py-2 text-[13px] text-stone-500">No bookmarks yet.</div>}
          {bookmarks.map((b) => {
            const ch = [...chapters].reverse().find((c) => c.page <= b);
            return (
              <Popover.Close asChild key={b}>
                <button data-bookmark={b} onClick={() => jump(b)} className="flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-stone-100">
                  <span className="flex-1 truncate">{ch?.title ?? "Front matter"}</span><span className="tabular-nums text-stone-400">p. {b}</span>
                </button>
              </Popover.Close>
            );
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root></>
  );

  const coarse = matchMedia("(pointer: coarse)").matches;
  return (
    <div className={cn("relative min-h-0 flex-1 flex-col", active ? "flex" : "hidden")} data-reader={id} data-active={active ? undefined : "false"} data-spread={two ? "two" : "single"} data-nav={prefs.nav} data-cover={two ? String(prefs.cover) : undefined}>
      {active && <PaneBar pane={pane} tools={tools} right={right} />}
      <div className="relative flex min-h-0 flex-1">
        {active && <InkFloating />}
        {side && (
          <aside className="absolute inset-y-0 left-0 z-20 flex w-72 flex-col border-r border-stone-200 bg-white shadow-xl xl:static xl:shadow-none" data-side={side}>
            <div className="mx-3 mb-1 mt-3 flex rounded-lg bg-stone-100 p-0.5 text-[12.5px]">
              {(["toc", "highlights"] as const).map((s) => <button key={s} onClick={() => setSide(s)} className={cn("flex-1 rounded-md py-1", side === s ? "bg-white font-medium shadow-sm" : "text-stone-500")}>{s === "toc" ? "Contents" : "Highlights"}</button>)}
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-6">
              {side === "toc"
                ? <Toc items={source.toc ?? []} current={curPage} onGo={(n) => { jump(n); if (coarse || scroll.width < 900) setSide(null); }} />
                : <HighlightList annotations={annotations ?? []} chapters={chapters} onGo={(a) => { setActiveHl(a.id); const r = annRects[a.id]; jump(r?.page ?? a.anchor.page, r?.rects[0]?.[1]); setFlash(a.id); setTimeout(() => setFlash(null), 2400); if (coarse || scroll.width < 900) setSide(null); }} />}
            </div>
          </aside>
        )}
        <div ref={scroller} onScroll={onScroll} onPointerDown={onViewerDown} onClick={(e) => { setActiveHl(null); onViewerClick(e); }} onMouseMove={onViewerMove} onMouseLeave={() => setEdge(0)}
          id={`viewer-${pane.id}`} data-viewer data-row={pagesMode ? curRow : undefined} className="min-w-0 flex-1 overflow-auto bg-stone-200/60 [-webkit-overflow-scrolling:touch]" style={{ overscrollBehavior: "contain" }}>
          {error ? <div className="p-8 text-center text-[13.5px] text-red-600">Could not open the PDF: {error}</div> : !doc ? <div className="flex h-full items-center justify-center"><Spinner /></div> : (
            <div className="relative" style={{ height: total, width: contentW }} onMouseMove={onGutterMove} onMouseLeave={() => setGhost(null)}>
              {visible.map((n) => (
                <PageView key={n} doc={doc} n={n} zoom={zoom} top={tops[n - 1]} left={pageLeft(n)} inkUrl={inkByPage.get(n)}
                  onClick={onPageClick} onMove={onPageMove} onLeave={() => setHover(null)}>
                  <PageOverlay n={n} zoom={zoom} w={doc.sizes[n - 1].w * zoom} h={doc.sizes[n - 1].h * zoom} narrow={narrow} side={G?.sides[n - 1] ?? "right"} room={roomOf(n)}
                    highlights={byPage.get(n) ?? EMPTY_A} rects={annRects} flash={flash}
                    notes={notesByPage.get(n) ?? []} spot={spot?.page === n ? spot : null} anns={anns} geo={geo}
                    onOpenNote={openNoteFromHere} />
                </PageView>
              ))}
              <CrossArrows anns={anns} geo={geo} tops={tops} left={pageLeft} sizes={doc.sizes} zoom={zoom} narrow={narrow} visible={visible} sameRow={sameRow} />
              {pagesMode && edge !== 0 && G && G.rows[curRow] && (() => {
                const row = G.rows[curRow];
                const x = edge < 0 ? Math.min(...row.map((n) => pageLeft(n))) - 26 : Math.max(...row.map((n) => pageLeft(n) + doc.sizes[n - 1].w * zoom)) + 26;
                return (
                  <div data-flip-hint={edge} className="pointer-events-none absolute z-20 flex h-16 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-stone-500 shadow-sm"
                    style={{ left: x, top: G.rowTop[curRow] + G.rowH[curRow] / 2 }}>
                    {edge < 0 ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
                  </div>
                );
              })()}
              {ghost && (
                <button id="margin-ghost" onClick={() => noteHere(ghost.page, ghost.y)}
                  className="absolute z-30 flex -translate-y-1/2 items-center gap-1 rounded-md border border-dashed border-stone-300 bg-white/80 px-2 py-0.5 text-[12px] text-stone-500 hover:border-stone-400 hover:text-stone-800"
                  style={ghost.side === "left" ? { left: pageLeft(ghost.page) - 24, top: ghost.top, transform: "translate(-100%, -50%)" } : { left: pageLeft(ghost.page) + doc.sizes[ghost.page - 1].w * zoom + 24, top: ghost.top }}>
                  <Plus className="size-3" />Note here
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {sel && (
        <div className="fixed z-40 flex gap-0.5 rounded-lg bg-stone-900 p-1 shadow-xl" id="sel-menu"
          style={{ top: Math.min(innerHeight - 56, Math.max(56, coarse ? sel.rect.bottom + 14 : sel.rect.top - 46)), left: Math.min(innerWidth - 360, Math.max(8, sel.rect.left + sel.rect.width / 2 - 170)) }}
          onMouseDown={(e) => e.preventDefault()}>
          <button id="sel-highlight" onClick={addHighlight} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><Highlighter className="size-3.5" />Highlight</button>
          <button id="sel-note" onClick={noteFromSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><SquarePen className="size-3.5" />New note</button>
          <button id="sel-ask" onClick={askSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><Sparkles className="size-3.5" />{tray ? `Add to question (${tray + 1})` : "Ask tutor"}</button>
        </div>
      )}
      {hover && !hlOpen && (
        <div id="hover-note" className="pointer-events-none fixed z-40 max-w-[260px] rounded-lg bg-stone-900 px-2.5 py-1.5 text-[12.5px] leading-snug text-white shadow-lg" style={{ top: hover.y + 16, left: Math.min(innerWidth - 270, hover.x + 8) }}>{hover.text}</div>
      )}
      {hlOpen && (
        <NoteBox key={hlOpen.id} a={hlOpen} focus={!coarse && !hlOpen.comment}
          onColor={(c) => { lastColor.current = c; void apply([{ op: "update", id: hlOpen.id, record: { color: c } }]); }}
          onClose={(comment) => { if (comment !== (hlOpen.comment ?? "")) void apply([{ op: "update", id: hlOpen.id, record: { comment } }]); setOpenHl(null); }}
          onDelete={() => { void apply([{ op: "delete", id: hlOpen.id }]); setOpenHl(null); setActiveHl(null); }}
          onExpand={(comment) => { setOpenHl(null); if (hlOpen.note && d.notePaths.has(hlOpen.note)) openNoteFromHere(hlOpen.note); else void expand(hlOpen, comment); }}
          onAsk={(comment) => { if (comment !== (hlOpen.comment ?? "")) void apply([{ op: "update", id: hlOpen.id, record: { comment } }]); setOpenHl(null); addQuote({ source: id, page: hlOpen.anchor.page, quote: hlOpen.anchor.quote }); }} />
      )}
      {walk && firstReader && <WalkPill viewer={scroller} target={latestAi} />}
    </div>
  );
}

const EMPTY: Ann[] = [];
const PILL_CLEAR = 72; // px at the bottom of the viewer kept for the walkthrough's step pill
const EMPTY_A: Annotation[] = [];

/** The text column of a page in pt (for routing arrows through the margin). */
async function column(doc: SourceDoc, n: number): Promise<[number, number]> {
  const td = await doc.text(n);
  const page = await doc.page(n);
  const vt = page.getViewport({ scale: 1 }).transform;
  let l = 1e9, r = -1e9;
  for (const it of td.rawItems) {
    if (!it.str?.trim()) continue;
    const x = vt[0] * it.transform[4] + vt[2] * it.transform[5] + vt[4];
    l = Math.min(l, x); r = Math.max(r, x + (it.width ?? 0) * Math.abs(vt[0] || 1));
  }
  const w = doc.sizes[n - 1].w;
  return r > l ? [l, r] : [w * 0.12, w * 0.88];
}

/** The text of the line nearest to y (pt) on a page, as a quote for a margin note's anchor. */
async function lineAt(doc: SourceDoc, n: number, y: number): Promise<string | null> {
  const td = await doc.text(n);
  const page = await doc.page(n);
  const vt = page.getViewport({ scale: 1 }).transform;
  const lines = new Map<number, { y: number; parts: { x: number; s: string }[] }>();
  for (const it of td.rawItems) {
    if (!it.str?.trim()) continue;
    const ly = vt[1] * it.transform[4] + vt[3] * it.transform[5] + vt[5];
    const x = vt[0] * it.transform[4] + vt[2] * it.transform[5] + vt[4];
    const k = Math.round(ly / 3);
    (lines.get(k) ?? lines.set(k, { y: ly, parts: [] }).get(k)!).parts.push({ x, s: it.str });
  }
  let best: { y: number; parts: { x: number; s: string }[] } | null = null;
  for (const l of lines.values()) if (!best || Math.abs(l.y - y - 6) < Math.abs(best.y - y - 6)) best = l;
  if (!best || Math.abs(best.y - y) > 60) return null;
  const text = clean(best.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(" "));
  return text.length >= 4 ? text : null;
}

type NoteCard = { path: string; title: string; excerpt: string; rects: Rect[] };
function PageOverlay({ n, zoom, w, h, narrow: narrowPane, side, room, highlights, rects, flash, notes, spot, anns, geo, onOpenNote }: {
  n: number; zoom: number; w: number; h: number; narrow: boolean; side: "left" | "right"; room: [number, number]; highlights: Annotation[]; rects: Record<string, { page: number; rects: Rect[] }>; flash: string | null;
  notes: NoteCard[]; spot: { id: string; rects: Rect[] } | null; anns: Ann[]; geo: Geo; onOpenNote: (path: string) => void;
}) {
  const [hoverNote, setHoverNote] = useState<string | null>(null);
  // compact cards inside the page when the outer margin can't hold a full card (260 px + 20 px gap)
  const narrow = narrowPane || (side === "left" ? room[0] : room[1]) < 284;
  const box = (r: Rect, pad = 0) => ({ left: r[0] * zoom - pad, top: r[1] * zoom - pad / 3, width: (r[2] - r[0]) * zoom + 2 * pad, height: (r[3] - r[1]) * zoom + (2 * pad) / 3 });
  // margin column: note cards and the tutor's margin notes, stacked so they never overlap
  const marginNotes = anns.flatMap((a) => {
    if (a.kind !== "margin_note") return [];
    const r = geo.rects.get(qkey(a.at.page, a.at.quote));
    const pg = geo.rects.get(qkey(a.at.page, a.at.quote) + "|page")?.[0]?.[0] ?? a.at.page;
    if (!r || pg !== n) return [];
    let t = 1e9, b = -1e9, rr = -1e9, ll = 1e9;
    for (const x of r) { t = Math.min(t, x[1]); b = Math.max(b, x[3]); rr = Math.max(rr, x[2]); ll = Math.min(ll, x[0]); }
    return [{ id: a.id, y: t * zoom - 4, est: 26 + Math.ceil(a.text.length / 30) * 18, kind: "ann" as const, text: a.text, anchor: { x: (side === "left" ? ll : rr) * zoom, y: ((t + b) / 2) * zoom } }];
  });
  const items = [
    ...notes.map((nt) => ({ id: nt.path, y: (nt.rects[0]?.[1] ?? 18) * zoom - 6, est: narrow ? 34 : 62, kind: "note" as const, note: nt })),
    ...marginNotes,
  ].sort((a, b) => a.y - b.y);
  let bottom = -1e9;
  const placed = items.map((g) => { const y = Math.max(g.y, bottom + 8); bottom = y + g.est; return { ...g, top: y }; });
  const hovered = notes.find((x) => x.path === hoverNote)?.rects;
  return (
    <>
      <div className="pointer-events-none absolute inset-0 z-[1]">
        {highlights.map((a) => (rects[a.id]?.rects ?? []).map((r, i) => (
          <div key={a.id + i} data-hl={a.id} data-hl-kind={a.kind} className={cn("absolute rounded-[2px] mix-blend-multiply", a.kind === "ai" && "hl-tutor", flash === a.id && "hl-flash")}
            style={{ ...box(r), background: a.kind === "ai" ? "var(--color-hl-ai)" : COLOR_BG[a.color] ?? COLOR_BG.yellow }} />
        )))}
        {spot?.rects.map((r, i) => <div key={spot.id + i} data-spot className="spot absolute rounded-[3px] mix-blend-multiply" style={box(r, 3)} />)}
        {notes.flatMap((nt) => nt.rects.map((r, i) => (
          <div key={nt.path + i} data-anchor={nt.path} className="absolute border-b-[1.5px] border-dotted border-stone-500/70" style={{ ...box(r), height: (r[3] - r[1]) * zoom + 1 }} />
        )))}
        {hovered?.map((r, i) => <div key={"hv" + i} className="absolute rounded-[2px] bg-amber-300/30" style={box(r)} />)}
      </div>
      <AnnLayer n={n} anns={anns} geo={geo} zoom={zoom} w={w} h={h} narrow={narrow} side={side} marginNotes={placed.filter((p) => p.kind === "ann") as never} roomL={room[0]} roomR={room[1]} />
      {placed.map((p) => p.kind === "note" ? (
        <button key={p.id} data-note-card={p.id} data-side={side} onClick={(e) => { e.stopPropagation(); onOpenNote(p.id); }}
          onMouseEnter={() => setHoverNote(p.id)} onMouseLeave={() => setHoverNote(null)}
          className={cn("card-in absolute z-[4] rounded-lg border border-stone-200 bg-white text-left shadow-sm transition hover:border-stone-300 hover:shadow-md",
            narrow ? cn(side === "left" ? "left-2" : "right-2", "max-w-[180px] px-2.5 py-1.5") : cn(side === "left" ? "right-[calc(100%+20px)]" : "left-[calc(100%+20px)]", "w-[260px] px-3 py-2"))}
          style={{ top: p.top }}>
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-stone-800"><SquarePen className="size-3.5 shrink-0 text-stone-400" /><span className="truncate">{p.note.title}</span></span>
          {!narrow && <span className="mt-0.5 block truncate text-[12.5px] text-stone-500">{p.note.excerpt || "Empty note"}</span>}
        </button>
      ) : (
        <div key={p.id} data-margin-note={p.id} data-side={side} className={cn("draw-fade absolute z-[4] rounded-md border border-violet-200 bg-violet-50/90 px-2.5 py-1.5 text-[12.5px] italic leading-snug text-violet-800",
          narrow ? (side === "left" ? "left-2 max-w-[170px]" : "right-2 max-w-[170px]") : side === "left" ? "right-[calc(100%+18px)] w-[220px]" : "left-[calc(100%+18px)] w-[220px]")} style={{ top: p.top }}>
          {p.text}
        </div>
      ))}
    </>
  );
}
