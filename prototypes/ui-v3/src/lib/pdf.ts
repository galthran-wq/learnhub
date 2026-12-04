import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";

// served as .js: simple static servers often send .mjs with the wrong MIME type
pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.js", document.baseURI).href;
export { pdfjs };

export type OutlineItem = { title: string; page: number | null; depth: number; children: OutlineItem[] };
export type Book = { doc: PDFDocumentProxy; sizes: [number, number][]; outline: OutlineItem[] };

export async function loadBook(url: string): Promise<Book> {
  const doc = await pdfjs.getDocument(url).promise;
  const sizes: [number, number][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const v = (await doc.getPage(i)).getViewport({ scale: 1 });
    sizes.push([v.width, v.height]);
  }
  const outline = await resolveOutline(doc, (await doc.getOutline()) as any[], 1);
  return { doc, sizes, outline };
}

async function resolveOutline(doc: PDFDocumentProxy, items: any[], depth: number): Promise<OutlineItem[]> {
  const out: OutlineItem[] = [];
  for (const it of items || []) {
    let page: number | null = null;
    try {
      const d = typeof it.dest === "string" ? await doc.getDestination(it.dest) : it.dest;
      if (d) page = (await doc.getPageIndex(d[0])) + 1;
    } catch { /* ignore */ }
    out.push({ title: it.title, page, depth, children: depth < 2 ? await resolveOutline(doc, it.items, depth + 1) : [] });
  }
  return out;
}

export async function renderThumb(doc: PDFDocumentProxy, host: HTMLElement, width: number) {
  // render into a fresh canvas each time (StrictMode runs effects twice; pdf.js refuses concurrent renders on one canvas)
  const page = await doc.getPage(1);
  const v1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: (width * 2) / v1.width });
  const canvas = document.createElement("canvas");
  canvas.width = vp.width; canvas.height = vp.height; canvas.className = "h-full w-full object-cover";
  await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
  host.replaceChildren(canvas);
}
