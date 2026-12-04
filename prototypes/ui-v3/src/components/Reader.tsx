import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Highlighter, ListTree, Minus, Plus, Search, Sparkles, SquarePen, StickyNote } from "lucide-react";
import { pdfjs, type Book } from "@/lib/pdf";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { bbox, bracePath, marginArrow, underlinePaths, type Box } from "@/lib/annot";
import { cn, trunc } from "@/lib/utils";
import { COLOR_BG, COLOR_SWATCH, type Ann, type Color, type Highlight, type Note, type Quote, type Rect } from "@/types";

export type ReaderHandle = {
  goToPage: (n: number, opts?: { yFrac?: number; smooth?: boolean }) => void;
  findRange: (page: number, phrase: string, until?: string) => Promise<Range | null>;
  findRects: (page: number, phrase: string, until?: string) => Promise<Rect[] | null>;
  rectsFromRange: (range: Range, page: number) => Rect[];
  flash: (id: string) => void;
  scrollTop: () => number;
  setScrollTop: (y: number, smooth?: boolean) => void;
  currentPage: () => number;
  reveal: (targets: { page: number; rects: Rect[] }[]) => void;
};

export type Chapter = { title: string; page: number; label: string };
export type NewNoteAt = { page: number; y: number; quote?: string; rects?: Rect[] };
export type Spot = { id: string; page: number; rects: Rect[] };

type Props = {
  book: Book;
  startPage: number;
  highlights: Highlight[];
  notes: Note[];
  anns: Ann[];
  spot: Spot | null;
  chapters: Chapter[];
  trayCount: number;
  focusMode: boolean;
  barLeft: ReactNode;
  barRight: ReactNode;
  onAddHighlight: (h: Omit<Highlight, "id" | "created">) => Highlight;
  onUpdateHighlight: (id: string, patch: Partial<Highlight>) => void;
  onDeleteHighlight: (id: string) => void;
  onAsk: (q: Quote) => void;
  onNewNote: (at: NewNoteAt) => void;
  onExpand: (h: Highlight, comment: string) => void;
  onOpenNote: (id: string) => void;
  onPageChange: (n: number) => void;
  onSwipe: ((dir: 1 | -1) => void) | null;
  onLayout: (narrow: boolean) => void;
};

type PageEntry = { el: HTMLDivElement; ensure: () => Promise<void> };
// resolved geometry of the passages the annotations refer to, plus each page's text column
export type Geo = { rects: Map<string, Rect[]>; cols: Map<number, [number, number]> };
const qkey = (page: number, text: string, until?: string) => `${page}|${text}|${until ?? ""}`;
const inkStore = new Map<number, [number, number, number][][]>();
const DAY = 86400000;
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

export const Reader = forwardRef<ReaderHandle, Props>(function Reader(props, ref) {
  const { book } = props;
  const viewer = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const registry = useRef(new Map<number, PageEntry>());
  const [scale, setScale] = useState(1);
  const [fit, setFit] = useState(true);
  const [gutter, setGutter] = useState(0);
  const [side, setSide] = useState<null | "toc" | "highlights">(null);
  const [page, setPage] = useState(props.startPage);
  const [pageInput, setPageInput] = useState(String(props.startPage));
  const [sel, setSel] = useState<null | { range: Range; page: number; rect: DOMRect }>(null);
  const [openHl, setOpenHl] = useState<string | null>(null);
  const [hover, setHover] = useState<null | { text: string; x: number; y: number }>(null);
  const [chromeShown, setChromeShown] = useState(true);
  const [marginMenu, setMarginMenu] = useState<null | { page: number; y: number; x: number; top: number }>(null);
  const [ghost, setGhost] = useState<null | { x: number; y: number }>(null);
  const [geo, setGeo] = useState<Geo>({ rects: new Map(), cols: new Map() });
  const [layoutTick, setLayoutTick] = useState(0);
  const keepPage = useRef(props.startPage);
  const lastColor = useRef<Color>("yellow");

  // layout: on wide screens the page leaves a margin column on the right for note cards and margin notes
  const layout = useCallback(() => {
    const w = viewer.current?.clientWidth ?? 800;
    const g = w >= 980 ? 320 : 0;
    const s = Math.min(1.9, Math.max(0.5, (w - 56 - g) / book.sizes[0][0]));
    return { g, s };
  }, [book]);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      if ((viewer.current?.clientWidth ?? 0) < 200) return;
      const { g, s } = layout(); setGutter(g); props.onLayout(g === 0);
      if (fit) { keepPage.current = currentPage(); setScale(s); }
      setLayoutTick(t => t + 1);
    });
    if (viewer.current) ro.observe(viewer.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, layout]);

  const currentPage = useCallback(() => {
    const v = viewer.current; if (!v) return 1;
    const mid = v.scrollTop + v.clientHeight * 0.3; let cur = 1;
    for (let i = 1; i <= book.sizes.length; i++) { const e = registry.current.get(i); if (!e) continue; if (e.el.offsetTop <= mid) cur = i; else break; }
    return cur;
  }, [book]);

  useLayoutEffect(() => {
    const v = viewer.current; const e = registry.current.get(keepPage.current); if (!v || !e) return;
    v.scrollTop = e.el.offsetTop - 12;
    setLayoutTick(t => t + 1);
  }, [scale]);

  const goToPage = useCallback((n: number, opts: { yFrac?: number; smooth?: boolean } = {}) => {
    const v = viewer.current; const e = registry.current.get(n); if (!v || !e) return;
    const top = e.el.offsetTop - 12 + (opts.yFrac ? opts.yFrac * e.el.offsetHeight - v.clientHeight * 0.3 : 0);
    v.scrollTo({ top: Math.max(0, top), behavior: opts.smooth ? "smooth" : "auto" });
  }, []);

  const rectsFromRange = useCallback((range: Range, n: number): Rect[] => {
    const el = registry.current.get(n)!.el; const pr = el.getBoundingClientRect();
    const raw = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1 && r.height < pr.height * 0.05 && r.left >= pr.left - 2 && r.right <= pr.right + 2);
    const lines: { top: number; bottom: number; left: number; right: number }[] = [];
    for (const r of raw.sort((a, b) => a.top - b.top || a.left - b.left)) {
      const l = lines.find(l => Math.abs(l.top - r.top) < r.height * 0.5);
      if (l) { l.left = Math.min(l.left, r.left); l.right = Math.max(l.right, r.right); l.bottom = Math.max(l.bottom, r.bottom); }
      else lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
    return lines.map(l => [(l.left - pr.left) / pr.width, (l.top - pr.top) / pr.height, (l.right - l.left) / pr.width, (l.bottom - l.top) / pr.height]);
  }, []);

  // find a passage in the page's text layer (whitespace and quote style are ignored); `until` extends it to a later passage
  const findRange = useCallback(async (n: number, phrase: string, until?: string) => {
    const e = registry.current.get(n); if (!e) return null;
    await e.ensure();
    const tl = e.el.querySelector(".textLayer"); if (!tl) return null;
    const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT); const map: [Text, number][] = []; let flat = "";
    const norm = (c: string) => c.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[−–]/g, "-");
    while (w.nextNode()) { const node = w.currentNode as Text; for (let i = 0; i < node.data.length; i++) if (!/\s/.test(node.data[i])) { flat += norm(node.data[i]); map.push([node, i]); } }
    const target = norm(phrase).replace(/\s+/g, ""); const i = flat.indexOf(target); if (i < 0) return null;
    let end = i + target.length - 1;
    if (until) { const t2 = norm(until).replace(/\s+/g, ""); const j = flat.indexOf(t2, i); if (j >= 0) end = j + t2.length - 1; }
    const r = document.createRange(); r.setStart(map[i][0], map[i][1]); const [en, eo] = map[end]; r.setEnd(en, eo + 1);
    return r;
  }, []);
  const findRects = useCallback(async (n: number, phrase: string, until?: string) => { const r = await findRange(n, phrase, until); return r ? rectsFromRange(r, n) : null; }, [findRange, rectsFromRange]);

  // the text column of a page, from its text-layer spans (for routing arrows through the margin)
  const columnOf = useCallback(async (n: number): Promise<[number, number] | null> => {
    const e = registry.current.get(n); if (!e) return null; await e.ensure();
    const pr = e.el.getBoundingClientRect(); let l = 1, r = 0;
    e.el.querySelectorAll<HTMLElement>(".textLayer span").forEach(s => { const b = s.getBoundingClientRect(); if (b.width < 2 || !s.textContent?.trim()) return; l = Math.min(l, (b.left - pr.left) / pr.width); r = Math.max(r, (b.right - pr.left) / pr.width); });
    return r > l ? [l, r] : null;
  }, []);

  const flash = useCallback((id: string) => {
    setTimeout(() => document.querySelectorAll<HTMLElement>(`[data-hl="${id}"]`).forEach(d => { d.classList.remove("hl-flash"); void d.offsetWidth; d.classList.add("hl-flash"); }), 80);
  }, []);

  // scroll so that all the targets are on screen if they fit; otherwise the first one
  const reveal = useCallback((targets: { page: number; rects: Rect[] }[]) => {
    const v = viewer.current; if (!v) return;
    const spans = targets.map(t => { const e = registry.current.get(t.page)?.el; if (!e || !t.rects.length) return null;
      return { top: e.offsetTop + Math.min(...t.rects.map(r => r[1])) * e.offsetHeight, bottom: e.offsetTop + Math.max(...t.rects.map(r => r[1] + r[3])) * e.offsetHeight }; }).filter(Boolean) as { top: number; bottom: number }[];
    if (!spans.length) return;
    let top = Math.min(...spans.map(s => s.top)), bottom = Math.max(...spans.map(s => s.bottom));
    const vh = v.clientHeight;
    if (bottom - top > vh * 0.8) { top = spans[0].top; bottom = spans[0].bottom; }
    v.scrollTo({ top: Math.max(0, top - Math.max(48, (vh - (bottom - top)) * 0.35)), behavior: "smooth" });
  }, []);

  useImperativeHandle(ref, () => ({
    goToPage, findRange, findRects, rectsFromRange, flash, currentPage, reveal,
    scrollTop: () => viewer.current?.scrollTop ?? 0,
    setScrollTop: (y: number, smooth?: boolean) => viewer.current?.scrollTo({ top: y, behavior: smooth ? "smooth" : "auto" }),
  }), [goToPage, findRange, findRects, rectsFromRange, flash, currentPage, reveal]);

  // resolve every passage the annotations name, at the current zoom
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const rects = new Map<string, Rect[]>(); const cols = new Map<number, [number, number]>();
      const want = (p: number, t: string, u?: string) => ({ p, t, u });
      const refs = props.anns.flatMap(a => a.kind === "arrow" ? [want(a.from.page, a.from.text), want(a.to.page, a.to.text)] : a.kind === "bracket" ? [want(a.at.page, a.at.text, a.through)] : [want(a.at.page, a.at.text)]);
      for (const r of refs) {
        const k = qkey(r.p, r.t, r.u); if (rects.has(k)) continue;
        const found = await findRects(r.p, r.t, r.u); if (found?.length) rects.set(k, found);
        if (!cols.has(r.p)) { const c = await columnOf(r.p); if (c) cols.set(r.p, c); }
      }
      if (!cancelled) setGeo({ rects, cols });
    })();
    return () => { cancelled = true; };
  }, [props.anns, scale, findRects, columnOf]);

  const onScroll = () => {
    const p = currentPage();
    if (p !== page) { setPage(p); setPageInput(String(p)); props.onPageChange(p); }
    setSel(null); setHover(null); setMarginMenu(null); setGhost(null);
  };

  // selection → menu
  useEffect(() => {
    let t: number | undefined;
    const onSel = () => {
      clearTimeout(t);
      t = window.setTimeout(() => {
        const s = getSelection();
        if (!s || !s.rangeCount || s.isCollapsed) { setSel(null); return; }
        const r = s.getRangeAt(0);
        const node = r.startContainer.nodeType === 1 ? (r.startContainer as Element) : r.startContainer.parentElement;
        const pg = node?.closest<HTMLElement>("[data-page]");
        if (!pg || !viewer.current?.contains(pg)) { setSel(null); return; }
        setSel({ range: r.cloneRange(), page: +pg.dataset.page!, rect: r.getBoundingClientRect() }); setMarginMenu(null);
      }, 180);
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  const done = () => { getSelection()?.removeAllRanges(); setSel(null); };
  const highlightSelection = () => {
    if (!sel) return;
    const rects = rectsFromRange(sel.range, sel.page); if (!rects.length) return;
    const h = props.onAddHighlight({ page: sel.page, rects, color: lastColor.current, note: "", text: clean(sel.range.toString()), author: "you" });
    done(); setOpenHl(h.id);
  };
  const noteFromSelection = () => {
    if (!sel) return;
    const rects = rectsFromRange(sel.range, sel.page);
    props.onNewNote({ page: sel.page, y: rects[0]?.[1] ?? 0.2, quote: clean(sel.range.toString()), rects }); done();
  };
  const askSelection = () => { if (!sel) return; props.onAsk({ text: clean(sel.range.toString()), page: sel.page }); done(); };

  // a click in the margin (outside the text column, or in the empty column beside the page) offers a note there
  const pageAtY = (clientY: number) => {
    for (const [n, e] of registry.current) { const r = e.el.getBoundingClientRect(); if (clientY >= r.top && clientY <= r.bottom) return { n, r }; }
    return null;
  };
  const onGutterClick = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget || !getSelection()?.isCollapsed) return;
    const hit = pageAtY(e.clientY); if (!hit || e.clientX < hit.r.right) { setMarginMenu(null); return; }
    setMarginMenu({ page: hit.n, y: (e.clientY - hit.r.top) / hit.r.height, x: e.clientX, top: e.clientY });
  };
  const onGutterMove = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget || narrow) { if (ghost) setGhost(null); return; }
    const hit = pageAtY(e.clientY);
    if (hit && e.clientX > hit.r.right + 8 && e.clientX < hit.r.right + gutter) setGhost({ x: hit.r.right + 24, y: e.clientY }); else if (ghost) setGhost(null);
  };

  const zoom = (f: number) => { keepPage.current = currentPage(); setFit(false); setScale(s => Math.min(3, Math.max(0.5, s * f))); };
  const fitWidth = () => { keepPage.current = currentPage(); setFit(true); setScale(layout().s); };
  const toggleSide = (s: "toc" | "highlights") => { keepPage.current = currentPage(); setSide(cur => (cur === s ? null : s)); };

  // focus mode: chrome hides; shows on hover at the top or a tap on the page
  useEffect(() => { setChromeShown(!props.focusMode); }, [props.focusMode]);
  const hideTimer = useRef<number>(0);
  const showChrome = () => { clearTimeout(hideTimer.current); setChromeShown(true); };
  const scheduleHide = () => { if (!props.focusMode) return; clearTimeout(hideTimer.current); hideTimer.current = window.setTimeout(() => setChromeShown(false), 1400); };

  // swipe between walkthrough steps
  const touch0 = useRef<{ x: number; y: number } | null>(null);

  const coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  const hlOpen = props.highlights.find(h => h.id === openHl) || null;
  const narrow = gutter === 0;

  // annotations whose two ends are on different pages are drawn over the whole column of pages
  const crossArrows = useMemo(() => {
    void layoutTick;
    const host = content.current; if (!host) return [];
    return props.anns.flatMap(a => {
      if (a.kind !== "arrow" || a.from.page === a.to.page) return [];
      const ra = geo.rects.get(qkey(a.from.page, a.from.text)), rb = geo.rects.get(qkey(a.to.page, a.to.text));
      const pa = registry.current.get(a.from.page)?.el, pb = registry.current.get(a.to.page)?.el;
      if (!ra || !rb || !pa || !pb) return [];
      const A = bbox(ra, pa.offsetWidth, pa.offsetHeight, 4, 2, pa.offsetLeft, pa.offsetTop);
      const B = bbox(rb, pb.offsetWidth, pb.offsetHeight, 4, 2, pb.offsetLeft, pb.offsetTop);
      const col = Math.max(geo.cols.get(a.from.page)?.[1] ?? 0.88, geo.cols.get(a.to.page)?.[1] ?? 0.88);
      return [{ a, ...marginArrow(A, B, pa.offsetLeft + col * pa.offsetWidth + 6) }];
    });
  }, [props.anns, geo, layoutTick, scale]);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {props.focusMode && <div className="absolute inset-x-0 top-0 z-30 h-3" onMouseEnter={showChrome} />}
      <div onMouseEnter={showChrome} onMouseLeave={scheduleHide}
        className={cn("z-30 flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 bg-white/95 px-2 backdrop-blur transition-transform duration-200",
          props.focusMode && "absolute inset-x-0 top-0 shadow-sm", props.focusMode && !chromeShown && "-translate-y-full")}>
        {props.barLeft}
        <div className="mx-1 h-5 w-px bg-stone-200" />
        <Tip label="Contents"><Button size="icon-sm" variant={side === "toc" ? "subtle" : "ghost"} onClick={() => toggleSide("toc")} aria-label="Contents"><ListTree /></Button></Tip>
        <Tip label="Highlights"><Button size="icon-sm" variant={side === "highlights" ? "subtle" : "ghost"} onClick={() => toggleSide("highlights")} aria-label="Highlights"><Highlighter /></Button></Tip>
        <div className="flex-1" />
        <div className="flex shrink-0 items-center gap-0.5 max-md:hidden">
          <Button size="icon-sm" onClick={() => goToPage(Math.max(1, page - 1))} aria-label="Previous page"><ChevronLeft /></Button>
          <input aria-label="Page" value={pageInput} inputMode="numeric" onChange={e => setPageInput(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { const n = Math.max(1, Math.min(book.sizes.length, +pageInput || 1)); goToPage(n); (e.target as HTMLInputElement).blur(); } }}
            className="h-7 w-11 rounded-md border border-stone-200 bg-white text-center text-[13px] tabular-nums focus:border-indigo-400 focus:outline-none" />
          <span className="whitespace-nowrap px-1 text-[13px] tabular-nums text-stone-400">/ {book.sizes.length}</span>
          <Button size="icon-sm" onClick={() => goToPage(Math.min(book.sizes.length, page + 1))} aria-label="Next page"><ChevronRight /></Button>
          <div className="mx-1.5 h-5 w-px bg-stone-200" />
          <Button size="icon-sm" onClick={() => zoom(1 / 1.2)} aria-label="Zoom out"><Minus /></Button>
          <button onClick={fitWidth} title="Fit width" id="zoom-label" className={cn("h-7 w-12 rounded-md text-center text-[12.5px] tabular-nums", fit ? "text-stone-500" : "text-indigo-600 hover:bg-stone-100")}>{Math.round(scale * 100)}%</button>
          <Button size="icon-sm" onClick={() => zoom(1.2)} aria-label="Zoom in"><Plus /></Button>
        </div>
        <div className="flex-1" />
        {props.barRight}
      </div>

      <div className="relative flex min-h-0 flex-1">
        {side && (
          <aside className={cn("absolute inset-y-0 left-0 z-20 flex w-72 flex-col border-r border-stone-200 bg-white shadow-xl", !props.focusMode && "lg:static lg:shadow-none")}>
            <div className="mx-3 mb-1 mt-3 flex rounded-lg bg-stone-100 p-0.5 text-[12.5px]">
              {(["toc", "highlights"] as const).map(s => <button key={s} onClick={() => setSide(s)} className={cn("flex-1 rounded-md py-1", side === s ? "bg-white font-medium shadow-sm" : "text-stone-500")}>{s === "toc" ? "Contents" : "Highlights"}</button>)}
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-6">
              {side === "toc" ? <Toc items={book.outline} current={page} onGo={n => { goToPage(n); if (coarse) setSide(null); }} />
                : <HighlightList highlights={props.highlights} chapters={props.chapters} onGo={h => { goToPage(h.page, { yFrac: h.rects[0][1] }); flash(h.id); if (coarse) setSide(null); }} />}
            </div>
          </aside>
        )}

        <div ref={viewer} onScroll={onScroll} id="viewer"
          onClick={e => { if (props.focusMode && getSelection()?.isCollapsed && !(e.target as HTMLElement).closest("button,[data-hl-hit]")) setChromeShown(s => !s); }}
          onTouchStart={e => { touch0.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
          onTouchEnd={e => { const t = touch0.current; touch0.current = null; if (!t || !props.onSwipe) return; const dx = e.changedTouches[0].clientX - t.x, dy = e.changedTouches[0].clientY - t.y; if (Math.abs(dx) > 80 && Math.abs(dy) < 50 && getSelection()?.isCollapsed) props.onSwipe(dx < 0 ? 1 : -1); }}
          className={cn("min-w-0 flex-1 overflow-auto bg-stone-200/60 [-webkit-overflow-scrolling:touch]", props.focusMode && "bg-stone-100")}>
          <div ref={content} onClick={onGutterClick} onMouseMove={onGutterMove} onMouseLeave={() => setGhost(null)}
            className={cn("relative pb-28", props.focusMode ? "pt-8" : "pt-5")} style={{ paddingRight: gutter, ["--gutter-card" as string]: `${Math.max(220, gutter - 70)}px` }}>
            {book.sizes.map(([w, h], i) => (
              <PdfPage key={`${i + 1}@${scale.toFixed(3)}`} n={i + 1} book={book} scale={scale} w={w * scale} h={h * scale}
                registry={registry.current} eager={Math.abs(i + 1 - keepPage.current) <= 1} narrow={narrow}
                highlights={props.highlights.filter(x => x.page === i + 1)}
                notes={props.notes.filter(x => x.anchor?.page === i + 1)}
                anns={props.anns} geo={geo}
                spot={props.spot?.page === i + 1 ? props.spot : null}
                onHighlightClick={id => setOpenHl(id)} onOpenNote={props.onOpenNote}
                onMargin={(y, x, top) => setMarginMenu({ page: i + 1, y, x, top })}
                onHover={setHover} />
            ))}
            {crossArrows.length > 0 && (
              <svg className="pointer-events-none absolute left-0 top-0 z-[5] overflow-visible" width="1" height="1" id="cross-arrows">
                <ArrowDefs id="ah-x" />
                {crossArrows.map(({ a, d, apex }) => (
                  <g key={a.id} data-ann={a.id} data-ann-kind="arrow">
                    <path className="draw-in" pathLength={1} d={d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" markerEnd="url(#ah-x)" />
                    {a.kind === "arrow" && a.label && <AnnLabel x={narrow ? apex.x - 8 : apex.x + 6} y={apex.y} text={a.label} scale={scale} anchor={narrow ? "end" : "start"} />}
                  </g>
                ))}
              </svg>
            )}
          </div>
        </div>
      </div>

      {sel && (
        <div className="fixed z-40 flex gap-0.5 rounded-lg bg-stone-900 p-1 shadow-xl" id="sel-menu"
          style={{ top: Math.min(innerHeight - 56, Math.max(56, coarse ? sel.rect.bottom + 14 : sel.rect.top - 46)), left: Math.min(innerWidth - 360, Math.max(8, sel.rect.left + sel.rect.width / 2 - 170)) }}
          onMouseDown={e => e.preventDefault()}>
          <button id="sel-highlight" onClick={highlightSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><Highlighter className="size-3.5" />Highlight</button>
          <button id="sel-note" onClick={noteFromSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><SquarePen className="size-3.5" />New note</button>
          <button id="sel-ask" onClick={askSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><Sparkles className="size-3.5" />{props.trayCount ? `Add to question (${props.trayCount + 1})` : "Ask tutor"}</button>
        </div>
      )}

      {marginMenu && (
        <MarginMenu at={marginMenu} onClose={() => setMarginMenu(null)} onNew={() => { props.onNewNote({ page: marginMenu.page, y: marginMenu.y }); setMarginMenu(null); }} />
      )}
      {ghost && !marginMenu && (
        <div id="margin-ghost" className="pointer-events-none fixed z-30 flex -translate-y-1/2 items-center gap-1 rounded-md border border-dashed border-stone-300 bg-white/70 px-2 py-0.5 text-[12px] text-stone-400" style={{ left: ghost.x, top: ghost.y }}>
          <Plus className="size-3" />Note here
        </div>
      )}

      {hover && !hlOpen && (
        <div id="hover-note" className="pointer-events-none fixed z-40 max-w-[260px] rounded-lg bg-stone-900 px-2.5 py-1.5 text-[12.5px] leading-snug text-white shadow-lg" style={{ top: hover.y + 16, left: Math.min(innerWidth - 270, hover.x + 8) }}>{hover.text}</div>
      )}

      {hlOpen && (
        <NoteBox key={hlOpen.id} h={hlOpen} focus={!coarse && !hlOpen.note}
          onColor={c => { lastColor.current = c; props.onUpdateHighlight(hlOpen.id, { color: c }); }}
          onClose={note => { props.onUpdateHighlight(hlOpen.id, { note }); setOpenHl(null); }}
          onDelete={() => { props.onDeleteHighlight(hlOpen.id); setOpenHl(null); }}
          onExpand={note => { props.onUpdateHighlight(hlOpen.id, { note }); setOpenHl(null); props.onExpand(hlOpen, note); }}
          onAsk={note => { props.onUpdateHighlight(hlOpen.id, { note }); setOpenHl(null); props.onAsk({ text: hlOpen.text, page: hlOpen.page }); }} />
      )}
    </div>
  );
});

function MarginMenu({ at, onClose, onNew }: { at: { x: number; top: number }; onClose: () => void; onNew: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const t = setTimeout(() => document.addEventListener("pointerdown", down), 0); document.addEventListener("keydown", key);
    return () => { clearTimeout(t); document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [onClose]);
  return (
    <div ref={box} id="margin-menu" className="card-in fixed z-40 rounded-lg bg-stone-900 p-1 shadow-xl" style={{ top: Math.min(innerHeight - 50, at.top - 18), left: Math.min(innerWidth - 170, Math.max(8, at.x - 20)) }}>
      <button id="margin-new-note" onClick={onNew} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><SquarePen className="size-3.5" />New note here</button>
    </div>
  );
}

function ArrowDefs({ id }: { id: string }) {
  return <defs><marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0.5L10 5L0 9.5z" fill="var(--color-ai)" /></marker></defs>;
}
function AnnLabel({ x, y, text, scale, anchor = "start" }: { x: number; y: number; text: string; scale: number; anchor?: "start" | "end" }) {
  return <text x={x} y={y} dy="0.35em" textAnchor={anchor} fill="var(--color-ai)" fontSize={Math.max(11.5, Math.min(14, 12 * scale))} fontStyle="italic" fontFamily="Inter, sans-serif"
    stroke="white" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke" className="draw-fade">{text}</text>;
}

function Toc({ items, current, onGo }: { items: Book["outline"]; current: number; onGo: (n: number) => void }) {
  const flat = useMemo(() => items.flatMap(it => [it, ...it.children]), [items]);
  const cur = [...flat].reverse().find(it => it.page != null && it.page <= current);
  const curRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { curRef.current?.scrollIntoView({ block: "center" }); }, []);
  return (
    <div className="pt-1">
      {flat.map((it, i) => (
        <button key={i} ref={it === cur ? curRef : undefined} disabled={it.page == null} onClick={() => it.page && onGo(it.page)}
          className={cn("flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-stone-50", it.depth === 2 && "pl-6 text-stone-600", it.depth === 1 && "font-medium", it === cur && "bg-indigo-50 text-indigo-700 hover:bg-indigo-50")}>
          <span className="min-w-0 flex-1 truncate">{it.title}</span>
          <span className="text-[11.5px] tabular-nums text-stone-400">{it.page}</span>
        </button>
      ))}
    </div>
  );
}

function HighlightList({ highlights, chapters, onGo }: { highlights: Highlight[]; chapters: Chapter[]; onGo: (h: Highlight) => void }) {
  const [q, setQ] = useState("");
  const [by, setBy] = useState<"date" | "chapter">("date");
  const groups = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const list = highlights.filter(h => !ql || h.text.toLowerCase().includes(ql) || h.note.toLowerCase().includes(ql));
    const key = (h: Highlight) => {
      if (by === "chapter") { const c = [...chapters].reverse().find(c => c.page <= h.page); return c ? c.label : "Front matter"; }
      const age = Date.now() - h.created;
      return age < DAY ? "Today" : age < 2 * DAY ? "Yesterday" : age < 7 * DAY ? "Earlier this week" : "Older";
    };
    const order: string[] = []; const m = new Map<string, Highlight[]>();
    const sorted = [...list].sort((a, b) => (by === "date" ? b.created - a.created : a.page - b.page || a.rects[0][1] - b.rects[0][1]));
    for (const h of sorted) { const k = key(h); if (!m.has(k)) { m.set(k, []); order.push(k); } m.get(k)!.push(h); }
    if (by === "chapter") order.sort((a, b) => (m.get(a)![0].page - m.get(b)![0].page));
    return order.map(k => [k, m.get(k)!] as const);
  }, [highlights, chapters, q, by]);
  return (
    <div className="pt-1">
      <div className="sticky top-0 z-10 space-y-2 bg-white px-1 pb-2 pt-1">
        <label className="flex h-8 items-center gap-2 rounded-md border border-stone-200 px-2 focus-within:border-indigo-400">
          <Search className="size-3.5 text-stone-400" />
          <input id="hl-search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search highlights and notes" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" />
        </label>
        <div className="flex items-center gap-1 text-[12px] text-stone-500">
          Group by
          {(["date", "chapter"] as const).map(b => <button key={b} data-group={b} onClick={() => setBy(b)} className={cn("rounded px-1.5 py-0.5", by === b ? "bg-stone-100 font-medium text-stone-900" : "hover:bg-stone-50")}>{b === "date" ? "Date" : "Chapter"}</button>)}
        </div>
      </div>
      {groups.length === 0 && <p className="px-2 py-3 text-[13px] leading-relaxed text-stone-500">{q ? "Nothing matches." : "No highlights yet. Select text on a page and choose Highlight."}</p>}
      {groups.map(([k, hs]) => (
        <div key={k} className="mb-2">
          <div className="px-2 pb-1 pt-2 text-[11.5px] font-medium uppercase tracking-wide text-stone-400" data-group-title>{k}</div>
          {hs.map(h => (
            <button key={h.id} onClick={() => onGo(h)} data-hl-item className="block w-full rounded-md px-2 py-2 text-left hover:bg-stone-50">
              <div className="border-l-[3px] pl-2 text-[13px] leading-snug text-stone-700" style={{ borderColor: h.author === "tutor" ? "var(--color-ai)" : COLOR_SWATCH[h.color] }}>{trunc(h.text, 140)}</div>
              {h.note && <div className="mt-1 pl-3 text-[13px] text-stone-900">{h.note}</div>}
              <div className="mt-1 pl-3 text-[11.5px] text-stone-400">p. {h.page} · {h.author === "tutor" ? "tutor" : "you"}</div>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function NoteBox({ h, focus, onColor, onClose, onDelete, onAsk, onExpand }: { h: Highlight; focus: boolean; onColor: (c: Color) => void; onClose: (note: string) => void; onDelete: () => void; onAsk: (note: string) => void; onExpand: (note: string) => void }) {
  const [text, setText] = useState(h.note);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -999, left: 0 });
  useLayoutEffect(() => {
    const els = [...document.querySelectorAll(`[data-hl="${h.id}"]`)]; const el = els[els.length - 1]; if (!el) return;
    const r = el.getBoundingClientRect(); const bh = box.current?.offsetHeight ?? 170;
    setPos({ top: r.bottom + 8 + bh > innerHeight ? Math.max(56, r.top - bh - 8) : r.bottom + 8, left: Math.min(innerWidth - 332, Math.max(8, r.left)) });
  }, [h.id]);
  const latest = useRef(text); latest.current = text;
  useEffect(() => {
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(latest.current.trim()); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(latest.current.trim()); };
    setTimeout(() => document.addEventListener("pointerdown", down), 0); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tutor = h.author === "tutor";
  return (
    <div ref={box} id="note-box" className="card-in fixed z-40 w-[320px] rounded-xl border border-stone-200 bg-white shadow-[0_8px_30px_rgba(0,0,0,0.10)]" style={pos}>
      <div className="flex items-center gap-2 px-3.5 pt-3">
        {tutor ? (
          <><span className="flex size-5 items-center justify-center rounded-full bg-violet-100 text-violet-700"><Sparkles className="size-3" /></span><span className="text-[12px] font-medium text-stone-500">Highlighted by the tutor</span></>
        ) : (
          (Object.keys(COLOR_SWATCH) as Color[]).map(c => (
            <button key={c} aria-label={c} data-color={c} onClick={() => onColor(c)}
              className={cn("size-[18px] rounded-full ring-offset-2 transition", h.color === c && "ring-2 ring-stone-800")} style={{ background: COLOR_SWATCH[c] }} />
          ))
        )}
      </div>
      <div className="px-3.5 pb-3 pt-2">
        <div className="mb-2 line-clamp-2 border-l-2 pl-2 text-[12.5px] text-stone-500" style={{ borderColor: tutor ? "var(--color-ai)" : COLOR_SWATCH[h.color] }}>{h.text}</div>
        <textarea id="comment-input" autoFocus={focus} value={text} onChange={e => setText(e.target.value)} placeholder="Add a short comment"
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onClose(text.trim()); } }}
          className="min-h-[56px] w-full resize-none rounded-lg border border-stone-200 px-2.5 py-2 text-[13.5px] leading-snug focus:border-indigo-400 focus:outline-none" />
        <div className="mt-1 text-[11.5px] text-stone-400">Enter saves the comment</div>
        <div className="mt-2 flex items-center gap-3 text-[12.5px]">
          <button id="expand-note" className="flex items-center gap-1 font-medium text-stone-800 hover:underline" onClick={() => onExpand(text.trim())}><SquarePen className="size-3.5" />Expand into note</button>
          <button className="font-medium text-violet-700 hover:underline" onClick={() => onAsk(text.trim())}>Ask tutor</button>
          <div className="flex-1" />
          <button className="text-stone-500 hover:text-red-600" onClick={onDelete}>Delete</button>
        </div>
      </div>
    </div>
  );
}

type PageProps = {
  n: number; book: Book; scale: number; w: number; h: number; eager: boolean; narrow: boolean;
  registry: Map<number, PageEntry>; highlights: Highlight[]; notes: Note[]; anns: Ann[]; geo: Geo; spot: Spot | null;
  onHighlightClick: (id: string) => void; onOpenNote: (id: string) => void;
  onMargin: (y: number, clientX: number, clientY: number) => void;
  onHover: (h: null | { text: string; x: number; y: number }) => void;
};

// the first line of a note to show on its margin card: its first own paragraph, else the quote
export function noteExcerpt(html: string) {
  const d = new DOMParser().parseFromString(html, "text/html");
  const own = [...d.body.querySelectorAll("p, li, h2, h3")].find(p => !p.closest("blockquote") && p.textContent?.trim());
  return clean((own ?? d.body).textContent ?? "");
}

function PdfPage({ n, book, scale, w, h, eager, narrow, registry, highlights, notes, anns, geo, spot, onHighlightClick, onOpenNote, onMargin, onHover }: PageProps) {
  const el = useRef<HTMLDivElement>(null);
  const ink = useRef<HTMLCanvasElement>(null);
  const [want, setWant] = useState(eager);
  const done = useRef<Promise<void> | null>(null);
  const resolveWant = useRef<(() => void) | null>(null);
  const col = useRef<[number, number] | null>(null);
  const [hoverNote, setHoverNote] = useState<string | null>(null);

  useLayoutEffect(() => {
    const ready = new Promise<void>(r => (resolveWant.current = r));
    registry.set(n, { el: el.current!, ensure: () => { setWant(true); return ready; } });
    return () => { if (registry.get(n)?.el === el.current) registry.delete(n); };
  }, [n, registry]);

  useEffect(() => {
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) setWant(true); }, { rootMargin: "900px 0px" });
    io.observe(el.current!); return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!want || done.current) return;
    let cancelled = false;
    done.current = (async () => {
      const page = await book.doc.getPage(n); if (cancelled) return;
      const vp = page.getViewport({ scale }); const dpr = Math.min(devicePixelRatio || 1, 2);
      const root = el.current!;
      const c = document.createElement("canvas"); c.className = "absolute inset-0 h-full w-full"; c.width = vp.width * dpr; c.height = vp.height * dpr;
      root.prepend(c);
      await page.render({ canvasContext: c.getContext("2d")!, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise;
      const tl = document.createElement("div"); tl.className = "textLayer"; root.appendChild(tl);
      root.style.setProperty("--scale-factor", String(vp.scale));
      await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp }).render();
      if (ink.current) { ink.current.width = vp.width * dpr; ink.current.height = vp.height * dpr; drawInk(); }
      resolveWant.current?.();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);

  const drawInk = () => {
    const c = ink.current; if (!c) return; const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#1e3a8a";
    for (const s of inkStore.get(n) || []) for (let i = 1; i < s.length; i++) {
      ctx.lineWidth = (0.9 + 2.2 * s[i][2]) * (c.width / 600); ctx.beginPath();
      ctx.moveTo(s[i - 1][0] * c.width, s[i - 1][1] * c.height); ctx.lineTo(s[i][0] * c.width, s[i][1] * c.height); ctx.stroke();
    }
  };

  // Pencil writes (pointerType pen); a mouse writes with Alt/Option held. Fingers and the mouse select text.
  useEffect(() => {
    const root = el.current!;
    const onTouch = (e: TouchEvent) => { if ([...e.touches].some(t => (t as any).touchType === "stylus")) e.preventDefault(); };
    const onDown = (e: PointerEvent) => {
      if (!(e.pointerType === "pen" || (e.pointerType === "mouse" && e.altKey))) return;
      if ((e.target as HTMLElement).closest("button")) return;
      e.preventDefault(); root.setPointerCapture(e.pointerId); getSelection()?.removeAllRanges();
      const r = root.getBoundingClientRect();
      const pt = (ev: PointerEvent): [number, number, number] => [(ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height, ev.pressure || 0.5];
      const s = [pt(e)]; if (!inkStore.has(n)) inkStore.set(n, []); inkStore.get(n)!.push(s);
      const move = (ev: PointerEvent) => { for (const ce of ev.getCoalescedEvents?.() ?? [ev]) s.push(pt(ce)); drawInk(); };
      const up = () => { root.removeEventListener("pointermove", move); root.removeEventListener("pointerup", up); };
      root.addEventListener("pointermove", move); root.addEventListener("pointerup", up);
    };
    root.addEventListener("touchstart", onTouch, { passive: false }); root.addEventListener("pointerdown", onDown);
    return () => { root.removeEventListener("touchstart", onTouch); root.removeEventListener("pointerdown", onDown); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);

  const frac = (e: React.MouseEvent) => { const r = el.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  const hitAt = (e: React.MouseEvent) => {
    const { x, y } = frac(e);
    return highlights.find(hl => hl.rects.some(([rx, ry, rw, rh]) => x >= rx && x <= rx + rw && y >= ry - 0.002 && y <= ry + rh + 0.002));
  };
  const column = () => {
    if (col.current) return col.current;
    const root = el.current!; const pr = root.getBoundingClientRect(); let l = 1, r = 0;
    root.querySelectorAll<HTMLElement>(".textLayer span").forEach(s => { const b = s.getBoundingClientRect(); if (b.width < 2 || !s.textContent?.trim()) return; l = Math.min(l, (b.left - pr.left) / pr.width); r = Math.max(r, (b.right - pr.left) / pr.width); });
    if (r > l) col.current = [l, r];
    return col.current ?? [0.12, 0.88];
  };
  const onClick = (e: React.MouseEvent) => {
    if (!getSelection()?.isCollapsed || (e.target as HTMLElement).closest("button")) return;
    const hit = hitAt(e); if (hit) { e.stopPropagation(); onHover(null); onHighlightClick(hit.id); return; }
    const { x, y } = frac(e); const [l, r] = column();
    if (x < l - 0.015 || x > r + 0.015) { e.stopPropagation(); onMargin(y, e.clientX, e.clientY); }
  };
  const lastHover = useRef<string | null>(null);
  const onMove = (e: React.MouseEvent) => {
    const hit = hitAt(e); const id = hit?.note ? hit.id : null;
    if (id) onHover({ text: hit!.note, x: e.clientX, y: e.clientY }); else if (lastHover.current) onHover(null);
    lastHover.current = id;
    el.current!.style.cursor = hit ? "pointer" : "";
  };

  // ---- AI annotations on this page, from the resolved text geometry ----
  const R = (p: number, t: string, u?: string) => (p === n ? geo.rects.get(qkey(p, t, u)) : undefined);
  const edge = (geo.cols.get(n)?.[1] ?? 0.88) * w + 6;
  type Local = { a: Ann; boxes?: Box[]; arrow?: { d: string; apex: { x: number; y: number } }; rects?: Rect[]; box?: Box };
  const local: Local[] = anns.flatMap((a): Local[] => {
    if (a.kind === "arrow") {
      const ra = R(a.from.page, a.from.text), rb = R(a.to.page, a.to.text);
      const boxes = [ra, rb].filter(Boolean).map(r => bbox(r!, w, h));
      if (a.from.page !== a.to.page) return boxes.length ? [{ a, boxes }] : [];
      if (!ra || !rb) return [];
      return [{ a, boxes, arrow: marginArrow(boxes[0], boxes[1], edge) }];
    }
    if (a.at.page !== n) return [];
    const r = R(a.at.page, a.at.text, a.kind === "bracket" ? a.through : undefined); if (!r) return [];
    return [{ a, rects: r, box: bbox(r, w, h) }];
  });

  // ---- margin column: note cards and the tutor's margin notes, stacked so they never overlap ----
  type G = { id: string; y: number; est: number; kind: "note"; note: Note } | { id: string; y: number; est: number; kind: "ann"; text: string; anchor: { x: number; y: number } };
  const gItems: G[] = [
    ...notes.map(nt => ({ id: nt.id, y: nt.anchor!.y * h - 6, est: narrow ? 34 : 62, kind: "note" as const, note: nt })),
    ...local.flatMap(l => (l.a.kind === "margin" && l.box ? [{ id: l.a.id, y: l.box.t - 4, est: 26 + Math.ceil(l.a.text.length / 30) * 18, kind: "ann" as const, text: l.a.text, anchor: { x: l.box.r, y: l.box.cy } }] : [])),
  ].sort((a, b) => a.y - b.y);
  let bottom = -1e9; const placed = gItems.map(g => { const y = Math.max(g.y, bottom + 8); bottom = y + g.est; return { ...g, top: y }; });
  const hovered = notes.find(nt => nt.id === hoverNote)?.anchor?.rects;

  return (
    <div ref={el} data-page={n} onClick={onClick} onMouseMove={onMove} onMouseLeave={() => { if (lastHover.current) onHover(null); lastHover.current = null; }}
      className="page relative mx-auto mb-4 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.12),0_8px_24px_rgba(0,0,0,0.04)]" style={{ width: w, height: h }}>
      <div className="pointer-events-none absolute inset-0 z-[1]">
        {highlights.map(hl => hl.rects.map(([x, y, rw, rh], i) => (
          <div key={hl.id + i} data-hl={hl.id} className={cn("absolute rounded-[2px] mix-blend-multiply", hl.author === "tutor" && "hl-tutor")}
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${rw * 100}%`, height: `${rh * 100}%`, background: hl.author === "tutor" ? "var(--color-hl-ai)" : COLOR_BG[hl.color] }} />
        )))}
        {spot?.rects.map(([x, y, rw, rh], i) => (
          <div key={spot.id + i} data-spot className="spot absolute rounded-[3px] mix-blend-multiply"
            style={{ left: `calc(${x * 100}% - 3px)`, top: `calc(${y * 100}% - 1px)`, width: `calc(${rw * 100}% + 6px)`, height: `calc(${rh * 100}% + 2px)` }} />
        ))}
        {notes.flatMap(nt => (nt.anchor?.rects ?? []).map(([x, y, rw, rh], i) => (
          <div key={nt.id + "a" + i} data-anchor={nt.id} className={cn("absolute border-b-[1.5px] border-dotted", nt.author === "tutor" ? "border-violet-400/70" : "border-amber-500/80")}
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${rw * 100}%`, height: `calc(${rh * 100}% + 1px)` }} />
        )))}
        {hovered?.map(([x, y, rw, rh], i) => (
          <div key={"hv" + i} className="absolute rounded-[2px] bg-amber-300/30" style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${rw * 100}%`, height: `${rh * 100}%` }} />
        ))}
      </div>
      <canvas ref={ink} className="pointer-events-none absolute inset-0 z-[3] h-full w-full" />
      {(local.length > 0 || placed.some(p => p.kind === "ann")) && (
        <svg className="pointer-events-none absolute left-0 top-0 z-[3] overflow-visible" width={w} height={h} viewBox={`0 0 ${w} ${h}`} data-ann-layer={n}>
          <ArrowDefs id={`ah${n}`} />
          {local.map(l => {
            const a = l.a;
            if (a.kind === "arrow" && l.boxes) return (
              <g key={a.id} data-ann={a.id} data-ann-kind="arrow">
                {l.boxes.map((b, i) => <rect key={i} data-ann-box x={b.l} y={b.t} width={b.r - b.l} height={b.b - b.t} rx={4} fill="rgba(109,74,224,0.06)" stroke="var(--color-ai)" strokeOpacity={0.55} strokeWidth={1.2} className="draw-fade-quick" />)}
                {l.arrow && <>
                  <path className="draw-in" pathLength={1} d={l.arrow.d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" markerEnd={`url(#ah${n})`} />
                  {a.label && (narrow
                    ? <AnnLabel x={l.arrow.apex.x - 8} y={l.arrow.apex.y} text={a.label} scale={scale} anchor="end" />
                    : <AnnLabel x={l.arrow.apex.x + 6} y={l.arrow.apex.y} text={a.label} scale={scale} />)}
                </>}
              </g>
            );
            if (a.kind === "bracket" && l.box) { const b = bracePath(l.box); return (
              <g key={a.id} data-ann={a.id} data-ann-kind="bracket">
                <path className="draw-in" pathLength={1} d={b.d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
                {a.label && <AnnLabel x={b.tip.x - 5} y={b.tip.y} text={a.label} scale={scale} anchor="end" />}
              </g>
            ); }
            if (a.kind === "underline" && l.rects) return (
              <g key={a.id} data-ann={a.id} data-ann-kind="underline">
                {underlinePaths(l.rects, w, h).map((d, i) => <path key={i} className="draw-in" pathLength={1} d={d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" />)}
              </g>
            );
            return null;
          })}
          {!narrow && placed.map(p => p.kind === "ann" && (
            <path key={"lead" + p.id} d={`M ${Math.max(p.anchor.x + 2, edge)} ${p.anchor.y} C ${w + 6} ${p.anchor.y}, ${w + 6} ${p.top + 12}, ${w + 18} ${p.top + 12}`} fill="none" stroke="var(--color-ai)" strokeOpacity={0.5} strokeWidth={1.2} strokeDasharray="3 3" className="draw-fade" />
          ))}
        </svg>
      )}
      {placed.map(p => p.kind === "note" ? (
        <button key={p.id} data-note-card={p.id} onClick={e => { e.stopPropagation(); onOpenNote(p.id); }}
          onMouseEnter={() => setHoverNote(p.id)} onMouseLeave={() => setHoverNote(null)}
          className={cn("card-in absolute z-[4] rounded-lg border border-stone-200 bg-white text-left shadow-sm transition hover:border-stone-300 hover:shadow-md",
            p.note.author === "tutor" ? "border-l-[3px] border-l-violet-400" : "border-l-[3px] border-l-amber-400",
            narrow ? "right-2 max-w-[180px] px-2.5 py-1.5" : "left-[calc(100%+20px)] w-[min(260px,var(--gutter-card))] px-3 py-2")}
          style={{ top: p.top }}>
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-stone-800">
            {p.note.author === "tutor" ? <Sparkles className="size-3.5 shrink-0 text-violet-500" /> : <StickyNote className="size-3.5 shrink-0 text-amber-500" />}
            <span className="truncate">{p.note.title}</span>
          </span>
          {!narrow && <span className="mt-0.5 block truncate text-[12.5px] text-stone-500">{trunc(noteExcerpt(p.note.html), 80) || "Empty note"}</span>}
        </button>
      ) : (
        <div key={p.id} data-margin-note={p.id} className={cn("draw-fade absolute z-[4] rounded-md border border-violet-200 bg-violet-50/90 px-2.5 py-1.5 text-[12.5px] italic leading-snug text-violet-800",
          narrow ? "right-2 max-w-[170px]" : "left-[calc(100%+18px)] w-[min(220px,var(--gutter-card))]")} style={{ top: p.top }}>
          {p.text}
        </div>
      ))}
    </div>
  );
}
