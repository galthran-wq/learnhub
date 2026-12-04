import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Minus, PanelLeft, Plus, Sparkles, Highlighter, StickyNote } from "lucide-react";
import { pdfjs, type Book } from "@/lib/pdf";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { cn, trunc } from "@/lib/utils";
import { COLOR_BG, COLOR_SWATCH, type Color, type Highlight, type Note, type Rect } from "@/types";

export type ReaderHandle = {
  goToPage: (n: number, opts?: { yFrac?: number; push?: boolean }) => void;
  findRange: (page: number, phrase: string) => Promise<Range | null>;
  rectsFromRange: (range: Range, page: number) => Rect[];
  flash: (id: string) => void;
  scrollTop: () => number;
  setScrollTop: (y: number) => void;
  currentPage: () => number;
};

type Props = {
  book: Book;
  startPage: number;
  highlights: Highlight[];
  notes: Note[];
  onAddHighlight: (h: Omit<Highlight, "id">) => Highlight;
  onUpdateHighlight: (id: string, patch: Partial<Highlight>) => void;
  onDeleteHighlight: (id: string) => void;
  onAsk: (q: { text: string; page: number }) => void;
  onOpenNote: (id: string) => void;
  onPageChange: (n: number) => void;
};

// registry of page elements and render promises, shared between Reader and its pages
type PageEntry = { el: HTMLDivElement; ensure: () => Promise<void> };
const inkStore = new Map<number, [number, number, number][][]>();

export const Reader = forwardRef<ReaderHandle, Props>(function Reader(props, ref) {
  const { book } = props;
  const viewer = useRef<HTMLDivElement>(null);
  const registry = useRef(new Map<number, PageEntry>());
  const [scale, setScale] = useState(1);
  const [fit, setFit] = useState(true);
  const [side, setSide] = useState<null | "toc" | "highlights">(null);
  const [page, setPage] = useState(props.startPage);
  const [pageInput, setPageInput] = useState(String(props.startPage));
  const [back, setBack] = useState<number[]>([]);
  const [sel, setSel] = useState<null | { range: Range; page: number; rect: DOMRect }>(null);
  const [openHl, setOpenHl] = useState<string | null>(null);
  const keepPage = useRef(props.startPage);
  const first = useRef(true);

  // fit width
  const computeFit = useCallback(() => {
    const w = viewer.current?.clientWidth ?? 800;
    return Math.min(2.2, Math.max(0.5, (w - 64) / book.sizes[0][0]));
  }, [book]);
  useLayoutEffect(() => {
    if (!fit) return;
    const ro = new ResizeObserver(() => { if ((viewer.current?.clientWidth ?? 0) < 200) return; keepPage.current = currentPage(); setScale(computeFit()); });
    if (viewer.current) ro.observe(viewer.current);
    return () => ro.disconnect();
  }, [fit, computeFit]);

  const pageTop = (n: number) => registry.current.get(n)?.el.offsetTop ?? 0;
  const currentPage = useCallback(() => {
    const v = viewer.current; if (!v) return 1;
    const mid = v.scrollTop + v.clientHeight * 0.3; let cur = 1;
    for (let i = 1; i <= book.sizes.length; i++) { const e = registry.current.get(i); if (!e) continue; if (e.el.offsetTop <= mid) cur = i; else break; }
    return cur;
  }, [book]);

  // keep position across zoom changes
  useLayoutEffect(() => {
    const v = viewer.current; if (!v) return;
    v.scrollTop = pageTop(keepPage.current) - 12;
    first.current = false;
  }, [scale]);

  const goToPage = useCallback((n: number, opts: { yFrac?: number; push?: boolean } = {}) => {
    const v = viewer.current; const e = registry.current.get(n); if (!v || !e) return;
    if (opts.push !== false) setBack(b => [...b, v.scrollTop]);
    v.scrollTop = e.el.offsetTop - 12 + (opts.yFrac ? opts.yFrac * e.el.offsetHeight - 140 : 0);
  }, []);

  const rectsFromRange = useCallback((range: Range, n: number): Rect[] => {
    const el = registry.current.get(n)!.el; const pr = el.getBoundingClientRect();
    const raw = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1 && r.left >= pr.left - 2 && r.right <= pr.right + 2);
    const lines: { top: number; bottom: number; left: number; right: number }[] = [];
    for (const r of raw.sort((a, b) => a.top - b.top || a.left - b.left)) {
      const l = lines.find(l => Math.abs(l.top - r.top) < r.height * 0.5);
      if (l) { l.left = Math.min(l.left, r.left); l.right = Math.max(l.right, r.right); l.bottom = Math.max(l.bottom, r.bottom); }
      else lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
    return lines.map(l => [(l.left - pr.left) / pr.width, (l.top - pr.top) / pr.height, (l.right - l.left) / pr.width, (l.bottom - l.top) / pr.height]);
  }, []);

  const findRange = useCallback(async (n: number, phrase: string) => {
    const e = registry.current.get(n); if (!e) return null;
    await e.ensure();
    const tl = e.el.querySelector(".textLayer"); if (!tl) return null;
    const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT); const map: [Text, number][] = []; let flat = "";
    while (w.nextNode()) { const node = w.currentNode as Text; for (let i = 0; i < node.data.length; i++) if (!/\s/.test(node.data[i])) { flat += node.data[i]; map.push([node, i]); } }
    const target = phrase.replace(/\s+/g, ""); const i = flat.indexOf(target); if (i < 0) return null;
    const r = document.createRange(); r.setStart(map[i][0], map[i][1]); const [en, eo] = map[i + target.length - 1]; r.setEnd(en, eo + 1);
    return r;
  }, []);

  const flash = useCallback((id: string) => {
    setTimeout(() => document.querySelectorAll<HTMLElement>(`[data-hl="${id}"]`).forEach(d => { d.classList.remove("hl-flash"); void d.offsetWidth; d.classList.add("hl-flash"); }), 80);
  }, []);

  useImperativeHandle(ref, () => ({
    goToPage, findRange, rectsFromRange, flash, currentPage,
    scrollTop: () => viewer.current?.scrollTop ?? 0,
    setScrollTop: (y: number) => { if (viewer.current) viewer.current.scrollTop = y; },
  }), [goToPage, findRange, rectsFromRange, flash, currentPage]);

  // scroll → page number
  const onScroll = () => {
    const p = currentPage();
    if (p !== page) { setPage(p); setPageInput(String(p)); props.onPageChange(p); }
    setSel(null);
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
        setSel({ range: r.cloneRange(), page: +pg.dataset.page!, rect: r.getBoundingClientRect() });
      }, 180);
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  const highlightSelection = () => {
    if (!sel) return;
    const rects = rectsFromRange(sel.range, sel.page); if (!rects.length) return;
    const h = props.onAddHighlight({ page: sel.page, rects, color: lastColor.current, note: "", text: sel.range.toString().replace(/\s+/g, " ").trim(), author: "you" });
    getSelection()?.removeAllRanges(); setSel(null); setOpenHl(h.id);
  };
  const askSelection = () => {
    if (!sel) return;
    props.onAsk({ text: sel.range.toString().replace(/\s+/g, " ").trim(), page: sel.page });
    getSelection()?.removeAllRanges(); setSel(null);
  };
  const lastColor = useRef<Color>("yellow");

  const sortedHls = useMemo(() => [...props.highlights].sort((a, b) => a.page - b.page || a.rects[0][1] - b.rects[0][1]), [props.highlights]);
  const jumpToHl = (h: Highlight) => { goToPage(h.page, { yFrac: h.rects[0][1] }); flash(h.id); };

  const zoom = (f: number) => { keepPage.current = currentPage(); setFit(false); setScale(s => Math.min(3, Math.max(0.5, s * f))); };
  const fitWidth = () => { keepPage.current = currentPage(); setFit(true); setScale(computeFit()); };
  const toggleSide = (s: "toc" | "highlights") => { keepPage.current = currentPage(); setSide(cur => (cur === s ? null : s)); };

  const coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  const hlOpen = props.highlights.find(h => h.id === openHl) || null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* toolbar */}
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-stone-200 bg-white px-2">
        <Tip label="Contents"><Button size="icon-sm" variant={side === "toc" ? "subtle" : "ghost"} onClick={() => toggleSide("toc")} aria-label="Contents"><PanelLeft /></Button></Tip>
        <Tip label="Highlights"><Button size="icon-sm" variant={side === "highlights" ? "subtle" : "ghost"} onClick={() => toggleSide("highlights")} aria-label="Highlights"><Highlighter /></Button></Tip>
        <div className="mx-1.5 h-5 w-px bg-stone-200" />
        <Button size="icon-sm" onClick={() => goToPage(Math.max(1, page - 1), { push: false })} aria-label="Previous page"><ChevronLeft /></Button>
        <input aria-label="Page" value={pageInput} inputMode="numeric"
          onChange={e => setPageInput(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") { const n = Math.max(1, Math.min(book.sizes.length, +pageInput || 1)); goToPage(n); (e.target as HTMLInputElement).blur(); } }}
          className="h-7 w-11 rounded-md border border-stone-200 text-center text-[13px] tabular-nums focus:border-indigo-400 focus:outline-none" />
        <span className="px-1 text-[13px] tabular-nums text-stone-500">of {book.sizes.length}</span>
        <Button size="icon-sm" onClick={() => goToPage(Math.min(book.sizes.length, page + 1), { push: false })} aria-label="Next page"><ChevronRight /></Button>
        <div className="mx-1.5 h-5 w-px bg-stone-200" />
        <Button size="icon-sm" onClick={() => zoom(1 / 1.2)} aria-label="Zoom out"><Minus /></Button>
        <span className="w-11 text-center text-[13px] tabular-nums text-stone-500">{Math.round(scale * 100)}%</span>
        <Button size="icon-sm" onClick={() => zoom(1.2)} aria-label="Zoom in"><Plus /></Button>
        <Button size="sm" variant={fit ? "subtle" : "ghost"} onClick={fitWidth}>Fit width</Button>
        <div className="flex-1" />
        {back.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => { const y = back[back.length - 1]; setBack(b => b.slice(0, -1)); if (viewer.current) viewer.current.scrollTop = y; }}>
            <ArrowLeft /> Back
          </Button>
        )}
      </div>

      <div className="relative flex min-h-0 flex-1">
        {side && (
          <aside className="absolute inset-y-0 left-0 z-20 flex w-72 flex-col border-r border-stone-200 bg-white shadow-xl lg:static lg:shadow-none">
            <div className="px-4 pb-2 pt-3 text-[12px] font-medium uppercase tracking-wide text-stone-500">{side === "toc" ? "Contents" : "Highlights"}</div>
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-6">
              {side === "toc" ? (
                <Toc items={book.outline} current={page} onGo={n => { goToPage(n); if (coarse) setSide(null); }} />
              ) : sortedHls.length ? (
                sortedHls.map(h => (
                  <button key={h.id} onClick={() => jumpToHl(h)} className="block w-full rounded-md px-2 py-2 text-left hover:bg-stone-50">
                    <div className="border-l-[3px] pl-2 text-[13px] leading-snug text-stone-700" style={{ borderColor: h.author === "tutor" ? "var(--color-ai)" : COLOR_SWATCH[h.color] }}>{trunc(h.text, 140)}</div>
                    {h.note && <div className="mt-1 pl-3 text-[13px] text-stone-900">{h.note}</div>}
                    <div className="mt-1 pl-3 text-[11.5px] text-stone-400">p. {h.page} · {h.author}</div>
                  </button>
                ))
              ) : (
                <p className="px-2 py-3 text-[13px] leading-relaxed text-stone-500">No highlights yet. Select text on a page and choose Highlight.</p>
              )}
            </div>
          </aside>
        )}

        <div ref={viewer} onScroll={onScroll} className="min-w-0 flex-1 overflow-auto bg-stone-200/60 [-webkit-overflow-scrolling:touch]">
          <div className="py-5 pb-24">
            {book.sizes.map(([w, h], i) => (
              <PdfPage key={`${i + 1}@${scale.toFixed(3)}`} n={i + 1} book={book} scale={scale} w={w * scale} h={h * scale}
                registry={registry.current} eager={Math.abs(i + 1 - keepPage.current) <= 1}
                highlights={props.highlights.filter(x => x.page === i + 1)}
                notes={props.notes.filter(x => x.page === i + 1)}
                onHighlightClick={id => setOpenHl(id)} onOpenNote={props.onOpenNote} />
            ))}
          </div>
        </div>
      </div>

      {sel && (
        <div className="fixed z-40 flex gap-0.5 rounded-lg bg-stone-900 p-1 shadow-xl"
          style={{ top: Math.min(innerHeight - 56, Math.max(56, coarse ? sel.rect.bottom + 14 : sel.rect.top - 46)), left: Math.min(innerWidth - 230, Math.max(8, sel.rect.left + sel.rect.width / 2 - 110)) }}
          onMouseDown={e => e.preventDefault()}>
          <button id="sel-highlight" onClick={highlightSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><Highlighter className="size-3.5" />Highlight</button>
          <button id="sel-ask" onClick={askSelection} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-white hover:bg-stone-700"><Sparkles className="size-3.5" />Ask tutor</button>
        </div>
      )}

      {hlOpen && (
        <NoteBox key={hlOpen.id} h={hlOpen} focus={!coarse && !hlOpen.note}
          onColor={c => { lastColor.current = c; props.onUpdateHighlight(hlOpen.id, { color: c }); }}
          onClose={note => { props.onUpdateHighlight(hlOpen.id, { note }); setOpenHl(null); }}
          onDelete={() => { props.onDeleteHighlight(hlOpen.id); setOpenHl(null); }}
          onAsk={() => { setOpenHl(null); props.onAsk({ text: hlOpen.text, page: hlOpen.page }); }} />
      )}
    </div>
  );
});

function Toc({ items, current, onGo }: { items: Book["outline"]; current: number; onGo: (n: number) => void }) {
  const flat = useMemo(() => items.flatMap(it => [it, ...it.children]), [items]);
  const cur = [...flat].reverse().find(it => it.page != null && it.page <= current);
  const curRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { curRef.current?.scrollIntoView({ block: "center" }); }, []);
  return (
    <div>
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

function NoteBox({ h, focus, onColor, onClose, onDelete, onAsk }: { h: Highlight; focus: boolean; onColor: (c: Color) => void; onClose: (note: string) => void; onDelete: () => void; onAsk: () => void }) {
  const [text, setText] = useState(h.note);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -999, left: 0 });
  useLayoutEffect(() => {
    const el = document.querySelector(`[data-hl="${h.id}"]`); if (!el) return;
    const r = el.getBoundingClientRect(); const bh = box.current?.offsetHeight ?? 160;
    setPos({ top: r.bottom + 8 + bh > innerHeight ? Math.max(56, r.top - bh - 8) : r.bottom + 8, left: Math.min(innerWidth - 312, Math.max(8, r.left)) });
  }, [h.id]);
  const latest = useRef(text); latest.current = text;
  useEffect(() => {
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(latest.current.trim()); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(latest.current.trim()); };
    setTimeout(() => document.addEventListener("pointerdown", down), 0); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, []);
  return (
    <div ref={box} id="note-box" className="fixed z-40 w-[300px] rounded-xl border border-stone-200 bg-white p-3 shadow-xl" style={pos}>
      {h.author === "you" ? (
        <div className="mb-2 flex items-center gap-2">
          {(Object.keys(COLOR_SWATCH) as Color[]).map(c => (
            <button key={c} aria-label={c} data-color={c} onClick={() => onColor(c)}
              className={cn("size-5 rounded-full ring-offset-2 transition", h.color === c && "ring-2 ring-stone-900")} style={{ background: COLOR_SWATCH[c] }} />
          ))}
        </div>
      ) : (
        <div className="mb-2 text-[12px] text-[--color-ai]" style={{ color: "var(--color-ai)" }}>Highlighted by the tutor</div>
      )}
      <textarea autoFocus={focus} value={text} onChange={e => setText(e.target.value)} placeholder="Add a note"
        onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) onClose(text.trim()); }}
        className="min-h-[72px] w-full resize-none rounded-md border border-stone-200 px-2.5 py-2 text-[13.5px] leading-snug focus:border-indigo-400 focus:outline-none" />
      <div className="mt-1.5 flex items-center">
        <Button variant="link" size="sm" onClick={onAsk}>Ask tutor</Button>
        <div className="flex-1" />
        <Button variant="link" size="sm" className="text-red-600" onClick={onDelete}>Delete</Button>
      </div>
    </div>
  );
}

type PageProps = {
  n: number; book: Book; scale: number; w: number; h: number; eager: boolean;
  registry: Map<number, PageEntry>; highlights: Highlight[]; notes: Note[];
  onHighlightClick: (id: string) => void; onOpenNote: (id: string) => void;
};

function PdfPage({ n, book, scale, w, h, eager, registry, highlights, notes, onHighlightClick, onOpenNote }: PageProps) {
  const el = useRef<HTMLDivElement>(null);
  const ink = useRef<HTMLCanvasElement>(null);
  const [want, setWant] = useState(eager);
  const done = useRef<Promise<void> | null>(null);
  const resolveWant = useRef<(() => void) | null>(null);

  // register so the reader can scroll to and force-render this page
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
  }, [n]);

  // highlights sit under the text layer, so hit-test clicks by position
  const onClick = (e: React.MouseEvent) => {
    if (!getSelection()?.isCollapsed) return;
    const r = el.current!.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const hit = highlights.find(hl => hl.rects.some(([rx, ry, rw, rh]) => x >= rx && x <= rx + rw && y >= ry && y <= ry + rh));
    if (hit) onHighlightClick(hit.id);
  };

  return (
    <div ref={el} data-page={n} onClick={onClick} className="page relative mx-auto mb-4 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.12),0_8px_24px_rgba(0,0,0,0.04)]" style={{ width: w, height: h }}>
      <div className="pointer-events-none absolute inset-0 z-[1]">
        {highlights.map(hl => hl.rects.map(([x, y, rw, rh], i) => (
          <div key={hl.id + i} data-hl={hl.id} className="absolute rounded-[2px] mix-blend-multiply"
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${rw * 100}%`, height: `${rh * 100}%`, background: hl.author === "tutor" ? "var(--color-hl-ai)" : COLOR_BG[hl.color], boxShadow: hl.author === "tutor" ? "inset 0 -2px 0 var(--color-ai)" : undefined }} />
        )))}
        {highlights.filter(hl => hl.note).map(hl => (
          <div key={hl.id + "dot"} className="absolute size-2 rounded-full bg-amber-500" style={{ left: `calc(${hl.rects[0][0] * 100}% - 12px)`, top: `calc(${hl.rects[0][1] * 100}% + 3px)` }} />
        ))}
      </div>
      <canvas ref={ink} className="pointer-events-none absolute inset-0 z-[3] h-full w-full" />
      {notes.map(nt => (
        <button key={nt.id} title={nt.title} onClick={e => { e.stopPropagation(); onOpenNote(nt.id); }} data-marker={nt.id}
          className="absolute -right-[30px] z-[4] flex size-6 items-center justify-center rounded-md border border-violet-200 bg-white text-violet-700 shadow-sm hover:bg-violet-50"
          style={{ top: `${(nt.markerY ?? 0.1) * 100}%` }}><StickyNote className="size-3.5" /></button>
      ))}
    </div>
  );
}
