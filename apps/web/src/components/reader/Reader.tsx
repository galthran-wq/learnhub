// The reader (ui-v4): a virtualized pdf.js reader (spike S7) in focus mode. No toolbar by default: a small capsule
// (Contents, Back, the page field with the printed label, View, the Pencil slot, Tutor) appears on demand (the top
// edge, a tap, or a key). Highlights with a compact box, margin cards or markers (never over the text), the tutor's
// page annotations, the iPad ink overlay, a back stack, and smooth zoom (a CSS transform while the gesture runs,
// one re-render when it settles, anchored at the pointer).
// Layout: single pages or two-up spreads (Auto decides from the pane width), scrolled or flipped a row at a time.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowLeft, Bookmark, BookOpenText, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Highlighter, ListTree, Maximize, MessageSquareText, Minus, Plus, Sparkles, SquarePen, X } from "lucide-react";
import { api, fileUrl, type SourceInfo } from "@/lib/api";
import { annotationsFile, annRefs, COLOR_BG, type Ann, type Annotation, type Color } from "@/lib/annotations";
import { addQuote, chat, PAGE_QUOTE, setChatOpen, walkStep } from "@/lib/chat";
import { fromLabel, hasLabel, pageLabel, useLabels } from "@/lib/labels";
import { toggleFullscreen, toggleTutor, ui } from "@/lib/ui";
import { useKeyboardLift } from "@/lib/keyboard";
import { COLOR_SWATCH, COLORS } from "@/lib/annotations";
import { useFile, useRecords, useTree } from "@/lib/data";
import { SourceDoc } from "@/lib/doc";
import type { Rect } from "@/lib/glyphs";
import { lhSource } from "@/lib/lhlink";
import { quoteFromSelection, type Quote } from "@/lib/normalize";
import { autoTwoUp, fitZoom as fitZoomFor, layout as layoutRows, loadPrefs, makeRows, PAD_X, rowAt, SPREAD_GAP, savePrefs, sideFor, typical, type Geometry, type ViewPrefs } from "@/lib/spread";
import { createNote } from "@/lib/noteOps";
import { bookLang, setBookLang } from "@/lib/manage";
import { openTarget } from "@/lib/open";
import { useProject } from "@/lib/project";
import { useStore } from "@/lib/store";
import { coarse as coarseHost, inkHost } from "@/lib/host";
import { reportInkLayout, round, scrollport, useInkScroller, usePinch } from "@/lib/ink";
import { toast } from "@/lib/toast";
import { clean, cn, newId, nowIso } from "@/lib/utils";
import { popBack, pushBack, readers, readerState, shownTabs, updateView, useLayout, type Pane, type QuoteHints, type ReaderHandle } from "@/lib/workspace";
import { InkFloating, InkPencilButton } from "../InkTools";
import { Button, MenuItems, Spinner, Tip, popoverCls, type MenuItem } from "../ui";
import { registerCommands } from "@/lib/commands";
import { PageView } from "./PageView";
import { AnnLayer, CrossArrows, qkey, type Geo } from "./AnnLayer";
import { HighlightList, NoteBox, setPassageDrag, Toc } from "./Side";
import { WalkPill } from "./WalkPill";
import { SayButton } from "../Pronounce";

/**
 * `active`: the pane shows this book. Readers stay mounted (hidden) while their pane shows another view, so coming
 * back is instant: same scroll offset, zoom, layout and rendered pages (Workspace keeps the last few per pane).
 */
interface Props { pane: Pane; project: string; source: SourceInfo; active?: boolean }
type Sel = { page: number; quote: Quote; rect: DOMRect };
type FitKind = "width" | "page";
/** A zoom anchor: the point under the pointer (viewer px), and where it is on a page (page n, fractions of it). */
type Anchor = { x: number; y: number; X: number; Y: number; n: number; fx: number; fy: number };
const defaultFit = (nav: string): FitKind => (nav === "pages" ? "page" : "width");
const typingIn = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input,textarea,select,[contenteditable=true],[contenteditable=''],.ProseMirror,[role=dialog]");

/** Where a released reader was (page, offset, zoom), so reopening it puts you back there. */
const lastSpot = new Map<string, { page: number; y: number; zoom: number; fit: FitKind | null; nav: string }>();

export function Reader({ pane, project, source, active = true }: Props) {
  const d = useProject();
  const [doc, setDoc] = useState<SourceDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoomState] = useState(1);
  const [span, setSpan] = useState(1); // a zoom-out gesture's smallest scale so far (bucketed): widens the window
  const [fit, setFit] = useState<FitKind | null>("width");
  const [scroll, setScroll] = useState({ top: 0, height: 800, width: 900 });
  const [side, setSide] = useState<null | "toc" | "highlights">(null);
  const [chromeOn, setChromeOn] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const [readout, setReadout] = useState(0); // a counter: the page and zoom readout shows briefly when it changes
  const readoutEl = useRef<HTMLDivElement>(null);
  const readoutLift = useKeyboardLift(readoutEl); // above the iPad's keyboard or shortcut bar
  const chromeEl = useRef<HTMLDivElement>(null);
  const pageField = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null); // the page layer (scaled with a transform while zooming)
  const [sel, setSel] = useState<Sel | null>(null);
  const [openHl, setOpenHl] = useState<string | null>(null);
  const [hover, setHover] = useState<null | { id: string; text: string; x: number; y: number }>(null);
  // the highlight the user last clicked or opened (cleared by a click elsewhere); a hovered comment box wins over it
  const [activeHl, setActiveHl] = useState<string | null>(null);
  const [ghost, setGhost] = useState<null | { page: number; y: number; top: number; side: "left" | "right" }>(null);
  // the page menu (a right-click, or a two-finger trackpad click on the iPad, on a page or its margin): where it
  // opened, the page and y (pt) under it, and the selected passage it may highlight
  const [ctx, setCtx] = useState<null | { x: number; y: number; page: number; py: number; q: { page: number; quote: Quote } | null }>(null);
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

  // ---------------------------------------------------------------- the book's language (pronunciations)
  const [bookLangInfo, setBookLangInfo] = useState<{ lang: string; guessed: boolean } | null>(null);
  useEffect(() => {
    if (source.lang) { setBookLangInfo({ lang: source.lang, guessed: false }); return; }
    let cancelled = false;
    bookLang(project, id).then((x) => { if (!cancelled) setBookLangInfo(x); }).catch(() => {});
    return () => { cancelled = true; };
  }, [project, id, source.lang]);
  /** A highlight played from its box keeps a pronunciation in the language it was read in. */
  const pronounced = (a: Annotation, lang?: string) => {
    if (a.pronounce && (a.pronounce.lang ?? "") === (lang ?? "")) return;
    void apply([{ op: "update", id: a.id, record: { pronounce: lang ? { ...a.pronounce, lang } : { ...a.pronounce } } }]).catch((e) => toast(`Could not save the pronunciation: ${(e as Error).message}`));
  };
  /** Set the book's language ("" = guess it again); its pronunciations in the old language follow. */
  const changeLang = async (code: string) => {
    const old = bookLangInfo?.lang;
    try { await setBookLang(project, id, code); } catch (e) { toast(`Could not set the language: ${(e as Error).message}`); return; }
    const next = code ? { lang: code, guessed: false } : await bookLang(project, id).catch(() => null);
    if (!next) return;
    setBookLangInfo(next);
    if (next.lang === old) return;
    const ops = (annotations ?? []).filter((a) => a.pronounce && (a.pronounce.lang ?? old) === old).map((a) => ({ op: "update" as const, id: a.id, record: { pronounce: { ...a.pronounce, lang: next.lang } } }));
    if (ops.length) void apply(ops).catch(() => {});
  };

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
  const fitFor = useCallback((w: number, h: number, isTwo = two, kind: FitKind = defaultFit(prefs.nav)) => (docRef.current ? fitZoomFor({ sizes: docRef.current.sizes, two: isTwo, nav: kind === "page" ? "pages" : "scroll", width: w, height: h }) : 1), [two, prefs.nav]);
  const sameRow = useCallback((a: number, b: number) => !!G && G.rowOf[a] === G.rowOf[b], [G]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el || !activeRef.current || el.clientWidth < 100) return; // hidden: keep the last real geometry
    setScroll((s) => (s.top === el.scrollTop && s.height === el.clientHeight && s.width === el.clientWidth ? s : { top: el.scrollTop, height: el.clientHeight, width: el.clientWidth }));
    setHover((h) => (h ? null : h));
    setCtx((c) => (c ? null : c)); // the page menu would float over another spot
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
      if (f.fit && started.current) setZoom(f.fitFor(el.clientWidth, el.clientHeight, isTwo, f.fit), f.fit);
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
    const a = pending.current;
    if (!a || !G || !scroller.current || scroller.current.clientWidth < 100) return; // hidden: keep it for later
    pending.current = null;
    scrollTo(a.page, a.y);
    onScroll();
  });

  function setZoom(z: number, isFit: FitKind | null = null) {
    const clamped = Math.round(Math.min(4, Math.max(0.3, z)) * 1000) / 1000;
    if (Math.abs(clamped - zoomRef.current) < 0.002) { if (isFit !== fit) setFit(isFit); return; }
    if (!pending.current) { const pos = position(); if (pos) pending.current = pos; }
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
  // ---------------------------------------------------------------- smooth zoom
  // While a gesture runs (pinch, Ctrl/⌘ + wheel, ⌘±) only the page layer's CSS transform changes, anchored at the
  // pointer; ~150 ms after the last event the zoom is committed once: pages re-render at the new scale (the old
  // bitmap stays stretched until the sharp one is ready) and the anchor point is put back under the pointer.
  const zg = useRef<{ f: number; a: Anchor; fit?: FitKind; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const commitAnchor = useRef<(Anchor & { zoom: number }) | null>(null);
  // fingers still on the glass (a touch pinch, Safari's gesture events, the shell's pinch): no commit until they lift,
  // even when they hold still (a commit mid-gesture re-renders every page and re-lays the ink out under the fingers)
  const held = useRef({ on: false, at: 0 });
  const anchorAt = useCallback((cx?: number, cy?: number): Anchor | null => {
    const el = scroller.current, g = gRef.current, dd = docRef.current;
    if (!el || !g || !dd || !g.rows.length) return null;
    const r = el.getBoundingClientRect();
    const x = cx == null ? el.clientWidth / 2 : cx - r.left, y = cy == null ? el.clientHeight / 2 : cy - r.top;
    const X = el.scrollLeft + x, Y = el.scrollTop + y, z = zoomRef.current;
    const row = g.rows[navRef.current === "pages" ? Math.min(prowRef.current, g.rows.length - 1) : rowAt(g, Y)] ?? g.rows[0];
    let n = row[0];
    for (const k of row) if (X >= g.lefts[k - 1]) n = k;
    return { x, y, X, Y, n, fx: (X - g.lefts[n - 1]) / (dd.sizes[n - 1].w * z), fy: (Y - g.tops[n - 1]) / (dd.sizes[n - 1].h * z) };
  }, []);
  const clearTransform = () => { const L = layer.current?.style; if (L) { L.transition = "none"; L.transform = ""; L.transformOrigin = ""; } reportInkLayout(); };
  const previewZoom = useCallback((f: number, a: Anchor, animate: boolean) => {
    const cur = zg.current ?? (zg.current = { f: 1, a });
    cur.f = Math.min(4, Math.max(0.3, zoomRef.current * f)) / zoomRef.current;
    // zooming out: mount the pages coming into view before they show (buckets, so a gesture re-renders a few times)
    if (cur.f < 0.95) { const b = Math.pow(0.8, Math.ceil(Math.log(cur.f) / Math.log(0.8))); setSpan((s) => (b < s ? b : s)); }
    const L = layer.current?.style;
    if (L) {
      L.transition = animate ? "transform .16s cubic-bezier(.2,.7,.3,1)" : "none";
      L.transformOrigin = `${cur.a.X}px ${cur.a.Y}px`;
      L.transform = `scale(${cur.f})`;
    }
    reportInkLayout(); // the iPad app's ink follows the scaled page layer
    setSel(null); setHover(null);
  }, []);
  const commitZoom = useCallback(() => {
    const g = zg.current, el = scroller.current;
    // held: wait for the lift (a lost end event gives up after 10 s without a gesture step)
    if (g && held.current.on && performance.now() - held.current.at < 10_000) { g.timer = setTimeout(commitZoom, 150); return; }
    held.current.on = false;
    zg.current = null;
    if (!g || !el) { clearTransform(); return; }
    const f = fitRef.current;
    const z = Math.round(Math.min(4, Math.max(0.3, g.fit ? f.fitFor(el.clientWidth, el.clientHeight, f.twoFor(f.autoTwo), g.fit) : zoomRef.current * g.f)) * 1000) / 1000;
    setFit(g.fit ?? null);
    setSpan(1);
    if (Math.abs(z - zoomRef.current) < 0.002) { clearTransform(); return; }
    commitAnchor.current = { ...g.a, zoom: z };
    zoomRef.current = z;
    setZoomState(z);
    setReadout((n) => n + 1);
  }, []);
  /** A zoom gesture step (live): transform now, commit after the gesture settles. */
  const gestureZoom = useCallback((f: number, cx?: number, cy?: number) => {
    const a = zg.current?.a ?? anchorAt(cx, cy);
    if (!a) return;
    previewZoom((zg.current?.f ?? 1) * f, a, false);
    held.current.at = performance.now();
    clearTimeout(zg.current!.timer);
    zg.current!.timer = setTimeout(commitZoom, 150);
  }, [anchorAt, previewZoom, commitZoom]);
  /** A pinch's fingers went down (true) or lifted (false). */
  const holdZoom = useCallback((on: boolean) => {
    held.current = { on, at: performance.now() };
    const g = zg.current;
    if (!on && g) { clearTimeout(g.timer); g.timer = setTimeout(commitZoom, 100); }
  }, [commitZoom]);
  /** A zoom step (⌘±, the View menu): animated, then committed; `fit` zooms to fit width or page. */
  const stepZoom = useCallback((f: number, fitKind?: FitKind) => {
    const el = scroller.current;
    const a = zg.current?.a ?? anchorAt();
    if (!a || !el) return;
    if (fitKind) { const ff = fitRef.current; f = ff.fitFor(el.clientWidth, el.clientHeight, ff.twoFor(ff.autoTwo), fitKind) / zoomRef.current / (zg.current?.f ?? 1); }
    previewZoom((zg.current?.f ?? 1) * f, a, true);
    zg.current!.fit = fitKind;
    clearTimeout(zg.current!.timer);
    zg.current!.timer = setTimeout(commitZoom, 180);
  }, [anchorAt, previewZoom, commitZoom]);
  // the commit: drop the transform and put the anchor back under the pointer, before the browser paints
  useLayoutEffect(() => {
    const a = commitAnchor.current, el = scroller.current;
    if (!a || !el || !G || !doc || Math.abs(a.zoom - zoom) > 0.0005) return;
    commitAnchor.current = null;
    clearTransform();
    const w = doc.sizes[a.n - 1].w * zoom, h = doc.sizes[a.n - 1].h * zoom;
    el.scrollLeft = Math.max(0, G.lefts[a.n - 1] + a.fx * w - a.x);
    el.scrollTop = Math.max(0, G.tops[a.n - 1] + a.fy * h - a.y);
    onScroll();
  }, [G, zoom, doc, onScroll]);
  // inputs: Ctrl/⌘ + wheel and trackpad pinch (wheel + ctrlKey), Safari's gesture events, two-finger touch pinch
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const d = Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode === 1 ? 16 : 1)));
      gestureZoom(Math.exp(-d * 0.006), e.clientX, e.clientY);
    };
    let gBase = 1;
    const gStart = (e: Event) => { e.preventDefault(); gBase = 1; holdZoom(true); };
    const gChange = (e: Event) => { e.preventDefault(); const sc = (e as unknown as { scale: number; clientX: number; clientY: number }); gestureZoom(sc.scale / gBase, sc.clientX, sc.clientY); gBase = sc.scale; };
    const gEnd = (e: Event) => { e.preventDefault(); holdZoom(false); };
    let pinch: { d: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const tStart = (e: TouchEvent) => { if (e.touches.length === 2) { pinch = { d: dist(e.touches) }; holdZoom(true); } };
    const tMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const d = dist(e.touches);
      gestureZoom(d / pinch.d, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
      pinch.d = d;
    };
    const tEnd = (e: TouchEvent) => { if (e.touches.length < 2 && pinch) { pinch = null; holdZoom(false); } };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", gStart as EventListener);
    el.addEventListener("gesturechange", gChange as EventListener);
    el.addEventListener("gestureend", gEnd as EventListener);
    el.addEventListener("touchstart", tStart, { passive: true });
    el.addEventListener("touchmove", tMove, { passive: false });
    el.addEventListener("touchend", tEnd, { passive: true });
    el.addEventListener("touchcancel", tEnd, { passive: true });
    return () => {
      el.removeEventListener("wheel", wheel); el.removeEventListener("gesturestart", gStart as EventListener); el.removeEventListener("gesturechange", gChange as EventListener);
      el.removeEventListener("gestureend", gEnd as EventListener); el.removeEventListener("touchstart", tStart); el.removeEventListener("touchmove", tMove); el.removeEventListener("touchend", tEnd); el.removeEventListener("touchcancel", tEnd);
    };
  }, [doc, gestureZoom, holdZoom]);

  // ---------------------------------------------------------------- the capsule (shown on demand)
  const chromeT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const viewOpenRef = useRef(viewOpen); viewOpenRef.current = viewOpen;
  const showChrome = useCallback((ms = 2200) => {
    setChromeOn(true);
    clearTimeout(chromeT.current);
    if (!ms) return;
    const hide = () => {
      const el = chromeEl.current;
      if (el && (el.matches(":hover") || el.contains(document.activeElement) || viewOpenRef.current)) { chromeT.current = setTimeout(hide, 800); return; }
      setChromeOn(false);
    };
    chromeT.current = setTimeout(hide, ms);
  }, []);
  useEffect(() => () => clearTimeout(chromeT.current), []);
  useEffect(() => { if (!viewOpen && chromeOn) showChrome(1600); }, [viewOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // after a layout change: Pages mode starts at fit page; otherwise keep fitting if we were
  const modeKey = `${two}|${prefs.nav}`;
  const lastMode = useRef("");
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!started.current || !el || lastMode.current === modeKey) return;
    const navChanged = lastMode.current.split("|")[1] !== prefs.nav;
    lastMode.current = modeKey;
    const kind = navChanged ? defaultFit(prefs.nav) : fit;
    if (kind) setZoom(fitFor(el.clientWidth, el.clientHeight, two, kind), kind);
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
    const kind = keepZoom ? null : back?.fit ?? defaultFit(prefs.nav);
    const z = keepZoom ? back.zoom : fitFor(el.clientWidth, el.clientHeight, isTwo, kind ?? undefined);
    zoomRef.current = z;
    setZoomState(z);
    setFit(kind);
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

  // The scroll position this render will show. Right after a zoom commit or a re-layout with a position to restore,
  // `scroll` still holds the old offset (the layout effect moves the scroller after this render): computing the
  // virtual window from it would unmount the pages on screen and mount others, and the remounted pages would blank
  // until pdf.js renders them again (the zoom-out "blink").
  const viewTop = (() => {
    if (!G || !doc || pagesMode) return scroll.top;
    const clampTop = (v: number) => Math.max(0, Math.min(v, G.height - scroll.height));
    const ca = commitAnchor.current;
    if (ca && Math.abs(ca.zoom - zoom) <= 0.0005) return clampTop(G.tops[ca.n - 1] + ca.fy * doc.sizes[ca.n - 1].h * zoom - ca.y);
    const p = pending.current;
    if (p && p.page >= 1 && p.page <= doc.numPages) return clampTop(p.y !== undefined ? G.tops[p.page - 1] + p.y * zoom - scroll.height / 3 : G.tops[p.page - 1] - 8);
    return scroll.top;
  })();
  const curRow = !G ? 0 : pagesMode ? Math.min(prow, G.rows.length - 1) : rowAt(G, viewTop + scroll.height / 3);
  // the virtual window: a viewport above, two below. While a zoom-out gesture shrinks the page layer (a transform,
  // `span` < 1), it widens so every page the shrunken layer brings into view is there (as a thumbnail: `lowRes`).
  const { visible, settled } = useMemo(() => {
    if (!G) return { visible: [] as number[], settled: new Set<number>() };
    if (pagesMode) { const r = G.rows[curRow] ?? []; return { visible: r, settled: new Set(r) }; }
    const rows = (a: number, b: number) => G.rows.slice(rowAt(G, Math.max(0, a)), rowAt(G, b) + 1).flat();
    const core = rows(viewTop - scroll.height, viewTop + 2 * scroll.height);
    const m = scroll.height / Math.min(1, span);
    return { visible: span < 1 ? rows(viewTop - m, viewTop + scroll.height + m) : core, settled: new Set(core) };
  }, [G, pagesMode, curRow, viewTop, scroll.height, span]);
  const curPage = G?.rows[curRow]?.[0] ?? 1;
  const curPageRef = useRef(curPage); curPageRef.current = curPage;

  // report the page (URL, last page on Home, the server's view_state)
  useEffect(() => {
    if (!doc || !active) return;
    if (!editingPage.current) setPageInput(pageLabel(id, curPage));
    const t = setTimeout(() => {
      updateView(pane.id, { page: curPage });
      localStorage.setItem(`lh.page.${project}.${id}`, String(curPage));
      localStorage.setItem(`lh.lastRead.${project}`, JSON.stringify({ source: id, at: Date.now() }));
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
  const commentFirst = useRef(false); // a highlight made with "Comment" opens with the comment field focused
  const addHighlight = async (comment = false, s: { page: number; quote: Quote } | null = sel) => {
    const dd = docRef.current;
    if (!s || !dd) return;
    const r = await dd.resolve(s.quote, s.page);
    const page = r.page ?? s.page;
    const hid = newId("ann");
    const record = {
      kind: "highlight", color: lastColor.current,
      anchor: { page, quote: s.quote.exact, ...(s.quote.prefix ? { prefix: s.quote.prefix } : {}), ...(s.quote.suffix ? { suffix: s.quote.suffix } : {}), rects: r.rects },
      created: nowIso(), author: "you",
    };
    clearSel();
    setAnnRects((m) => ({ ...m, [hid]: { page, rects: r.rects } }));
    try { await apply([{ op: "add", id: hid, record }]); if (comment) { commentFirst.current = true; setOpenHl(hid); setActiveHl(hid); } } catch (e) { toast(`Could not save the highlight: ${(e as Error).message}`); }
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

  /** A margin note anchored to the line nearest to y (pt), or with `below`, the first line from y down. */
  const noteHere = async (page: number, y: number, below = false) => {
    setGhost(null);
    const dd = docRef.current;
    const line = dd ? await lineAt(dd, page, y, below) : null;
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
  useLabels(id); // re-render when the printed labels arrive
  const label = (n: number) => pageLabel(id, n);
  const bookmarks: number[] = useMemo(() => { try { return bmFile ? JSON.parse(bmFile.text).pages ?? [] : []; } catch { return []; } }, [bmFile]);
  const toggleBookmark = async (p = curPage) => {
    const next = bookmarks.includes(p) ? bookmarks.filter((x) => x !== p) : [...bookmarks, p].sort((a, b) => a - b);
    const text = JSON.stringify({ v: 1, pages: next }) + "\n";
    try { const r = await api.write(project, `bookmarks/${id}.json`, text, bmFile?.sha ?? null, "application/json"); setBmFile({ text, sha: r.sha }); }
    catch { toast("Bookmarks changed elsewhere; try again."); return; }
    toast(bookmarks.includes(p) ? `Removed the bookmark on p. ${label(p)}` : `Bookmarked p. ${label(p)}`);
  };
  /** Ask about a whole page: its text goes to the quote tray, like a selected passage does with the selection bar's Ask. */
  const askPage = async (page: number) => {
    const dd = docRef.current;
    const text = dd ? clean((await dd.text(page).catch(() => null))?.text ?? "").slice(0, 4000) : "";
    addQuote({ source: id, page, quote: text || `Page ${label(page)}`, anchor: PAGE_QUOTE });
  };
  /** ← Back: the newest entry of this tab's back stack (a jump in the book, or the view a link came from). */
  const goBack = () => { if (pane.back.length) popBack(pane.id); };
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

  // "+ Note here" hint in the outer margin (right of a single page; left or right of a spread's page). For a mouse or
  // a trackpad pointer only (the iPad's trackpad too); never for a finger or the Pencil.
  const onGutterMove = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") { if (ghost) setGhost(null); return; }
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
  const down = useRef<{ x: number; y: number; type: string; at: number; sel: boolean } | null>(null);
  const onViewerDown = (e: React.PointerEvent) => { down.current = { x: e.clientX, y: e.clientY, type: e.pointerType, at: performance.now(), sel: !window.getSelection()?.isCollapsed }; };

  /** The page under a point (the nearest page of the row there, for its margin) and the y on it (pt). */
  const pageAt = (clientX: number, clientY: number): { page: number; py: number } | null => {
    const L = layer.current, g = gRef.current, dd = docRef.current;
    if (!L || !g || !dd || !g.rows.length) return null;
    const b = L.getBoundingClientRect();
    const x = clientX - b.left, y = clientY - b.top, z = zoomRef.current;
    const row = g.rows[navRef.current === "pages" ? Math.min(prowRef.current, g.rows.length - 1) : rowAt(g, y)] ?? g.rows[0];
    const dist = (n: number) => { const l = g.lefts[n - 1], r = l + dd.sizes[n - 1].w * z; return x < l ? l - x : x > r ? x - r : 0; };
    const page = row.reduce((a, n) => (dist(n) < dist(a) ? n : a), row[0]);
    return { page, py: Math.min(dd.sizes[page - 1].h, Math.max(0, (y - g.tops[page - 1]) / z)) };
  };
  // the page menu: a right-click (a two-finger trackpad click on the iPad) on a page or its margin. A finger's long
  // press (text selection on the iPad) and the Pencil keep the system's behaviour, and so do fields, cards and buttons.
  const onViewerMenu = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    // the margin's "+ New note" sits under the pointer in the margin: it opens the menu like the margin itself
    if (typingIn(t) || (!t.closest("#margin-ghost") && t.closest("button,a,input,textarea,select,[data-note-card],[data-comment-card],[data-margin-note],[data-marker]"))) return;
    const d0 = down.current, recent = !!d0 && performance.now() - d0.at < 3000;
    if (recent && d0.type !== "mouse") return;
    const at = pageAt(e.clientX, e.clientY);
    if (!at) return;
    e.preventDefault();
    setGhost(null); setHover(null);
    // a right-click that selected the word under it (Safari) is not a selection to act on
    const s = window.getSelection();
    const inside = !!s && !s.isCollapsed && !!scroller.current?.contains(s.anchorNode);
    const had = recent ? d0.sel : inside;
    if (inside && !had) s!.removeAllRanges();
    const x = e.clientX, y = e.clientY;
    setCtx({ x, y, ...at, q: null });
    if (inside && had) void selectionQuote().then((q) => setCtx((c) => (c && c.x === x && c.y === y ? { ...c, q } : c)));
  };
  // the menu opens at the click (a virtual anchor: a point in viewport px)
  const ctxAnchor = useRef({ getBoundingClientRect: () => DOMRect.fromRect({ x: ctxRef.current?.x ?? 0, y: ctxRef.current?.y ?? 0, width: 0, height: 0 }) });
  const ctxRef = useRef(ctx); ctxRef.current = ctx;
  const pageMenu = (c: NonNullable<typeof ctx>): MenuItem[] => {
    const bm = bookmarks.includes(c.page);
    return [
      { id: "note-here", label: "New note here", icon: <SquarePen />, onSelect: () => void noteHere(c.page, c.py) },
      { id: "ask-page", label: "Ask about this page", icon: <Sparkles />, onSelect: () => void askPage(c.page) },
      { id: "bookmark-page", label: bm ? "Remove bookmark" : "Bookmark this page", icon: <Bookmark className={cn(bm && "fill-accent text-accent")} />, keys: c.page === curPage ? "B" : undefined, onSelect: () => void toggleBookmark(c.page) },
      ...(c.q ? ["-" as const, { id: "highlight", label: "Highlight", icon: <Highlighter />, onSelect: () => void addHighlight(false, c.q) }] : []),
    ];
  };
  /** Arrow keys, Home and End move between the menu's items. */
  const menuKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (i + 1) % items.length : e.key === "ArrowUp" ? (i - 1 + items.length) % items.length : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (to < 0 || !items.length) return;
    e.preventDefault();
    items[to].focus();
  };
  const onViewerClick = (e: React.MouseEvent) => {
    const d0 = down.current;
    if (d0 && Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > 5) return; // a drag (text selection) never flips
    if (!window.getSelection()?.isCollapsed) return;
    if ((e.target as HTMLElement).closest("button,a,input,textarea,[data-note-card],[data-margin-note],[data-marker],#margin-ghost")) return;
    const z = pagesMode ? edgeAt(e.clientX, e.clientY) : 0;
    if (z) { flip(z); return; }
    // a tap on the page (touch) shows or hides the reader controls
    if (d0 && d0.type !== "mouse") { if (chromeOn) setChromeOn(false); else showChrome(4000); }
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
    const port = scrollport(el), layer = el.querySelector<HTMLElement>("[data-page-layer]");
    let k = 1, ox = 0, oy = 0;
    const zp = zg.current;
    if (zp && layer) {
      // a zoom preview: where it ends (an animated step reports its target at once; the computed transform would
      // still be the animation's start)
      k = zp.f; ox = zp.a.X * (1 - k); oy = zp.a.Y * (1 - k);
    } else if (layer && layer.offsetWidth > 0 && getComputedStyle(layer).transform !== "none") {
      const lr = layer.getBoundingClientRect();
      k = lr.width / layer.offsetWidth;
      ox = lr.left - port.rect[0] + el.scrollLeft; // the layer sits at the content origin
      oy = lr.top - port.rect[1] + el.scrollTop;
    }
    const rects: number[] = [];
    for (let n = first; n <= last; n++) rects.push(round(ox + g.lefts[n - 1] * k), round(oy + g.tops[n - 1] * k), round(dd.sizes[n - 1].w * z * k), round(dd.sizes[n - 1].h * z * k));
    return { id: inkId, project, ...port, scale: round(z * k * 1e4) / 1e4, zoomable: true, pages: { prefix: `ink/${id}/`, first, rects }, surfaces: [], shas: inkShas };
  }, [G, zoom, active, prow, prefs.nav, inkShas, doc]);
  // tests (lib/probe): every page's rect in viewport px, laid out or not, through a zoom gesture's transform
  useEffect(() => {
    const el = scroller.current as (HTMLDivElement & { lhLayout?: () => { n: number; rect: number[] }[] }) | null;
    if (!el) return;
    el.lhLayout = () => {
      const g = gRef.current, dd = docRef.current, L = el.querySelector<HTMLElement>("[data-page-layer]");
      if (!g || !dd || !L) return [];
      const lr = L.getBoundingClientRect(), k = L.offsetWidth ? lr.width / L.offsetWidth : 1, z = zoomRef.current;
      const shown = navRef.current === "pages" ? g.rows[Math.min(prowRef.current, g.rows.length - 1)] ?? [] : null;
      const out: { n: number; rect: number[] }[] = [];
      for (let n = 1; n <= dd.numPages; n++) {
        if (shown && !shown.includes(n)) continue;
        out.push({ n, rect: [lr.left + g.lefts[n - 1] * k, lr.top + g.tops[n - 1] * k, dd.sizes[n - 1].w * z * k, dd.sizes[n - 1].h * z * k] });
      }
      return out;
    };
    return () => { delete el.lhLayout; };
  }, [doc]);
  // the shell's ink_pinch goes through the same smooth zoom as a touch pinch
  const pinchLast = useRef(1);
  usePinch(inkId, (phase, scale, x, y) => {
    if (phase === "begin") { pinchLast.current = 1; holdZoom(true); }
    gestureZoom(scale / pinchLast.current, x, y);
    pinchLast.current = scale;
    if (phase === "end") holdZoom(false);
  });
  // ---------------------------------------------------------------- keys (the focused reader): G C V B T / Alt+← ⌘± ⌘0
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !doc) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && (e.key === "=" || e.key === "+" || e.key === "-" || e.key === "0")) {
      e.preventDefault();
      if (e.key === "0") stepZoom(1, defaultFit(prefs.nav)); else stepZoom(e.key === "-" ? 1 / 1.15 : 1.15);
      return;
    }
    if (e.altKey && !mod && e.key === "ArrowLeft") { e.preventDefault(); goBack(); return; }
    if (mod || e.altKey || typingIn(e.target)) return;
    const k = e.key;
    if (k === "g" || k === "G") { e.preventDefault(); showChrome(0); setTimeout(() => { pageField.current?.focus(); pageField.current?.select(); }, 0); }
    else if (k === "c" || k === "C") { e.preventDefault(); setSide((x) => (x ? null : "toc")); }
    else if (k === "v" || k === "V") { e.preventDefault(); showChrome(0); setViewOpen(true); }
    else if (k === "b" || k === "B") { e.preventDefault(); void toggleBookmark(); }
    else if (k === "t" || k === "T") { e.preventDefault(); toggleTutor(); }
    else if (k === "/") { e.preventDefault(); if (ui.get().fullscreen) toggleTutor(); else setChatOpen(true); setTimeout(() => document.getElementById("tutor-input")?.focus(), 60); }
    else if (k === "Escape" && side) { setSide(null); }
  };
  useEffect(() => {
    if (!isActive) return;
    const k = (e: KeyboardEvent) => keyRef.current(e);
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [isActive]);
  // ⌘K: "New note on this page" (the focused reader): a margin note at the first line near the top of the view
  const noteTopRef = useRef<() => void>(() => {});
  noteTopRef.current = () => {
    const r = scroller.current?.getBoundingClientRect();
    const at = r && pageAt(r.left + r.width / 2, r.top + 48);
    const g = gRef.current, dd = docRef.current;
    if (!at || !g || !dd) return;
    // in the gap below a page: the next one
    const next = at.py >= dd.sizes[at.page - 1].h - 1 && navRef.current !== "pages" ? g.rows[g.rowOf[at.page] + 1]?.[0] : undefined;
    void noteHere(next ?? at.page, next ? 0 : at.py, true);
  };
  useEffect(() => {
    if (!isActive || !doc) return;
    return registerCommands([{ id: "reader.note.here", group: "Reader", title: "New note on this page", keywords: "margin note annotate pin", run: () => noteTopRef.current() }]);
  }, [isActive, doc]);
  // the page and zoom readout: shown briefly while you scroll
  const userScroll = useRef(0);
  useEffect(() => { if (performance.now() - userScroll.current < 800) setReadout((n) => n + 1); }, [curPage]);
  const [readoutOn, setReadoutOn] = useState(false);
  useEffect(() => { if (!readout) return; setReadoutOn(true); const t = setTimeout(() => setReadoutOn(false), 900); return () => clearTimeout(t); }, [readout]);

  const hlOpen = annotations?.find((a) => a.id === openHl) ?? null;
  const chapters = useMemo(() => (source.toc ?? []).filter((t) => t.level === 1 && t.page != null).map((t) => ({ title: t.title, page: t.page! })), [source.toc]);
  const compact = scroll.width < 640;

  const isBm = bookmarks.includes(curPage);
  const coarse = matchMedia("(pointer: coarse)").matches;
  const chatShown = useStore(chat, (c) => c.open);
  const fsChat = useStore(ui, (u) => (u.fullscreen ? u.fsChat : null));
  const tutorOn = fsChat ?? chatShown;
  const backTop = pane.back[pane.back.length - 1];
  const backLabel = !backTop ? "Back" : backTop.scroll && !backTop.tab ? `Back to p. ${label(backTop.scroll.page)}` : "Back";
  const seg = (on: boolean) => cn("flex-1 whitespace-nowrap rounded-[7px] px-1.5 text-ui", coarse ? "h-10" : "h-7", on ? "bg-white font-medium text-stone-900 shadow-[var(--sh-sm)]" : "text-stone-700 hover:text-stone-900");
  const sep = <span className="mx-1 h-[18px] w-px shrink-0 bg-stone-200" aria-hidden />;
  const ib = cn("flex shrink-0 items-center justify-center rounded-lg text-stone-600 transition-colors hover:bg-stone-900/5 hover:text-stone-900 disabled:pointer-events-none disabled:opacity-35", coarse ? "size-11" : "size-8");
  const pct = Math.round(zoom * 100);

  const viewMenu = (
    <Popover.Root open={viewOpen} onOpenChange={setViewOpen}>
      <Tip label="View" keys="V"><Popover.Trigger asChild>
        <button aria-label="View" data-layout-btn data-view-btn className={cn("flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-ui font-medium text-stone-700 hover:bg-stone-900/5", coarse ? "h-11" : "h-8", viewOpen && "bg-accent-soft text-accent")}>
          <BookOpenText />View<ChevronDown className="size-3.5" />
        </button>
      </Popover.Trigger></Tip>
      <Popover.Portal>
        <Popover.Content align="center" sideOffset={8} collisionPadding={8} className={cn(popoverCls, "w-[300px] p-2")} data-layout-menu data-view-menu onCloseAutoFocus={(e) => e.preventDefault()}>
          <div className="space-y-2 p-1">
            <div className="flex items-center gap-3"><span className="w-14 text-meta text-stone-500">Zoom</span>
              <div className="flex flex-1 items-center justify-between rounded-[9px] bg-stone-100 p-[3px]">
                <button aria-label="Zoom out" data-zoom-out className={cn(ib, coarse ? "size-10" : "size-7")} onClick={() => stepZoom(1 / 1.15)}><Minus className="size-4" /></button>
                <b data-zoom-label className="text-ui font-semibold tabular-nums text-stone-900">{pct}%</b>
                <button aria-label="Zoom in" data-zoom-in className={cn(ib, coarse ? "size-10" : "size-7")} onClick={() => stepZoom(1.15)}><Plus className="size-4" /></button>
              </div>
            </div>
            <div className="flex items-center gap-3"><span className="w-14 text-meta text-stone-500">Fit</span>
              <div className="flex flex-1 gap-0.5 rounded-[9px] bg-stone-100 p-[3px]">
                {(["width", "page"] as const).map((k) => <button key={k} data-fit={k} aria-pressed={fit === k} onClick={() => stepZoom(1, k)} className={seg(fit === k)}>{k === "width" ? "Width" : "Page"}</button>)}
              </div>
            </div>
            <div className="flex items-center gap-3"><span className="w-14 text-meta text-stone-500">Layout</span>
              <div className="flex flex-1 gap-0.5 rounded-[9px] bg-stone-100 p-[3px]">
                {(["auto", "single", "two"] as const).map((l) => <button key={l} data-layout={l} aria-pressed={prefs.layout === l} onClick={() => setPrefs({ layout: l })} className={seg(prefs.layout === l)}>{l === "auto" ? "Auto" : l === "single" ? "Single" : "Two-up"}</button>)}
              </div>
            </div>
            {prefs.layout !== "single" && (
              <label className="ml-[68px] flex cursor-pointer items-center gap-2 text-ui text-stone-700">
                <button role="checkbox" data-cover aria-checked={prefs.cover} aria-pressed={prefs.cover} onClick={() => setPrefs({ cover: !prefs.cover })}
                  className={cn("flex size-4 items-center justify-center rounded border", prefs.cover ? "border-accent bg-accent text-white" : "border-stone-400 bg-white")}>{prefs.cover && <Check className="size-3" strokeWidth={3} />}</button>
                Cover page alone
              </label>
            )}
            <div className="flex items-center gap-3"><span className="w-14 text-meta text-stone-500">Turn</span>
              <div className="flex flex-1 gap-0.5 rounded-[9px] bg-stone-100 p-[3px]">
                {(["scroll", "pages"] as const).map((n) => <button key={n} data-nav-mode={n} aria-pressed={prefs.nav === n} onClick={() => setPrefs({ nav: n })} className={seg(prefs.nav === n)}>{n === "scroll" ? "Scroll" : "Pages"}</button>)}
              </div>
            </div>
          </div>
          <div className="mx-1 my-1.5 h-px bg-stone-200" />
          <button data-bookmark-toggle onClick={() => void toggleBookmark()} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 text-left text-ui text-stone-900 hover:bg-stone-900/5", coarse ? "min-h-11" : "min-h-8")}>
            <Bookmark className={cn("size-4 text-stone-600", isBm && "fill-accent text-accent")} /><span className="flex-1">{isBm ? "Remove bookmark" : "Bookmark this page"}</span><span className="text-meta text-stone-500">B</span>
          </button>
          {bookmarks.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-2 pb-1 pt-1">
              {bookmarks.map((b) => (
                <button key={b} data-bookmark={b} onClick={() => { setViewOpen(false); jump(b); }} className="flex items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 text-meta font-medium text-accent-strong hover:bg-accent-line">
                  <Bookmark className="size-3" />p. {label(b)}
                </button>
              ))}
            </div>
          )}
          <div className="mx-1 my-1.5 h-px bg-stone-200" />
          <button onClick={() => { setViewOpen(false); toggleFullscreen(); }} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 text-left text-ui text-stone-900 hover:bg-stone-900/5", coarse ? "min-h-11" : "min-h-8")}>
            <Maximize className="size-4 text-stone-600" /><span className="flex-1">Full screen</span><span className="text-meta text-stone-500">F</span>
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );

  const capsule = (
    <div ref={chromeEl} role="toolbar" aria-label="Reader controls" data-reader-chrome data-on={chromeOn ? "" : undefined}
      onPointerEnter={() => showChrome()} onFocusCapture={() => showChrome(0)} onBlurCapture={() => showChrome(1600)}
      className={cn("absolute left-1/2 top-2.5 z-30 flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-0.5 rounded-[14px] bg-white/95 p-1 shadow-[var(--sh)] backdrop-blur transition-[opacity,translate] duration-150",
        chromeOn ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-2 opacity-0")}>
      <Tip label="Contents and highlights" keys="C"><button aria-label="Contents" data-toc-btn data-highlights-btn aria-pressed={!!side} onClick={() => setSide((x) => (x ? null : "toc"))} className={cn(ib, side && "bg-accent-soft text-accent")}><ListTree className="size-[18px]" /></button></Tip>
      <Tip label={backLabel} keys="Alt+ArrowLeft"><button aria-label={backLabel} data-back-btn disabled={!pane.back.length} onClick={goBack} className={ib}><ArrowLeft className="size-[18px]" /></button></Tip>
      {sep}
      {scroll.width >= 520 && <Tip label={two ? "Previous spread" : "Previous page"}><button aria-label={two ? "Previous spread" : "Previous page"} data-prev-page onClick={() => step(-1)} className={ib}><ChevronLeft className="size-[18px]" /></button></Tip>}
      <label className="flex shrink-0 items-center gap-1.5 px-1.5 text-ui text-stone-500" title="Go to page (G)">
        <span>p.</span>
        <input ref={pageField} aria-label="Page (printed number)" data-page-input value={pageInput} inputMode="text" onChange={(e) => setPageInput(e.target.value)}
          onFocus={(e) => { editingPage.current = true; e.target.select(); }}
          onBlur={() => { editingPage.current = false; setPageInput(label(curPageRef.current)); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { const n = fromLabel(id, e.currentTarget.value, pages); if (n) jump(n); e.currentTarget.blur(); }
            if (e.key === "Escape") e.currentTarget.blur();
            if (!(e.metaKey || e.ctrlKey || e.altKey)) e.stopPropagation();
          }}
          className={cn("w-[52px] rounded-[7px] border border-transparent bg-stone-900/5 text-center font-medium tabular-nums text-stone-900 outline-none focus:border-accent focus:bg-white focus:ring-3 focus:ring-accent-soft", coarse ? "h-10" : "h-7")} />
        <small className="whitespace-nowrap text-meta tabular-nums" data-page-index>{hasLabel(id, curPage) ? `${curPage} / ${pages}` : `/ ${pages}`}</small>
      </label>
      {scroll.width >= 520 && <Tip label={two ? "Next spread" : "Next page"}><button aria-label={two ? "Next spread" : "Next page"} data-next-page onClick={() => step(1)} className={ib}><ChevronRight className="size-[18px]" /></button></Tip>}
      {sep}
      {viewMenu}
      {/* the iPad's Pencil strip goes here (the shell fills this slot) */}
      <div data-pencil-slot={pane.id} className="contents"><InkPencilButton className={ib} /></div>
      {sep}
      <Tip label="Tutor" keys="T">
        <button id="chat-toggle" data-tutor-btn aria-label="Tutor" aria-pressed={tutorOn} onClick={toggleTutor}
          className={cn("flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-ui font-medium text-stone-700 hover:bg-stone-900/5", coarse ? "h-11" : "h-8", tutorOn && "bg-accent-soft text-accent hover:bg-accent-soft")}>
          <Sparkles className="size-4" />Tutor
        </button>
      </Tip>
    </div>
  );

  const selColor = (c: Color) => { lastColor.current = c; void addHighlight(); };
  return (
    <div className={cn("relative min-h-0 flex-1 flex-col bg-paper", active ? "flex" : "hidden")} data-reader={id} data-active={active ? undefined : "false"} data-spread={two ? "two" : "single"} data-nav={prefs.nav} data-cover={two ? String(prefs.cover) : undefined}
      data-chrome-on={chromeOn ? "" : undefined} data-zoom={pct}
      onPointerMove={(e) => { if (e.pointerType === "mouse" && !e.buttons && e.clientY - e.currentTarget.getBoundingClientRect().top < 56) showChrome(1800); }}>
      <div className="relative flex min-h-0 flex-1">
        {active && <InkFloating top={chromeOn ? 72 : 8} />}
        {side && (
          <aside className="card-in absolute inset-y-0 left-0 z-[35] flex w-80 max-w-[90%] flex-col bg-white shadow-[var(--sh-lg)]" data-side={side}>
            <div className="flex items-center gap-1 px-3.5 pb-2 pt-2.5">
              <div className="flex gap-0.5 rounded-[9px] bg-stone-100 p-[3px]">
                {(["toc", "highlights"] as const).map((x) => <button key={x} data-side-tab={x} onClick={() => setSide(x)} className={cn(seg(side === x), "px-3")}>{x === "toc" ? "Contents" : "Highlights"}</button>)}
              </div>
              <div className="flex-1" />
              <Tip label="Close" keys="Esc"><button aria-label="Close contents" onClick={() => setSide(null)} className={ib}><X className="size-4" /></button></Tip>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-6">
              {side === "toc"
                ? <Toc items={source.toc ?? []} current={curPage} label={label} onGo={(n) => { jump(n); if (coarse || scroll.width < 900) setSide(null); }} />
                : <HighlightList annotations={annotations ?? []} chapters={chapters} label={label} source={id} onGo={(a) => { setActiveHl(a.id); const r = annRects[a.id]; jump(r?.page ?? a.anchor.page, r?.rects[0]?.[1]); setFlash(a.id); setTimeout(() => setFlash(null), 2400); if (coarse || scroll.width < 900) setSide(null); }} />}
            </div>
          </aside>
        )}
        <div ref={scroller} onScroll={onScroll} onPointerDown={onViewerDown} onClick={(e) => { setActiveHl(null); onViewerClick(e); }} onMouseMove={onViewerMove} onMouseLeave={() => setEdge(0)} onContextMenu={onViewerMenu}
          onWheel={() => { userScroll.current = performance.now(); }} onTouchMove={() => { userScroll.current = performance.now(); }} onKeyDown={() => { userScroll.current = performance.now(); }}
          onDragStart={(e) => { if (sel) setPassageDrag(e, { source: id, page: sel.page, quote: sel.quote.exact }); }}
          id={`viewer-${pane.id}`} data-viewer data-row={pagesMode ? curRow : undefined} className="min-w-0 flex-1 overflow-auto [-webkit-overflow-scrolling:touch]" style={{ overscrollBehavior: "contain", touchAction: "pan-x pan-y" }}>
          {error ? <div className="p-8 text-center text-ui text-red-700">Could not open the PDF: {error}</div> : !doc ? <div className="flex h-full items-center justify-center"><Spinner /></div> : (
            <div ref={layer} data-page-layer className="relative will-change-transform" style={{ height: total, width: contentW }} onPointerMove={onGutterMove} onPointerLeave={() => setGhost(null)}>
              {visible.map((n) => (
                <PageView key={n} doc={doc} n={n} zoom={zoom} top={tops[n - 1]} left={pageLeft(n)} inkUrl={inkByPage.get(n)} lowRes={!settled.has(n)}
                  onClick={onPageClick} onMove={onPageMove} onLeave={() => setHover(null)}>
                  {bookmarks.includes(n) && <Bookmark data-ribbon={n} className="pointer-events-none absolute -top-0.5 right-[22px] z-[6] size-[22px] fill-accent text-accent" />}
                  <PageOverlay n={n} zoom={zoom} w={doc.sizes[n - 1].w * zoom} h={doc.sizes[n - 1].h * zoom} narrow={narrow} side={G?.sides[n - 1] ?? "right"} room={roomOf(n)}
                    highlights={byPage.get(n) ?? EMPTY_A} rects={annRects} flash={flash}
                    notes={notesByPage.get(n) ?? []} spot={spot?.page === n ? spot : null} anns={anns} geo={geo}
                    onOpenNote={openNoteFromHere} onOpenHl={(hid) => { setOpenHl(hid); setActiveHl(hid); }} />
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
                  className="absolute z-30 flex -translate-y-1/2 items-center gap-1 rounded-md border border-dashed border-stone-300 bg-white/80 px-2 py-0.5 text-meta text-stone-500 hover:border-stone-400 hover:text-stone-800"
                  style={ghost.side === "left" ? { left: pageLeft(ghost.page) - 24, top: ghost.top, transform: "translate(-100%, -50%)" } : { left: pageLeft(ghost.page) + doc.sizes[ghost.page - 1].w * zoom + 24, top: ghost.top }}>
                  <Plus className="size-3" />New note
                </button>
              )}
            </div>
          )}
        </div>
        {capsule}
        <div ref={readoutEl} style={{ bottom: 16 + readoutLift }} data-readout aria-hidden className={cn("pointer-events-none absolute right-4 z-20 rounded-full bg-stone-800/85 px-2.5 py-1 text-meta tabular-nums text-white transition-opacity duration-300", readoutOn ? "opacity-100" : "opacity-0")}>
          p. {label(curPage)}{hasLabel(id, curPage) ? `  ·  ${curPage} / ${pages}` : ` / ${pages}`}  ·  {pct}%
        </div>
      </div>

      <Popover.Root open={!!ctx} onOpenChange={(o) => { if (!o) setCtx(null); }}>
        <Popover.Anchor virtualRef={ctxAnchor} />
        <Popover.Portal>
          {ctx && (
            <Popover.Content id="page-menu" role="menu" aria-label={`Page ${label(ctx.page)}`} align="start" side="bottom" sideOffset={2} collisionPadding={8}
              className={cn(popoverCls, "w-[230px]")} onMouseDown={(e) => e.preventDefault()} onKeyDown={menuKeys} onCloseAutoFocus={(e) => e.preventDefault()}
              onContextMenu={(e) => e.preventDefault()}>
              <MenuItems items={pageMenu(ctx)} close={() => setCtx(null)} />
            </Popover.Content>
          )}
        </Popover.Portal>
      </Popover.Root>
      {sel && !ctx && (
        <div role="toolbar" aria-label="Selection" id="sel-menu" onMouseDown={(e) => e.preventDefault()}
          className={cn("card-in fixed z-40 flex items-center gap-px rounded-[10px] bg-stone-800 p-0.5 text-stone-200 shadow-[var(--sh-lg)]", coarse ? "h-11" : "h-8")}
          style={{ top: Math.min(innerHeight - 56, Math.max(56, coarse ? sel.rect.bottom + 14 : sel.rect.top - 42)), left: Math.min(innerWidth - 300, Math.max(8, sel.rect.left + sel.rect.width / 2 - 140)) }}>
          {COLORS.map((c, i) => (
            <Tip key={c} label={`Highlight ${c}`} side="top">
              <button id={i === 0 ? "sel-highlight" : undefined} data-sel-color={c} aria-label={`Highlight ${c}`} onClick={() => selColor(c)} className={cn("grid place-items-center rounded-[7px] hover:bg-white/10", coarse ? "h-10 w-8" : "h-7 w-[22px]")}>
                <span className={cn("block rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,.12)]", coarse ? "size-[18px]" : "size-3.5")} style={{ background: COLOR_SWATCH[c] }} />
              </button>
            </Tip>
          ))}
          <span className="mx-[3px] h-4 w-px bg-white/20" />
          <Tip label="Comment" side="top"><button id="sel-comment" aria-label="Comment" onClick={() => void addHighlight(true)} className={cn("grid place-items-center rounded-[7px] hover:bg-white/10 hover:text-white", coarse ? "size-10" : "size-7")}><MessageSquareText className="size-4" /></button></Tip>
          <Tip label="New note" side="top"><button id="sel-note" aria-label="New note" onClick={noteFromSelection} className={cn("grid place-items-center rounded-[7px] hover:bg-white/10 hover:text-white", coarse ? "size-10" : "size-7")}><SquarePen className="size-4" /></button></Tip>
          <Tip label="Copy" side="top"><button id="sel-copy" aria-label="Copy" onClick={() => { void navigator.clipboard?.writeText(sel.quote.exact).catch(() => {}); clearSel(); toast("Copied"); }} className={cn("grid place-items-center rounded-[7px] hover:bg-white/10 hover:text-white", coarse ? "size-10" : "size-7")}><Copy className="size-4" /></button></Tip>
          <span className="mx-[3px] h-4 w-px bg-white/20" />
          <button id="sel-ask" onClick={askSelection} className={cn("flex items-center gap-1.5 rounded-[7px] pl-[7px] pr-[9px] text-ui font-medium text-white hover:bg-white/10", coarse ? "h-10" : "h-7")}><Sparkles className="size-4" />{tray ? `Add (${tray + 1})` : "Ask"}</button>
        </div>
      )}
      {hover && !hlOpen && !coarse && (
        <div id="hover-note" className="pointer-events-none fixed z-40 max-w-[260px] rounded-lg bg-stone-900 px-2.5 py-1.5 text-meta leading-snug text-white shadow-lg" style={{ top: hover.y + 16, left: Math.min(innerWidth - 270, hover.x + 8) }}>{hover.text}</div>
      )}
      {hlOpen && (
        <NoteBox key={hlOpen.id} a={hlOpen} focus={commentFirst.current} source={id}
          say={{ lang: bookLangInfo?.lang, guessed: bookLangInfo?.guessed, onPlayed: (lang) => pronounced(hlOpen, lang), onLang: (code) => void changeLang(code) }}
          onColor={(c) => { lastColor.current = c; void apply([{ op: "update", id: hlOpen.id, record: { color: c } }]); }}
          onClose={(comment) => { commentFirst.current = false; if (comment !== (hlOpen.comment ?? "")) void apply([{ op: "update", id: hlOpen.id, record: { comment } }]); setOpenHl(null); }}
          onDelete={() => {
            const rec = { ...hlOpen } as Record<string, unknown>;
            const hid = hlOpen.id;
            delete rec.id;
            void apply([{ op: "delete", id: hid }]); setOpenHl(null); setActiveHl(null);
            toast("Highlight deleted", { action: { label: "Undo", run: () => void apply([{ op: "add", id: hid, record: rec }]) } });
          }}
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

/** The text of the line nearest to y (pt) on a page, as a quote for a margin note's anchor; with `below`, the first
 *  line from y down (the nearest one when none is below). */
async function lineAt(doc: SourceDoc, n: number, y: number, below = false): Promise<string | null> {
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
  const textOf = (l: { parts: { x: number; s: string }[] }) => clean([...l.parts].sort((a, b) => a.x - b.x).map((p) => p.s).join(" "));
  if (below) {
    const first = [...lines.values()].filter((l) => l.y >= y).sort((a, b) => a.y - b.y).map(textOf).find((t) => t.length >= 4);
    if (first) return first;
  }
  let best: { y: number; parts: { x: number; s: string }[] } | null = null;
  for (const l of lines.values()) if (!best || Math.abs(l.y - y - 6) < Math.abs(best.y - y - 6)) best = l;
  if (!best || Math.abs(best.y - y) > 60) return null;
  const text = textOf(best);
  return text.length >= 4 ? text : null;
}

type NoteCard = { path: string; title: string; excerpt: string; rects: Rect[] };
/** A page's overlays: highlights, the tutor's spot and marks, note anchors, and the margin items (pinned notes, the
 *  tutor's margin notes, highlight comments): cards beside the page when its outer margin has room, else small
 *  markers in the page's own white margin that open on a tap. Nothing is ever drawn over the text column. */
function PageOverlay({ n, zoom, w, h, narrow: narrowPane, side, room, highlights, rects, flash, notes, spot, anns, geo, onOpenNote, onOpenHl }: {
  n: number; zoom: number; w: number; h: number; narrow: boolean; side: "left" | "right"; room: [number, number]; highlights: Annotation[]; rects: Record<string, { page: number; rects: Rect[] }>; flash: string | null;
  notes: NoteCard[]; spot: { id: string; rects: Rect[] } | null; anns: Ann[]; geo: Geo; onOpenNote: (path: string) => void; onOpenHl: (id: string) => void;
}) {
  const [hoverNote, setHoverNote] = useState<string | null>(null);
  const [pop, setPop] = useState<string | null>(null);
  const [openCard, setOpenCard] = useState<string | null>(null); // a tutor margin note shown whole (a click)
  // cards show up to CLAMP lines (newlines kept); the height estimate that stacks them follows the same rule
  const CLAMP = 4;
  const lines = (t: string, per: number) => Math.min(CLAMP, t.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / per)), 0));
  // cards need the outer margin to hold 260 px + a 20 px gap; otherwise markers
  const narrow = narrowPane || (side === "left" ? room[0] : room[1]) < 284;
  const box = (r: Rect, pad = 0) => ({ left: r[0] * zoom - pad, top: r[1] * zoom - pad / 3, width: (r[2] - r[0]) * zoom + 2 * pad, height: (r[3] - r[1]) * zoom + (2 * pad) / 3 });
  const marginNotes = anns.flatMap((a) => {
    if (a.kind !== "margin_note") return [];
    const r = geo.rects.get(qkey(a.at.page, a.at.quote));
    const pg = geo.rects.get(qkey(a.at.page, a.at.quote) + "|page")?.[0]?.[0] ?? a.at.page;
    if (!r || pg !== n) return [];
    let t = 1e9, b = -1e9, rr = -1e9, ll = 1e9;
    for (const x of r) { t = Math.min(t, x[1]); b = Math.max(b, x[3]); rr = Math.max(rr, x[2]); ll = Math.min(ll, x[0]); }
    return [{ id: a.id, y: t * zoom - 4, est: 26 + lines(a.text, 30) * 18, kind: "ann" as const, text: a.text, anchor: { x: (side === "left" ? ll : rr) * zoom, y: ((t + b) / 2) * zoom } }];
  });
  const comments = highlights.filter((a) => a.comment && rects[a.id]?.rects.length).map((a) => ({ id: a.id, y: rects[a.id].rects[0][1] * zoom - 6, est: 26 + lines(a.comment ?? "", 32) * 18, kind: "comment" as const, text: a.comment! }));
  const items = [
    ...notes.map((nt) => ({ id: nt.path, y: (nt.rects[0]?.[1] ?? 18) * zoom - 6, est: 62, kind: "note" as const, note: nt })),
    ...marginNotes,
    ...comments,
  ].sort((a, b) => a.y - b.y);
  let bottom = -1e9;
  const placed = items.map((g) => { const y = Math.max(g.y, bottom + 8); bottom = y + (narrow ? 18 : g.est); return { ...g, top: y }; });
  const hovered = notes.find((x) => x.path === hoverNote)?.rects;
  const cardPos = side === "left" ? "right-[calc(100%+20px)]" : "left-[calc(100%+20px)]";
  const markerX = side === "left" ? w * 0.045 - 11 : w * 0.955 - 11;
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
      {/* a highlight with a pronunciation: a small speaker raised at its end replays it (the box stays closed). Never
          in the way of a selection (no pointer events while one is dragged, styles.css) or of the Pencil (the iPad
          shell's ink canvas takes the Pencil above the web view). */}
      {highlights.map((a) => {
        const r = a.pronounce ? rects[a.id]?.rects.at(-1) : undefined;
        if (!r) return null;
        const s = coarseHost ? 22 : 18;
        return (
          <SayButton key={"say" + a.id} block={{ text: a.anchor.quote, lang: a.pronounce!.lang }} data-hl-say={a.id} iconClass={coarseHost ? "size-3.5" : "size-3"}
            className="hl-say absolute z-[4] grid select-none place-items-center rounded-full bg-white/90 text-stone-600 shadow-[var(--sh-sm)] hover:text-accent data-[state=loading]:text-accent data-[state=playing]:text-accent"
            style={{ left: Math.min(w - s / 2, r[2] * zoom + 1), top: r[1] * zoom - s * 0.55, width: s, height: s }} />
        );
      })}
      <AnnLayer n={n} anns={anns} geo={geo} zoom={zoom} w={w} h={h} narrow={narrow} side={side} marginNotes={placed.filter((p) => p.kind === "ann") as never} roomL={room[0]} roomR={room[1]} />
      {placed.map((p) => {
        if (narrow) {
          // a marker in the page's own white margin (22 px, a 44 px tap area)
          const icon = p.kind === "note" ? <SquarePen className="size-3" /> : p.kind === "comment" ? <MessageSquareText className="size-3" /> : <Sparkles className="size-3" />;
          const title = p.kind === "note" ? p.note.title : p.text;
          return (
            <div key={p.id} className="absolute z-[4]" style={{ left: markerX, top: p.top }}>
              <button data-marker={p.kind} data-note-card={p.kind === "note" ? p.id : undefined} data-margin-note={p.kind === "ann" ? p.id : undefined} aria-label={`${p.kind === "note" ? "Note" : p.kind === "comment" ? "Comment" : "Tutor"}: ${title}`}
                onClick={(e) => { e.stopPropagation(); if (p.kind === "comment") onOpenHl(p.id); else setPop((x) => (x === p.id ? null : p.id)); }}
                onMouseEnter={p.kind === "note" ? () => setHoverNote(p.id) : undefined} onMouseLeave={p.kind === "note" ? () => setHoverNote(null) : undefined}
                className={cn("draw-fade-quick relative grid size-[22px] place-items-center rounded-full shadow-[var(--sh)] before:absolute before:-inset-[11px] before:content-['']",
                  p.kind === "comment" ? "bg-yellow-100 text-yellow-800" : p.kind === "note" ? "bg-white text-stone-600" : "bg-white text-accent")}>{icon}</button>
              {pop === p.id && (
                <div className="card-in absolute top-7 z-10 w-60 rounded-[10px] bg-white p-2.5 text-meta leading-snug text-stone-700 shadow-[var(--sh-lg)]" style={side === "left" ? { left: 0 } : { right: 0 }} onClick={(e) => e.stopPropagation()}>
                  <div className="mb-1 flex items-center gap-1.5 text-stone-500">{icon}{p.kind === "note" ? "Note" : "Tutor"}</div>
                  {p.kind === "note" ? <>
                    <b className="block text-ui font-semibold text-stone-900">{p.note.title}</b>
                    {p.note.excerpt && <p className="mt-0.5 line-clamp-3">{p.note.excerpt}</p>}
                    <button className="mt-2 flex items-center gap-1.5 font-medium text-accent-strong hover:underline" onClick={() => { setPop(null); onOpenNote(p.id); }}><SquarePen className="size-3.5" />Open note</button>
                  </> : <p data-marker-text className="max-h-[50vh] overflow-auto whitespace-pre-line italic">{p.text}</p>}
                </div>
              )}
            </div>
          );
        }
        if (p.kind === "note") return (
          <button key={p.id} data-note-card={p.id} data-side={side} onClick={(e) => { e.stopPropagation(); onOpenNote(p.id); }}
            onMouseEnter={() => setHoverNote(p.id)} onMouseLeave={() => setHoverNote(null)}
            className={cn("card-in absolute z-[4] w-[260px] rounded-[10px] bg-white px-3 py-2 text-left shadow-[var(--sh)] transition hover:shadow-[var(--sh-lg)]", cardPos)} style={{ top: p.top }}>
            <span className="flex items-center gap-1.5 text-meta text-stone-500"><SquarePen className="size-3 shrink-0" />Note</span>
            <span className="block truncate text-ui font-semibold text-stone-900">{p.note.title}</span>
            <span className="mt-0.5 block truncate text-meta text-stone-600">{p.note.excerpt || "Empty note"}</span>
          </button>
        );
        if (p.kind === "comment") return (
          <button key={p.id} data-comment-card={p.id} data-side={side} onClick={(e) => { e.stopPropagation(); onOpenHl(p.id); }}
            className={cn("card-in absolute z-[4] w-[220px] rounded-[10px] border-l-2 border-yellow-400 bg-white px-3 py-2 text-left text-meta leading-snug text-stone-700 shadow-[var(--sh)]", cardPos)} style={{ top: p.top }}>
            <span className="mb-0.5 flex items-center gap-1.5 text-stone-500"><MessageSquareText className="size-3 shrink-0 text-yellow-700" />Comment</span>
            <span data-card-text className="line-clamp-4 block whitespace-pre-line">{p.text}</span>
          </button>
        );
        return (
          <div key={p.id} data-margin-note={p.id} data-side={side} data-open={openCard === p.id ? "" : undefined} role="button" tabIndex={0} aria-expanded={openCard === p.id}
            onClick={(e) => { e.stopPropagation(); setOpenCard((x) => (x === p.id ? null : p.id)); }}
            className={cn("draw-fade absolute w-[220px] cursor-pointer rounded-[10px] border-l-2 border-accent bg-white px-3 py-2 text-meta leading-snug text-stone-700 shadow-[var(--sh)]", openCard === p.id ? "z-[6] shadow-[var(--sh-lg)]" : "z-[4]", side === "left" ? "right-[calc(100%+18px)]" : "left-[calc(100%+18px)]")} style={{ top: p.top }}>
            <span className="mb-0.5 flex items-center gap-1.5 text-stone-500"><Sparkles className="size-3 shrink-0 text-accent" />Tutor</span>
            <span data-card-text className={cn("block whitespace-pre-line", openCard === p.id ? "max-h-[50vh] overflow-auto" : "line-clamp-4")}>{p.text}</span>
          </div>
        );
      })}
    </>
  );
}
