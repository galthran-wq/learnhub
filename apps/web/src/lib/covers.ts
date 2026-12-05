// Book covers for Home: page 1 rendered with pdf.js; when page 1 is nearly blank (a plain half-title), a typographic
// cover is drawn instead (title, author line, a colour from the book's id). Cached per blob as a data URL.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { SourceInfo } from "./api";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const COLORS = ["#2f4a7a", "#7a3f26", "#2f6b47", "#5b4691", "#7a2f4f", "#355f6e", "#6b5a2f"];
const cache = new Map<string, Promise<string>>();
const KEY = "lh.cover.";

function colorFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
function shade(hex: string, pct: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c * (1 + pct / 100))));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/** A data URL for the book's cover (about `cssW` px wide). */
export function coverFor(s: SourceInfo, cssW = 220): Promise<string> {
  const k = `${s.sha256}:${cssW}`;
  let p = cache.get(k);
  if (!p) {
    p = (async () => {
      try { const hit = sessionStorage.getItem(KEY + k); if (hit) return hit; } catch { /* private mode */ }
      const url = await render(s, cssW);
      try { sessionStorage.setItem(KEY + k, url); } catch { /* full */ }
      return url;
    })();
    p.catch(() => cache.delete(k));
    cache.set(k, p);
  }
  return p;
}

async function render(s: SourceInfo, cssW: number) {
  const task = pdfjs.getDocument({ url: s.blob, disableAutoFetch: true, disableStream: true, verbosity: 0, standardFontDataUrl: "/pdfjs/standard_fonts/", cMapUrl: "/pdfjs/cmaps/", cMapPacked: true });
  const pdf = await task.promise;
  try {
    const page = await pdf.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const dpr = Math.min(devicePixelRatio || 1, 2);
    // a 3:4 cover: the page scaled to the width, cropped or padded to 3:4
    const vp = page.getViewport({ scale: (cssW / vp0.width) * dpr });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.width * 4 / 3);
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, viewport: vp }).promise;
    const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let i = 0; i < px.length; i += 16) if (px[i] + px[i + 1] + px[i + 2] < 600) dark++;
    if (dark / (px.length / 16) <= 0.04) typographic(g, canvas.width, canvas.height, s);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    void task.destroy();
  }
}

function typographic(g: CanvasRenderingContext2D, W: number, H: number, s: SourceInfo) {
  const base = colorFor(s.id), m = W * 0.12;
  const grd = g.createLinearGradient(0, 0, W, H);
  grd.addColorStop(0, base);
  grd.addColorStop(1, shade(base, -18));
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(255,255,255,.16)";
  g.fillRect(m, H * 0.14, W * 0.18, Math.max(2, W * 0.012));
  g.fillStyle = "#fff";
  g.textBaseline = "top";
  // title: words wrapped to the width, shrunk if it is long
  let size = W * 0.15;
  const words = s.title.split(/\s+/).filter(Boolean);
  const lines = () => {
    const out: string[] = [];
    let cur = "";
    for (const w of words) { const t = cur ? `${cur} ${w}` : w; if (g.measureText(t).width > W - 2 * m && cur) { out.push(cur); cur = w; } else cur = t; }
    if (cur) out.push(cur);
    return out;
  };
  let ls: string[];
  for (;;) {
    g.font = `600 ${size}px "Source Serif 4", Georgia, serif`;
    ls = lines();
    if ((ls.length <= 4 && ls.every((l) => g.measureText(l).width <= W - 2 * m)) || size < W * 0.07) break;
    size *= 0.88;
  }
  let y = H * 0.2;
  for (const l of ls.slice(0, 5)) { g.fillText(l, m, y); y += size * 1.12; }
  if (s.filename) {
    g.font = `400 ${W * 0.06}px Inter, sans-serif`;
    g.fillStyle = "rgba(255,255,255,.72)";
    g.fillText(`${s.pages ?? ""}${s.pages ? " pages" : ""}`, m, H - m - W * 0.06);
  }
}
