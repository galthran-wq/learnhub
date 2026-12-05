// One pdf.js page: canvas, text layer (selection only), then the overlays (highlights, ink PNG, tutor markup)
// passed as children. Geometry is display page space in pt, times zoom.
import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { TextLayer, type PDFPageProxy, type RenderTask } from "pdfjs-dist";
import { hasThumb, paintThumb, putThumb, THUMB_SCALE } from "@/lib/thumbs";
import type { SourceDoc } from "@/lib/doc";

// 8 Mpx per page bitmap (32 MB): about 5 live pages stay well under iOS Safari's total canvas memory cap (S7)
const MAX_CANVAS_PIXELS = 8_388_608;
let renders = 0; // each finished page render gets a number (data-render-seq): tests check nothing re-rendered

interface Props {
  doc: SourceDoc;
  n: number; // 1-based
  top: number;
  left: number;
  zoom: number;
  inkUrl?: string;
  /** Shown only for a zoom gesture: a thumbnail is enough until the zoom settles. */
  lowRes?: boolean;
  children?: ReactNode;
  onClick?: (e: React.MouseEvent, n: number) => void;
  onMove?: (e: React.MouseEvent, n: number) => void;
  onLeave?: () => void;
}

function PageViewImpl({ doc, n, top, left, zoom, inkUrl, lowRes = false, children, onClick, onMove, onLeave }: Props) {
  const { w, h } = doc.sizes[n - 1];
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);

  // a page that comes into view shows its thumbnail at once (if one was kept), never a blank page
  useLayoutEffect(() => { const c = canvasRef.current; if (c && !c.width) paintThumb(doc, n, c); }, [doc, n]);
  // canvas: re-rendered on zoom change (CSS size follows zoom at once, the old bitmap stays stretched until the new
  // one is painted: rendered offscreen, then swapped in). An empty canvas gets a quick low-res pass first. `lowRes`
  // pages (brought into view by a zoom-out gesture, outside the settled window) stop at that pass.
  useEffect(() => {
    let task: RenderTask | null = null;
    let cancelled = false;
    const draw = async (page: PDFPageProxy, scale: number) => {
      const vp = page.getViewport({ scale });
      const off = document.createElement("canvas");
      off.width = Math.ceil(vp.width);
      off.height = Math.ceil(vp.height);
      task = page.render({ canvas: off, viewport: vp });
      try { await task.promise; } catch { off.width = off.height = 0; return null; }
      if (cancelled || !canvasRef.current) { off.width = off.height = 0; return null; }
      return off;
    };
    const swap = (c: HTMLCanvasElement, off: HTMLCanvasElement) => {
      c.width = off.width;
      c.height = off.height;
      c.getContext("2d")!.drawImage(off, 0, 0);
      off.width = off.height = 0; // free the offscreen bitmap now (WebKit holds canvas memory until GC)
    };
    const empty = !canvasRef.current?.width;
    const t = setTimeout(async () => {
      const page = await doc.page(n);
      if (cancelled || !canvasRef.current) return;
      if (!canvasRef.current.width && !paintThumb(doc, n, canvasRef.current)) {
        const off = await draw(page, THUMB_SCALE);
        if (!off) return;
        putThumb(doc, n, off, w, h);
        swap(canvasRef.current, off);
        canvasRef.current.dataset.thumb = "1";
      }
      if (lowRes) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      let scale = zoom * dpr;
      if (w * h * scale * scale > MAX_CANVAS_PIXELS) scale = Math.sqrt(MAX_CANVAS_PIXELS / (w * h));
      const off = await draw(page, scale);
      if (!off) return;
      const c = canvasRef.current;
      swap(c, off);
      if (!hasThumb(doc, n)) putThumb(doc, n, c, w, h);
      delete c.dataset.thumb;
      c.dataset.rendered = String(zoom);
      c.dataset.renderSeq = String(++renders);
    }, empty ? 0 : 30);
    return () => { cancelled = true; clearTimeout(t); task?.cancel(); };
  }, [doc, n, zoom, w, h, lowRes]);
  // free the bitmap when the page leaves the virtual window (iOS caps total canvas memory)
  useEffect(() => () => { const c = canvasRef.current; if (c) { c.width = c.height = 0; } }, []);

  // text layer, for selection only (highlight geometry comes from glyphs, not from these spans)
  useEffect(() => {
    let tl: TextLayer | null = null;
    let cancelled = false;
    const el = textRef.current!;
    el.replaceChildren();
    delete el.dataset.ready;
    (async () => {
      const page = await doc.page(n);
      const td = await doc.text(n);
      if (cancelled) return;
      tl = new TextLayer({ textContentSource: { items: td.rawItems, styles: td.styles, lang: null } as any, container: el, viewport: page.getViewport({ scale: zoom }) });
      try { await tl.render(); } catch { return; }
      if (cancelled) return;
      tl.textDivs.forEach((d, i) => { (d as HTMLElement).dataset.i = String(i); });
      // as pdf.js' viewer does: while dragging, a full-size block behind the spans keeps the selection from
      // jumping to everything between the spans
      const end = document.createElement("div");
      end.className = "endOfContent";
      el.append(end);
      el.dataset.ready = "1";
    })();
    const down = () => el.classList.add("selecting");
    const up = () => el.classList.remove("selecting");
    el.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    return () => { cancelled = true; tl?.cancel(); el.removeEventListener("pointerdown", down); document.removeEventListener("pointerup", up); };
  }, [doc, n, zoom]);

  return (
    <div className="page" data-page={n} style={{ top, left, width: w * zoom, height: h * zoom, ["--total-scale-factor" as string]: zoom }}
      onClick={onClick && ((e) => onClick(e, n))} onMouseMove={onMove && ((e) => onMove(e, n))} onMouseLeave={onLeave}>
      <canvas ref={canvasRef} className="page-canvas" />
      <div ref={textRef} className="textLayer" data-page={n} />
      {inkUrl && <img className="ink" src={inkUrl} alt="" draggable={false} data-ink={n} />}
      {children}
    </div>
  );
}

export const PageView = memo(PageViewImpl);
