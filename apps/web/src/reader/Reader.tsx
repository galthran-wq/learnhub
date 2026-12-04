// Continuous-scroll, virtualized pdf.js reader with zoom 1x-4x, quote highlights, ink overlay,
// back stack and the reader interface of spec 03 (navigate / highlight / back / view_state).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SourceDoc } from "../lib/doc";
import type { Rect } from "../lib/glyphs";
import { quoteFromSelection, type Quote } from "../lib/normalize";
import { addAnnotation, loadAnnotations, newId, type Annotation } from "../lib/annotations";
import { fileURL, list, readJSON } from "../lib/workspace";
import { emit, on } from "../lib/bridge";
import { PageView, type PageHighlight } from "./PageView";

const GAP = 12; // px between pages
const PAD = 16;
export const ZOOMS = [1, 1.5, 2, 3, 4];

interface SourceInfo { id: string; title: string; blob: string; pages?: number; sizes?: [number, number][] }
interface Pos { source: string; page: number; frac: number; y: number } // y: reading point (1/3 down the viewport) in page pt

export function Reader({ initialSource }: { initialSource?: string }) {
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [doc, setDoc] = useState<SourceDoc | null>(null);
  const [zoom, setZoomState] = useState(1);
  const [scroll, setScroll] = useState({ top: 0, height: 800, width: 600 });
  const [anns, setAnns] = useState<Annotation[]>([]);
  const [annRects, setAnnRects] = useState<Record<string, { page: number; rects: Rect[] }>>({});
  const [focus, setFocus] = useState<{ page: number; rects: Rect[] } | null>(null);
  const [inkPages, setInkPages] = useState<Set<number>>(new Set());
  const [backStack, setBackStack] = useState<Pos[]>([]);
  const [hasSelection, setHasSelection] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pendingAnchor = useRef<{ page: number; frac: number; y?: number } | null>(null);
  const docRef = useRef<SourceDoc | null>(null);
  docRef.current = doc;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // ---------------------------------------------------------------- sources
  useEffect(() => {
    (async () => {
      const ids = await list("sources");
      const infos = (await Promise.all(ids.map(async (id) => {
        const s = await readJSON<Omit<SourceInfo, "id">>(`sources/${id}/source.json`);
        return s ? { id, ...s } : null;
      }))).filter(Boolean) as SourceInfo[];
      setSources(infos);
      setSourceId((cur) => cur ?? (infos.find((s) => s.id === initialSource)?.id || infos[0]?.id || null));
    })();
  }, [initialSource]);

  // one load per source id at a time (effects and bridge messages may ask for the same source concurrently)
  const opening = useRef<{ id: string; p: Promise<SourceDoc> } | null>(null);
  const openSource = useCallback((id: string): Promise<SourceDoc> => {
    if (docRef.current?.id === id) return Promise.resolve(docRef.current);
    if (opening.current?.id === id) return opening.current.p;
    let p!: Promise<SourceDoc>;
    p = (async () => {
      const info = sources.find((s) => s.id === id) ?? { id, blob: (await readJSON<SourceInfo>(`sources/${id}/source.json`))?.blob };
      if (!info?.blob) throw Object.assign(new Error(`unknown source ${id}`), { code: "unknown_source" });
      const d = await SourceDoc.open(id, fileURL(info.blob), (info as SourceInfo).sizes);
      if (opening.current?.p === p) opening.current = null;
      docRef.current = d;
      setDoc(d);
      setSourceId(id);
      return d;
    })();
    opening.current = { id, p };
    p.catch(() => { if (opening.current?.p === p) opening.current = null; });
    return p;
  }, [sources]);

  useEffect(() => {
    if (!sourceId || doc?.id === sourceId) return;
    openSource(sourceId).catch((e) => console.error(e));
  }, [sourceId, doc, openSource]);

  // annotations + ink list per source
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    setFocus(null);
    (async () => {
      const inks = await list(`ink/${doc.id}`);
      if (!cancelled) setInkPages(new Set(inks.filter((f) => f.endsWith(".ink.png")).map((f) => parseInt(f, 10))));
      const all = await loadAnnotations(doc.id);
      if (cancelled) return;
      setAnns(all);
      const rects: Record<string, { page: number; rects: Rect[] }> = {};
      for (const a of all) {
        const r = await doc.resolve(a.target.quote, a.target.page);
        // fall back to the cached rects when this engine cannot find the quote (0005)
        rects[a.id] = r.page !== null && r.rects.length ? { page: r.page, rects: r.rects } : { page: a.target.page, rects: a.target.rects ?? [] };
      }
      if (!cancelled) setAnnRects(rects);
      emit("annotationsRendered", { source: doc.id, count: all.length });
    })();
    return () => { cancelled = true; };
  }, [doc]);

  // ---------------------------------------------------------------- layout
  const layout = useMemo(() => {
    if (!doc) return { tops: [] as number[], total: 0, maxW: 0 };
    const tops: number[] = [];
    let y = PAD;
    let maxW = 0;
    for (const s of doc.sizes) { tops.push(Math.round(y)); y += s.h * zoom + GAP; maxW = Math.max(maxW, s.w * zoom); }
    return { tops, total: y + PAD, maxW };
  }, [doc, zoom]);

  const pageAt = useCallback((y: number) => {
    const t = layout.tops;
    let lo = 0, hi = t.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (t[mid] <= y) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }, [layout]);

  const onScroll = useCallback(() => {
    const el = scroller.current!;
    setScroll({ top: el.scrollTop, height: el.clientHeight, width: el.clientWidth });
  }, []);
  useEffect(() => {
    const el = scroller.current!;
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onScroll]);

  const currentPos = useCallback((): Pos | null => {
    // computed from the refs, not from render state: a jump can arrive before React re-rendered a just-opened source
    const d = docRef.current, el = scroller.current;
    if (!d || !el || !d.sizes.length) return null;
    const z = zoomRef.current;
    const tops: number[] = [];
    let acc = PAD;
    for (const s of d.sizes) { tops.push(Math.round(acc)); acc += s.h * z + GAP; }
    const at = el.scrollTop + el.clientHeight / 3;
    let lo = 0, hi = tops.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tops[mid] <= at) lo = mid; else hi = mid - 1; }
    return { source: d.id, page: lo + 1, frac: 0, y: (at - tops[lo]) / z };
  }, []);

  // keep the reading position when zoom or layout changes; apply pending jumps
  useLayoutEffect(() => {
    const el = scroller.current, d = docRef.current;
    const a = pendingAnchor.current;
    if (!el || !d || !a || !layout.tops.length) return;
    pendingAnchor.current = null;
    const h = d.sizes[a.page - 1].h * zoom;
    el.scrollTop = a.y !== undefined ? layout.tops[a.page - 1] + a.y * zoom - el.clientHeight / 3 : layout.tops[a.page - 1] + a.frac * h;
    onScroll();
  }, [layout, zoom, onScroll]);

  const setZoom = useCallback((z: number) => {
    const clamped = Math.min(4, Math.max(1, z));
    const pos = currentPos();
    if (pos) pendingAnchor.current = { page: pos.page, frac: 0, y: pos.y };
    setZoomState(clamped);
  }, [currentPos]);

  const scrollToPage = useCallback((page: number, y?: number, frac = 0) => {
    const el = scroller.current;
    pendingAnchor.current = { page, frac, y };
    if (el && layout.tops.length) {
      const h = docRef.current!.sizes[page - 1].h * zoom;
      el.scrollTop = y !== undefined ? layout.tops[page - 1] + y * zoom - el.clientHeight / 3 : layout.tops[page - 1] + frac * h;
      pendingAnchor.current = null;
      onScroll();
    }
  }, [layout, zoom, onScroll]);

  // visible pages (virtualization): viewport +- one screen
  const visible = useMemo(() => {
    if (!doc || !layout.tops.length) return [] as number[];
    const first = pageAt(Math.max(0, scroll.top - scroll.height));
    const last = pageAt(scroll.top + 2 * scroll.height);
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  }, [doc, layout, scroll, pageAt]);

  const curPage = layout.tops.length ? pageAt(scroll.top + scroll.height / 3) : 1;
  useEffect(() => {
    if (!doc) return;
    const t = setTimeout(() => emit("pageChanged", { source: doc.id, page: curPage }), 150);
    return () => clearTimeout(t);
  }, [doc, curPage]);

  // ---------------------------------------------------------------- selection -> quote
  const selectionQuote = useCallback(async (): Promise<{ page: number; quote: Quote; start: number; end: number } | null> => {
    const d = docRef.current;
    const sel = window.getSelection();
    if (!d || !sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const layerOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".textLayer") as HTMLElement | null;
    const startLayer = layerOf(range.startContainer);
    if (!startLayer) return null;
    const page = Number(startLayer.dataset.page);
    const td = await d.text(page);
    const offset = (node: Node, off: number, isEnd: boolean): number => {
      const el = node instanceof Element ? node : node.parentElement!;
      const span = el.closest("span[data-i]") as HTMLElement | null;
      if (span && node.nodeType === Node.TEXT_NODE) return td.starts[Number(span.dataset.i)] + off;
      if (span) return td.starts[Number(span.dataset.i)] + (off > 0 ? td.items[Number(span.dataset.i)].str.length : 0);
      // element boundary: the next span after the boundary, or the end of the layer
      const layer = layerOf(node);
      if (!layer || layer !== startLayer) return isEnd ? td.text.length : 0;
      const child = node.childNodes[off] ?? null;
      const spans = [...layer.querySelectorAll("span[data-i]")] as HTMLElement[];
      const next = child ? spans.find((s) => child === s || child.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING || child.contains(s)) : null;
      return next ? td.starts[Number(next.dataset.i)] : td.text.length;
    };
    const start = offset(range.startContainer, range.startOffset, false);
    // a selection running onto the next page is clipped to the first page
    const end = layerOf(range.endContainer) === startLayer ? offset(range.endContainer, range.endOffset, true) : td.text.length;
    if (end <= start) return null;
    return { page, start, end, quote: quoteFromSelection(td.text, start, end) };
  }, []);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const h = () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const s = window.getSelection();
        const inReader = !!s && !s.isCollapsed && !!scroller.current?.contains(s.anchorNode);
        setHasSelection(inReader);
        if (inReader) {
          const q = await selectionQuote();
          if (q) emit("selectionChanged", { source: docRef.current?.id, page: q.page, quote: q.quote });
        }
      }, 200);
    };
    document.addEventListener("selectionchange", h);
    return () => document.removeEventListener("selectionchange", h);
  }, [selectionQuote]);

  // ---------------------------------------------------------------- actions
  const addHighlight = useCallback(async (d: SourceDoc, quote: Quote, page: number, author: "user" | "ai", color: string, occurrence?: number) => {
    const r = await d.resolve(quote, page, occurrence);
    if (r.status !== "ok" && r.status !== "corrected") return { ...r, annotation: null };
    const a: Annotation = {
      id: newId(), source: d.id, author, kind: "highlight", color,
      target: { page: r.page!, quote, position: { start: r.start!, end: r.end! }, rects: r.rects },
      created: new Date().toISOString(),
    };
    await addAnnotation(a);
    setAnns((xs) => [...xs, a]);
    setAnnRects((m) => ({ ...m, [a.id]: { page: r.page!, rects: r.rects } }));
    emit("highlightAdded", { source: d.id, annotation: a });
    return { ...r, annotation: a.id };
  }, []);

  const highlightSelection = useCallback(async () => {
    const d = docRef.current;
    const s = await selectionQuote();
    if (!d || !s) return null;
    window.getSelection()?.removeAllRanges();
    setHasSelection(false);
    return addHighlight(d, s.quote, s.page, "user", "yellow");
  }, [selectionQuote, addHighlight]);

  const pushBack = useCallback(() => {
    const p = currentPos();
    if (p) setBackStack((st) => [...st, p]);
  }, [currentPos]);

  const navigate = useCallback(async ({ source, page, quote, annotation, occurrence }: { source?: string; page?: number; quote?: Quote | string; annotation?: string; occurrence?: number }) => {
    pushBack();
    const d = source ? await openSource(source) : docRef.current;
    if (!d) throw new Error("no source open");
    let target = page ?? 1;
    let q: Quote | undefined = typeof quote === "string" ? { exact: quote } : quote;
    if (annotation) {
      const a = anns.find((x) => x.id === annotation);
      if (a) { target = a.target.page; q = a.target.quote; }
    }
    target = Math.min(Math.max(1, target), d.numPages);
    if (q) {
      const r = await d.resolve(q, target, occurrence);
      if (r.page !== null && r.rects.length) {
        setFocus({ page: r.page, rects: r.rects });
        scrollToPageLater(r.page, r.rects[0][1]);
        return { status: r.status, page: r.page, rects: r.rects, reason: r.reason, ...(r.corrected_from ? { corrected_from: r.corrected_from } : {}) };
      }
      // unverified quote: still go to the page, without highlighting (0005)
      setFocus(null);
      scrollToPageLater(target);
      return { status: r.status, page: target, rects: [], reason: r.reason };
    }
    setFocus(null);
    scrollToPageLater(target);
    return { status: "ok", page: target };

    function scrollToPageLater(p: number, y?: number) {
      // the layout for a newly opened doc is computed on the next render
      pendingAnchor.current = { page: p, frac: 0, y };
      if (docRef.current === doc) scrollToPage(p, y);
    }
  }, [pushBack, openSource, anns, scrollToPage, doc]);

  const back = useCallback(async () => {
    const p = backStack[backStack.length - 1];
    if (!p) return { status: "empty" };
    setBackStack((st) => st.slice(0, -1));
    const d = docRef.current;
    if (!d || d.id !== p.source) { pendingAnchor.current = { page: p.page, frac: 0, y: p.y }; await openSource(p.source); }
    else scrollToPage(p.page, p.y);
    setFocus(null);
    return { status: "ok", source: p.source, page: p.page };
  }, [backStack, openSource, scrollToPage]);

  // bridge handlers (the server's client tools, 03 §Reader interface)
  useEffect(() => {
    const offs = [
      on("navigate", navigate),
      on("back", back),
      on("highlight", async (p: { source?: string; page: number; quote: Quote | string; color?: string; occurrence?: number }) => {
        const d = p.source ? await openSource(p.source) : docRef.current;
        if (!d) throw new Error("no source open");
        const q = typeof p.quote === "string" ? { exact: p.quote } : p.quote;
        const r = await addHighlight(d, q, p.page, "ai", p.color ?? "blue", p.occurrence);
        return { status: r.status, page: r.page, occurrence: r.occurrence, start: r.start, end: r.end, rects: r.rects, annotation: r.annotation, reason: r.reason };
      }),
      on("view_state", () => {
        const s = window.getSelection();
        return { source: docRef.current?.id, page: curPage, zoom, visible_pages: visible.filter((p) => {
          const t = layout.tops[p - 1], h = docRef.current!.sizes[p - 1].h * zoom;
          return t + h > scroll.top && t < scroll.top + scroll.height;
        }), selection: s && !s.isCollapsed ? s.toString() : null, back_depth: backStack.length };
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [navigate, back, addHighlight, openSource, curPage, zoom, visible, layout, scroll, backStack]);

  // debug / test hooks
  useEffect(() => {
    window.lh.reader = {
      doc: () => docRef.current,
      setZoom, scrollToPage,
      resolve: (page: number, exact: string) => docRef.current!.resolve({ exact }, page),
      highlightSelection,
      selectionQuote,
      zoom: () => zoomRef.current,
      scroller: () => scroller.current,
      ready: () => !!docRef.current,
    };
  }, [setZoom, scrollToPage, highlightSelection, selectionQuote]);

  // keyboard: Cmd/Ctrl+Shift+H highlight, Cmd/Ctrl+[ back
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "h") { e.preventDefault(); highlightSelection(); }
      if (mod && e.key === "[") { e.preventDefault(); back(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [highlightSelection, back]);

  // per-page highlights
  const byPage = useMemo(() => {
    const m = new Map<number, PageHighlight[]>();
    for (const a of anns) {
      const r = annRects[a.id];
      if (!r) continue;
      (m.get(r.page) ?? m.set(r.page, []).get(r.page)!).push({ id: a.id, rects: r.rects, author: a.author, color: a.color });
    }
    if (focus) (m.get(focus.page) ?? m.set(focus.page, []).get(focus.page)!).push({ id: "focus", rects: focus.rects, author: "ai", color: "focus", transient: true });
    return m;
  }, [anns, annRects, focus]);

  const innerW = Math.max(scroll.width, layout.maxW + 2 * PAD);
  return (
    <div className="reader">
      <div className="toolbar">
        <select value={sourceId ?? ""} onChange={(e) => { pushBack(); setSourceId(e.target.value); }} data-testid="source">
          {sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <button onClick={() => setZoom(ZOOMS[Math.max(0, ZOOMS.findIndex((z) => z >= zoom) - 1)])}>-</button>
        <span className="zoom" data-testid="zoom">{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom(ZOOMS.find((z) => z > zoom) ?? 4)}>+</button>
        <span className="pageno" data-testid="pageno">{doc ? `${curPage} / ${doc.numPages}` : "…"}</span>
        <button onClick={back} disabled={!backStack.length} data-testid="back">← back</button>
        <button onClick={highlightSelection} disabled={!hasSelection} data-testid="highlight">Highlight</button>
      </div>
      <div className="scroller" ref={scroller} onScroll={onScroll} data-testid="scroller">
        <div className="pages" style={{ height: layout.total, width: innerW }}>
          {doc && visible.map((n) => (
            <PageView key={doc.id + ":" + n} doc={doc} n={n} zoom={zoom}
              top={layout.tops[n - 1]} left={Math.round(Math.max(PAD, (innerW - doc.sizes[n - 1].w * zoom) / 2))}
              highlights={byPage.get(n) ?? []}
              inkUrl={inkPages.has(n) ? fileURL(`ink/${doc.id}/${String(n).padStart(4, "0")}.ink.png`) : undefined} />
          ))}
        </div>
      </div>
    </div>
  );
}
