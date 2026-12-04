// The PC reader (M3): a continuous-scroll, virtualized pdf.js reader (spike S7) with the ui-v3 interface:
// classic toolbar (contents, highlights, page, zoom, bookmarks), highlights with an inline comment box, margin
// note cards, "Note here" in the margin, the tutor's page annotations, the iPad ink overlay and a back stack.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Bookmark, ChevronLeft, ChevronRight, Highlighter, ListTree, Minus, Plus, Sparkles, SquarePen } from "lucide-react";
import { api, fileUrl, type SourceInfo } from "@/lib/api";
import { annotationsFile, annRefs, COLOR_BG, type Ann, type Annotation, type Color } from "@/lib/annotations";
import { addQuote, chat, walkStep } from "@/lib/chat";
import { useFile, useRecords, useTree } from "@/lib/data";
import { SourceDoc } from "@/lib/doc";
import type { Rect } from "@/lib/glyphs";
import { lhSource } from "@/lib/lhlink";
import { quoteFromSelection, type Quote } from "@/lib/normalize";
import { createNote } from "@/lib/noteOps";
import { openTarget } from "@/lib/open";
import { useProject } from "@/lib/project";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { clean, cn, newId, nowIso } from "@/lib/utils";
import { pushBack, readers, readerState, updateView, useLayout, type Pane, type QuoteHints, type ReaderHandle } from "@/lib/workspace";
import { PaneBar } from "../PaneBar";
import { Button, Spinner, Tip, popoverCls } from "../ui";
import { PageView } from "./PageView";
import { AnnLayer, CrossArrows, qkey, type Geo } from "./AnnLayer";
import { HighlightList, NoteBox, Toc } from "./Side";
import { WalkPill } from "./WalkPill";

const GAP = 14; // px between pages
const PAD_TOP = 20;
const PAD_X = 28;
const GUTTER = 320; // the margin column for note cards on wide panes

interface Props { pane: Pane; project: string; source: SourceInfo }
type Sel = { page: number; quote: Quote; rect: DOMRect };

export function Reader({ pane, project, source }: Props) {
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
  const [ghost, setGhost] = useState<null | { page: number; y: number; top: number }>(null);
  const [annRects, setAnnRects] = useState<Record<string, { page: number; rects: Rect[] }>>({});
  const [noteRects, setNoteRects] = useState<Record<string, { page: number; rects: Rect[] }>>({});
  const [geo, setGeo] = useState<Geo>({ rects: new Map(), cols: new Map() });
  const [pageInput, setPageInput] = useState("");
  const [flash, setFlash] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pending = useRef<{ page: number; y?: number } | null>(null);
  const docRef = useRef<SourceDoc | null>(null); docRef.current = doc;
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const lastColor = useRef<Color>("yellow");
  const started = useRef(false);
  const id = source.id;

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
  const gutter = scroll.width >= 980 ? GUTTER : 0;
  const narrow = gutter === 0;
  const maxW = useMemo(() => (doc ? Math.max(...doc.sizes.map((s) => s.w)) : 612), [doc]);
  const fitZoom = useCallback((w: number) => Math.min(2.5, Math.max(0.5, (w - 2 * PAD_X - (w >= 980 ? GUTTER : 0)) / maxW)), [maxW]);
  const tops = useMemo(() => {
    if (!doc) return [] as number[];
    const t: number[] = [];
    let y = PAD_TOP;
    for (const s of doc.sizes) { t.push(Math.round(y)); y += s.h * zoom + GAP; }
    t.push(Math.round(y + 80)); // total height (sentinel)
    return t;
  }, [doc, zoom]);
  const total = tops[tops.length - 1] ?? 0;
  const contentW = Math.max(scroll.width, maxW * zoom + 2 * PAD_X + gutter);
  const pageLeft = useCallback((n: number) => Math.round(Math.max(PAD_X, (contentW - gutter - (docRef.current?.sizes[n - 1].w ?? maxW) * zoom) / 2)), [contentW, gutter, zoom, maxW]);

  const pageAt = useCallback((y: number) => {
    let lo = 0, hi = tops.length - 2;
    if (hi < 0) return 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tops[mid] <= y) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }, [tops]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setScroll((s) => (s.top === el.scrollTop && s.height === el.clientHeight && s.width === el.clientWidth ? s : { top: el.scrollTop, height: el.clientHeight, width: el.clientWidth }));
    setHover((h) => (h ? null : h));
  }, []);
  const fitRef = useRef({ fit, fitZoom }); fitRef.current = { fit, fitZoom };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth < 100) return;
      onScroll();
      if (fitRef.current.fit && started.current) setZoom(fitRef.current.fitZoom(el.clientWidth), true);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc, onScroll]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Reading position: page and y (pt) one third down the viewport. */
  const position = useCallback(() => {
    const el = scroller.current, dd = docRef.current;
    if (!el || !dd) return null;
    const z = zoomRef.current;
    let acc = PAD_TOP, page = 1;
    const at = el.scrollTop + el.clientHeight / 3;
    for (let i = 0; i < dd.sizes.length; i++) { const h = dd.sizes[i].h * z + GAP; if (acc + h > at) { page = i + 1; break; } acc += h; page = i + 1; }
    return { page, y: Math.max(0, (at - acc) / z) };
  }, []);

  const scrollTo = useCallback((page: number, y?: number, smooth = false) => {
    const el = scroller.current, dd = docRef.current;
    if (!el || !dd || !tops.length) { pending.current = { page, y }; return; }
    const p = Math.min(Math.max(1, page), dd.numPages);
    const top = y !== undefined ? tops[p - 1] + y * zoom - el.clientHeight / 3 : tops[p - 1] - 8;
    el.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
  }, [tops, zoom]);

  // keep the reading position across zoom changes; apply jumps requested before layout
  useLayoutEffect(() => {
    const a = pending.current;
    if (!a || !tops.length || !scroller.current) return;
    pending.current = null;
    scrollTo(a.page, a.y);
    onScroll();
  }, [tops, scrollTo, onScroll]);

  function setZoom(z: number, isFit = false) {
    const clamped = Math.round(Math.min(4, Math.max(0.5, z)) * 1000) / 1000;
    if (Math.abs(clamped - zoomRef.current) < 0.002) return;
    const pos = position();
    if (pos) pending.current = pos;
    setFit(isFit);
    setZoomState(clamped);
  }

  // first layout: fit width, then go to the requested page
  useLayoutEffect(() => {
    if (!doc || started.current || !scroller.current) return;
    started.current = true;
    const w = scroller.current.clientWidth;
    const z = fitZoom(w);
    zoomRef.current = z;
    setZoomState(z);
    const nav = pane.view.kind === "source" ? pane.view.nav : undefined;
    pending.current = { page: nav?.page ?? (pane.view.kind === "source" ? pane.view.page : undefined) ?? 1 };
    if (nav?.quote) setTimeout(() => void navigate(nav.page, nav.quote, { spot: true, noBack: true }), 50);
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = useMemo(() => {
    if (!doc || tops.length < 2) return [] as number[];
    const first = pageAt(Math.max(0, scroll.top - scroll.height));
    const last = pageAt(scroll.top + 2 * scroll.height);
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  }, [doc, tops, scroll, pageAt]);
  const curPage = tops.length > 1 ? pageAt(scroll.top + scroll.height / 3) : 1;

  // report the page (URL, last page on Home, the server's view_state)
  useEffect(() => {
    if (!doc) return;
    setPageInput(String(curPage));
    const t = setTimeout(() => {
      updateView(pane.id, { page: curPage });
      localStorage.setItem(`lh.page.${project}.${id}`, String(curPage));
    }, 400);
    return () => clearTimeout(t);
  }, [curPage, doc, pane.id, project, id]);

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
  const navigate = useCallback(async (page: number, quote?: string, opts: { spot?: boolean; noBack?: boolean; smooth?: boolean } & QuoteHints = {}) => {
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
    if (!opts.noBack && from && Math.abs(from.page - target) >= 1 && !chat.get().walk)
      pushBack(pane.id, { view: { kind: "source", source: id, page: from.page }, label: "", sticky: false, scroll: { page: from.page, y: from.y } });
    if (rects) {
      scrollTo(target, rects[0][1], opts.smooth ?? true);
      if (opts.spot) {
        const s = { id: newId("spot"), page: target, rects };
        readerState.set((st) => ({ ...st, spots: { ...st.spots, [id]: s } }));
        if (!chat.get().walk) setTimeout(() => readerState.set((st) => (st.spots[id]?.id === s.id ? { ...st, spots: { ...st.spots, [id]: null } } : st)), 6000);
      }
    } else scrollTo(target, undefined, opts.smooth ?? false);
    return { page: target, rects, status };
  }, [position, scrollTo, pane.id, id]);

  // a navigation request in the pane's view (lh:// links, chat page chips, client tools)
  const navSeq = pane.view.kind === "source" ? pane.view.nav?.seq : undefined;
  useEffect(() => {
    if (!navSeq || !doc || !started.current || pane.view.kind !== "source" || !pane.view.nav) return;
    const nav = pane.view.nav;
    void navigate(nav.page, nav.quote, { spot: !!nav.quote, noBack: true });
  }, [navSeq, doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const reveal = useCallback((targets: { page: number; rects: Rect[] }[]) => {
    const el = scroller.current;
    if (!el || !targets.length) return;
    const z = zoomRef.current;
    const spans = targets.filter((t) => t.rects.length).map((t) => ({ top: tops[t.page - 1] + Math.min(...t.rects.map((r) => r[1])) * z, bottom: tops[t.page - 1] + Math.max(...t.rects.map((r) => r[3])) * z }));
    if (!spans.length) return;
    let top = Math.min(...spans.map((s) => s.top)), bottom = Math.max(...spans.map((s) => s.bottom));
    const vh = el.clientHeight;
    if (bottom - top > vh * 0.8) { top = spans[0].top; bottom = spans[0].bottom; }
    el.scrollTo({ top: Math.max(0, top - Math.max(48, (vh - (bottom - top)) * 0.35)), behavior: "smooth" });
  }, [tops]);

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
    if (from && Math.abs(from.page - page) >= 1) pushBack(pane.id, { view: { kind: "source", source: id, page: from.page }, label: "", sticky: false, scroll: from });
    scrollTo(page, y);
  };

  // ---------------------------------------------------------------- register for client tools and chat chips
  const handle = useRef<ReaderHandle | null>(null);
  handle.current = {
    paneId: pane.id, source: id,
    currentPage: () => position()?.page ?? 1,
    visiblePages: () => {
      const el = scroller.current;
      if (!el || !docRef.current) return [];
      const out: number[] = [];
      for (let p = pageAt(el.scrollTop); p <= pages && tops[p - 1] < el.scrollTop + el.clientHeight; p++) out.push(p);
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
    if (!doc) return;
    const key = pane.id;
    readers.set(key, { ...handle.current!, currentPage: () => handle.current!.currentPage(), visiblePages: () => handle.current!.visiblePages(), visibleRegions: () => handle.current!.visibleRegions(), activeAnnotation: () => handle.current!.activeAnnotation(), selection: () => handle.current!.selection(), navigate: (...a) => handle.current!.navigate(...a), resolve: (...a) => handle.current!.resolve(...a), reveal: (t) => handle.current!.reveal(t) });
    return () => { readers.delete(key); };
  }, [doc, pane.id]);

  // walkthrough keys: only the first reader pane reacts
  const firstReader = layout.panes.find((p) => p.view.kind === "source")?.id === pane.id;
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

  // "+ Note here" hint in the margin column; clicking it creates the note there
  const onGutterMove = (e: React.MouseEvent) => {
    if (narrow || (e.target as HTMLElement).closest("[data-note-card],[data-margin-note],.page")) { if (ghost && !(e.target as HTMLElement).closest("#margin-ghost")) setGhost(null); return; }
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = e.clientY - box.top;
    const n = pageAt(y);
    const pl = pageLeft(n), pw = (doc?.sizes[n - 1].w ?? maxW) * zoom, ph = (doc?.sizes[n - 1].h ?? 792) * zoom;
    const x = e.clientX - box.left;
    if (x > pl + pw + 8 && x < pl + pw + gutter && y >= tops[n - 1] && y <= tops[n - 1] + ph) setGhost({ page: n, y: (y - tops[n - 1]) / zoom, top: y });
    else if (ghost && !(e.target as HTMLElement).closest("#margin-ghost")) setGhost(null);
  };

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
    for (const e of inkEntries ?? []) { const mm = /\/(\d+)\.ink\.png$/.exec(e.path); if (mm) m.set(parseInt(mm[1], 10), fileUrl(project, e.path, e.sha)); }
    return m;
  }, [inkEntries, project]);

  const hlOpen = annotations?.find((a) => a.id === openHl) ?? null;
  const chapters = useMemo(() => (source.toc ?? []).filter((t) => t.level === 1 && t.page != null).map((t) => ({ title: t.title, page: t.page! })), [source.toc]);
  const compact = scroll.width < 640;

  const tools = (
    <>
      <Tip label="Contents"><Button size="icon-sm" variant={side === "toc" ? "subtle" : "ghost"} aria-label="Contents" data-toc-btn onClick={() => setSide((s) => (s === "toc" ? null : "toc"))}><ListTree /></Button></Tip>
      <Tip label="Highlights"><Button size="icon-sm" variant={side === "highlights" ? "subtle" : "ghost"} aria-label="Highlights" data-highlights-btn onClick={() => setSide((s) => (s === "highlights" ? null : "highlights"))}><Highlighter /></Button></Tip>
      <div className="ml-2 flex shrink-0 items-center gap-0.5">
          {!compact && <Button size="icon-sm" onClick={() => jump(Math.max(1, curPage - 1))} aria-label="Previous page"><ChevronLeft /></Button>}
          <input aria-label="Page" data-page-input value={pageInput} inputMode="numeric" onChange={(e) => setPageInput(e.target.value)} onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { if (e.key === "Enter") { jump(Math.max(1, Math.min(pages, Number(pageInput) || 1))); (e.target as HTMLInputElement).blur(); } }}
            className="h-7 w-11 rounded-md border border-stone-200 bg-white text-center text-[13px] tabular-nums focus:border-indigo-400 focus:outline-none" />
          <span className="whitespace-nowrap px-1 text-[13px] tabular-nums text-stone-400">/ {pages}</span>
          {!compact && <Button size="icon-sm" onClick={() => jump(Math.min(pages, curPage + 1))} aria-label="Next page"><ChevronRight /></Button>}
          {!compact && <>
          <div className="mx-1.5 h-5 w-px bg-stone-200" />
          <Button size="icon-sm" onClick={() => setZoom(zoom / 1.2)} aria-label="Zoom out"><Minus /></Button>
          <button onClick={() => setZoom(fitZoom(scroll.width), true)} title="Fit width" data-zoom-label className={cn("h-7 w-12 rounded-md text-center text-[12.5px] tabular-nums", fit ? "text-stone-500" : "text-indigo-600 hover:bg-stone-100")}>{Math.round(zoom * 100)}%</button>
          <Button size="icon-sm" onClick={() => setZoom(zoom * 1.2)} aria-label="Zoom in"><Plus /></Button>
          </>}
      </div>
    </>
  );
  const isBm = bookmarks.includes(curPage);
  const right = (
    <Popover.Root>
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
    </Popover.Root>
  );

  const coarse = matchMedia("(pointer: coarse)").matches;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-reader={id}>
      <PaneBar pane={pane} tools={tools} right={right} />
      <div className="relative flex min-h-0 flex-1">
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
        <div ref={scroller} onScroll={onScroll} onClick={() => setActiveHl(null)} id={`viewer-${pane.id}`} data-viewer className="min-w-0 flex-1 overflow-auto bg-stone-200/60 [-webkit-overflow-scrolling:touch]" style={{ overscrollBehavior: "contain" }}>
          {error ? <div className="p-8 text-center text-[13.5px] text-red-600">Could not open the PDF: {error}</div> : !doc ? <div className="flex h-full items-center justify-center"><Spinner /></div> : (
            <div className="relative" style={{ height: total, width: contentW }} onMouseMove={onGutterMove} onMouseLeave={() => setGhost(null)}>
              {visible.map((n) => (
                <PageView key={n} doc={doc} n={n} zoom={zoom} top={tops[n - 1]} left={pageLeft(n)} inkUrl={inkByPage.get(n)}
                  onClick={onPageClick} onMove={onPageMove} onLeave={() => setHover(null)}>
                  <PageOverlay n={n} zoom={zoom} w={doc.sizes[n - 1].w * zoom} h={doc.sizes[n - 1].h * zoom} narrow={narrow}
                    highlights={byPage.get(n) ?? EMPTY_A} rects={annRects} flash={flash}
                    notes={notesByPage.get(n) ?? []} spot={spot?.page === n ? spot : null} anns={anns} geo={geo}
                    onOpenNote={openNoteFromHere} />
                </PageView>
              ))}
              <CrossArrows anns={anns} geo={geo} tops={tops} left={pageLeft} sizes={doc.sizes} zoom={zoom} narrow={narrow} visible={visible} />
              {ghost && (
                <button id="margin-ghost" onClick={() => noteHere(ghost.page, ghost.y)}
                  className="absolute z-30 flex -translate-y-1/2 items-center gap-1 rounded-md border border-dashed border-stone-300 bg-white/80 px-2 py-0.5 text-[12px] text-stone-500 hover:border-stone-400 hover:text-stone-800"
                  style={{ left: pageLeft(ghost.page) + doc.sizes[ghost.page - 1].w * zoom + 24, top: ghost.top }}>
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
      {walk && firstReader && <WalkPill />}
    </div>
  );
}

const EMPTY: Ann[] = [];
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
function PageOverlay({ n, zoom, w, h, narrow, highlights, rects, flash, notes, spot, anns, geo, onOpenNote }: {
  n: number; zoom: number; w: number; h: number; narrow: boolean; highlights: Annotation[]; rects: Record<string, { page: number; rects: Rect[] }>; flash: string | null;
  notes: NoteCard[]; spot: { id: string; rects: Rect[] } | null; anns: Ann[]; geo: Geo; onOpenNote: (path: string) => void;
}) {
  const [hoverNote, setHoverNote] = useState<string | null>(null);
  const box = (r: Rect, pad = 0) => ({ left: r[0] * zoom - pad, top: r[1] * zoom - pad / 3, width: (r[2] - r[0]) * zoom + 2 * pad, height: (r[3] - r[1]) * zoom + (2 * pad) / 3 });
  // margin column: note cards and the tutor's margin notes, stacked so they never overlap
  const marginNotes = anns.flatMap((a) => {
    if (a.kind !== "margin_note") return [];
    const r = geo.rects.get(qkey(a.at.page, a.at.quote));
    const pg = geo.rects.get(qkey(a.at.page, a.at.quote) + "|page")?.[0]?.[0] ?? a.at.page;
    if (!r || pg !== n) return [];
    let t = 1e9, b = -1e9, rr = -1e9;
    for (const x of r) { t = Math.min(t, x[1]); b = Math.max(b, x[3]); rr = Math.max(rr, x[2]); }
    return [{ id: a.id, y: t * zoom - 4, est: 26 + Math.ceil(a.text.length / 30) * 18, kind: "ann" as const, text: a.text, anchor: { x: rr * zoom, y: ((t + b) / 2) * zoom } }];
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
      <AnnLayer n={n} anns={anns} geo={geo} zoom={zoom} w={w} h={h} narrow={narrow} marginNotes={placed.filter((p) => p.kind === "ann") as never} />
      {placed.map((p) => p.kind === "note" ? (
        <button key={p.id} data-note-card={p.id} onClick={(e) => { e.stopPropagation(); onOpenNote(p.id); }}
          onMouseEnter={() => setHoverNote(p.id)} onMouseLeave={() => setHoverNote(null)}
          className={cn("card-in absolute z-[4] rounded-lg border border-stone-200 bg-white text-left shadow-sm transition hover:border-stone-300 hover:shadow-md",
            narrow ? "right-2 max-w-[180px] px-2.5 py-1.5" : "left-[calc(100%+20px)] w-[260px] px-3 py-2")}
          style={{ top: p.top }}>
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-stone-800"><SquarePen className="size-3.5 shrink-0 text-stone-400" /><span className="truncate">{p.note.title}</span></span>
          {!narrow && <span className="mt-0.5 block truncate text-[12.5px] text-stone-500">{p.note.excerpt || "Empty note"}</span>}
        </button>
      ) : (
        <div key={p.id} data-margin-note={p.id} className={cn("draw-fade absolute z-[4] rounded-md border border-violet-200 bg-violet-50/90 px-2.5 py-1.5 text-[12.5px] italic leading-snug text-violet-800",
          narrow ? "right-2 max-w-[170px]" : "left-[calc(100%+18px)] w-[220px]")} style={{ top: p.top }}>
          {p.text}
        </div>
      ))}
    </>
  );
}
