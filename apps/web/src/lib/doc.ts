// A loaded source: pdf.js document + per-page caches (sizes, text, normalizer model, glyph index).
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { buildGlyphIndex, pageText, type GlyphIndex, type Rect, type TextItemLite } from "./glyphs";
import { pageModel, resolveQuote, type PageModel, type Quote, type Resolution } from "./normalize";
import { setLabels } from "./labels";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PageSize { w: number; h: number } // display page space, pt

export interface PageData {
  items: TextItemLite[];
  rawItems: any[]; // textContent items with str (same order as TextLayer.textDivs)
  styles: any;
  text: string;
  starts: number[];
  model: PageModel;
}

export class SourceDoc {
  private texts = new Map<number, Promise<PageData>>();
  private glyphs = new Map<number, Promise<GlyphIndex>>();
  private constructor(public id: string, public pdf: pdfjs.PDFDocumentProxy, public sizes: PageSize[]) {}

  /** known: display sizes per page from source.json ([[w, h], …], written on upload); avoids a getPage per page. */
  static async open(id: string, url: string, known?: [number, number][]): Promise<SourceDoc> {
    const pdf = await pdfjs.getDocument({
      url,
      fontExtraProperties: true, // font ascent/descent for glyph boxes (same as S2)
      standardFontDataUrl: "/pdfjs/standard_fonts/",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      verbosity: 0,
    }).promise;
    pdf.getPageLabels().then((l) => setLabels(id, l)).catch(() => {});
    if (known?.length === pdf.numPages) return new SourceDoc(id, pdf, known.map(([w, h]) => ({ w, h })));
    // otherwise page sizes up front (a getPage per page: fast in Chromium, slow in WebKit on 1,000 pages)
    const sizes: PageSize[] = new Array(pdf.numPages);
    const B = 64;
    for (let s = 0; s < pdf.numPages; s += B) {
      await Promise.all(Array.from({ length: Math.min(B, pdf.numPages - s) }, async (_, k) => {
        const p = await pdf.getPage(s + k + 1);
        const vp = p.getViewport({ scale: 1 });
        sizes[s + k] = { w: vp.width, h: vp.height };
      }));
    }
    return new SourceDoc(id, pdf, sizes);
  }

  get numPages() { return this.pdf.numPages; }

  page(n: number) { return this.pdf.getPage(n); }

  text(n: number): Promise<PageData> {
    let t = this.texts.get(n);
    if (!t) {
      t = (async () => {
        const page = await this.pdf.getPage(n);
        const tc = await page.getTextContent();
        const rawItems = tc.items.filter((it: any) => it.str !== undefined);
        const items: TextItemLite[] = rawItems.map((it: any) => ({ str: it.str, hasEOL: it.hasEOL, transform: it.transform }));
        const { text, starts, breaks } = pageText(items);
        return { items, rawItems, styles: tc.styles, text, starts, model: pageModel(text, breaks) };
      })();
      this.texts.set(n, t);
    }
    return t;
  }

  glyphIndex(n: number): Promise<GlyphIndex> {
    let g = this.glyphs.get(n);
    if (!g) {
      g = (async () => {
        const page = await this.pdf.getPage(n);
        const td = await this.text(n);
        const vt = page.getViewport({ scale: 1 }).transform;
        return buildGlyphIndex(page, td.items, td.starts, td.text, vt);
      })();
      this.glyphs.set(n, g);
    }
    return g;
  }

  /** quote -> {resolution, rects (display space, one per line)} */
  async resolve(quote: Quote, page: number, occurrence?: number): Promise<Resolution & { rects: Rect[] }> {
    const r = await resolveQuote(async (p) => (p >= 1 && p <= this.numPages ? (await this.text(p)).model : null), quote, page, occurrence);
    if (r.page === null || r.start === null || r.end === null) return { ...r, rects: [] };
    const gi = await this.glyphIndex(r.page);
    return { ...r, rects: gi.rects(r.start, r.end) };
  }
}
