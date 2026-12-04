// One pdf.js page: canvas, text layer (selection only), highlights, ink PNG (bottom to top, spec 03).
import { memo, useEffect, useRef } from "react";
import { TextLayer, type RenderTask } from "pdfjs-dist";
import type { SourceDoc } from "../lib/doc";
import type { Rect } from "../lib/glyphs";

export interface PageHighlight { id: string; rects: Rect[]; author: "user" | "ai"; color: string; transient?: boolean }

// 8 Mpx per page bitmap (32 MB): about 5 live pages stay well under iOS Safari's total canvas memory cap
const MAX_CANVAS_PIXELS = 8_388_608;

interface Props {
  doc: SourceDoc;
  n: number; // 1-based
  top: number;
  left: number;
  zoom: number;
  highlights: PageHighlight[];
  inkUrl?: string;
}

function PageViewImpl({ doc, n, top, left, zoom, highlights, inkUrl }: Props) {
  const { w, h } = doc.sizes[n - 1];
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);

  // canvas: re-rendered on zoom change (CSS size follows zoom immediately, bitmap catches up)
  useEffect(() => {
    let task: RenderTask | null = null;
    let cancelled = false;
    (async () => {
      const page = await doc.page(n);
      if (cancelled || !canvasRef.current) return;
      const dpr = window.devicePixelRatio || 1;
      let scale = zoom * dpr;
      if (w * h * scale * scale > MAX_CANVAS_PIXELS) scale = Math.sqrt(MAX_CANVAS_PIXELS / (w * h));
      const vp = page.getViewport({ scale });
      const off = document.createElement("canvas");
      off.width = Math.ceil(vp.width);
      off.height = Math.ceil(vp.height);
      task = page.render({ canvas: off, viewport: vp });
      try { await task.promise; } catch { return; }
      if (cancelled || !canvasRef.current) return;
      const c = canvasRef.current;
      c.width = off.width;
      c.height = off.height;
      c.getContext("2d")!.drawImage(off, 0, 0);
      off.width = off.height = 0; // free the offscreen bitmap now (WebKit holds canvas memory until GC)
      c.dataset.rendered = String(zoom);
    })();
    return () => { cancelled = true; task?.cancel(); };
  }, [doc, n, zoom, w, h]);
  // free the page bitmap when the page leaves the virtual window (iOS caps total canvas memory)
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
      el.dataset.ready = "1";
    })();
    return () => { cancelled = true; tl?.cancel(); };
  }, [doc, n, zoom]);

  return (
    <div className="page" data-page={n} style={{ top, left, width: w * zoom, height: h * zoom, ["--total-scale-factor" as any]: zoom }}>
      <canvas ref={canvasRef} className="page-canvas" />
      <div ref={textRef} className="textLayer" data-page={n} />
      <div className="hl-layer">
        {highlights.flatMap((hl) => hl.rects.map((r, k) => (
          <div key={hl.id + ":" + k} className={`hl hl-${hl.author} hl-${hl.color}${hl.transient ? " hl-focus" : ""}`} data-ann={hl.id}
            style={{ left: r[0] * zoom, top: r[1] * zoom, width: (r[2] - r[0]) * zoom, height: (r[3] - r[1]) * zoom }} />
        )))}
      </div>
      {inkUrl && <img className="ink" src={inkUrl} alt="" draggable={false} />}
      <div className="page-label">{n}</div>
    </div>
  );
}

export const PageView = memo(PageViewImpl);
