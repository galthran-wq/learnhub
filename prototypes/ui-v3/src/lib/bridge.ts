// Module-level links between the note editor (TipTap node views) and the app/book.
import type { Book } from "@/lib/pdf";

type Bridge = {
  book: Book | null;
  cite: (page: number, quote: string) => void;
  currentPage: () => number;
};
export const bridge: Bridge = { book: null, cite: () => {}, currentPage: () => 1 };

// pen stroke that started in the empty space under a note; the new drawing block picks it up
export const pendingPen: { current: null | { pointerId: number; x: number; y: number; pressure: number } } = { current: null };

const cache = new Map<string, Promise<string>>();
// render a region of a book page (fractions of the page) to a PNG data URL
export function renderRegion(page: number, rect: [number, number, number, number], widthPx = 720): Promise<string> {
  const key = `${page}:${rect.join(",")}:${widthPx}`;
  if (!cache.has(key)) cache.set(key, (async () => {
    const book = bridge.book; if (!book) return "";
    const p = await book.doc.getPage(page);
    const v1 = p.getViewport({ scale: 1 });
    const scale = widthPx / (rect[2] * v1.width);
    const vp = p.getViewport({ scale });
    const c = document.createElement("canvas");
    c.width = Math.round(rect[2] * vp.width); c.height = Math.round(rect[3] * vp.height);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    await p.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -rect[0] * vp.width, -rect[1] * vp.height] }).promise;
    return c.toDataURL("image/png");
  })());
  return cache.get(key)!;
}

// a small generated plot used as the sample "image" (frames on the stack per call depth)
export function samplePlot(): string {
  const c = document.createElement("canvas"); c.width = 520; c.height = 300; const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, 520, 300);
  g.strokeStyle = "#d6d3d1"; g.lineWidth = 1; for (let i = 0; i < 6; i++) { g.beginPath(); g.moveTo(50, 30 + i * 45); g.lineTo(500, 30 + i * 45); g.stroke(); }
  const vals = [1, 2, 3, 4, 3, 2, 1];
  vals.forEach((v, i) => { g.fillStyle = i === 3 ? "#7c5ce6" : "#a5b4fc"; g.fillRect(70 + i * 60, 255 - v * 45, 38, v * 45); });
  g.fillStyle = "#57534e"; g.font = "14px Inter, sans-serif"; g.fillText("frames on the stack during countdown(3)", 60, 22);
  ["call 3", "call 2", "call 1", "n=0", "ret", "ret", "ret"].forEach((t, i) => g.fillText(t, 70 + i * 60, 285));
  return c.toDataURL("image/png");
}

export const STACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 230" font-family="Inter, sans-serif" font-size="13">
<rect x="10" y="10" width="220" height="40" rx="6" fill="#f5f5f4" stroke="#a8a29e"/><text x="22" y="35" fill="#44403c">__main__</text>
${[3, 2, 1, 0].map((n, i) => `<rect x="10" y="${60 + i * 42}" width="220" height="36" rx="6" fill="${n === 0 ? "#ede9fe" : "#fff"}" stroke="${n === 0 ? "#7c5ce6" : "#a8a29e"}"/><text x="22" y="${83 + i * 42}" fill="#44403c">countdown   n = ${n}</text>`).join("")}
</svg>`;
