// Highlight rects from pdf.js glyph geometry (port of spikes/s2-pdf-parity/pdfjs/extract.mjs).
// Replays the operator list with the text-state math of pdf.js' CanvasGraphics.showText to get an
// exact quad per glyph, aligns glyphs to the textContent string, and merges per-char boxes into one
// rect per visual line in display page space (CropBox-relative, rotation applied, top-left origin, pt).
import { OPS, Util, type PDFPageProxy } from "pdfjs-dist";

type M = number[];
type Pt = [number, number];
export type Rect = [number, number, number, number];
interface Glyph { u: string; quad: Pt[] }

const mul = (m: M, n: M) => Util.transform(m, n) as M;
const apply = (m: M, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

interface TextState {
  ctm: M; tm: M | null; x: number; y: number; lineX: number; lineY: number;
  font: any; fontSize: number; fontDirection: number; fontMatrix: M;
  charSpacing: number; wordSpacing: number; hScale: number; leading: number; rise: number;
}

async function glyphBoxes(page: PDFPageProxy): Promise<Glyph[]> {
  const ol = await page.getOperatorList();
  const glyphs: Glyph[] = [];
  let st: TextState = {
    ctm: [1, 0, 0, 1, 0, 0], tm: null, x: 0, y: 0, lineX: 0, lineY: 0,
    font: null, fontSize: 0, fontDirection: 1, fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0,
  };
  const stack: TextState[] = [];
  const moveText = (x: number, y: number) => { st.x = st.lineX += x; st.y = st.lineY += y; };
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i];
    const a = ol.argsArray[i] as any;
    switch (fn) {
      case OPS.save: stack.push({ ...st }); break;
      case OPS.restore: if (stack.length) st = stack.pop()!; break;
      case OPS.transform: st.ctm = mul(st.ctm, Array.from(a)); break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...st });
        if (a[0]) st.ctm = mul(st.ctm, Array.from(a[0]));
        break;
      case OPS.paintFormXObjectEnd: if (stack.length) st = stack.pop()!; break;
      case OPS.beginText: st.tm = null; st.x = st.lineX = st.y = st.lineY = 0; break;
      case OPS.setCharSpacing: st.charSpacing = a[0]; break;
      case OPS.setWordSpacing: st.wordSpacing = a[0]; break;
      case OPS.setHScale: st.hScale = a[0] / 100; break;
      case OPS.setLeading: st.leading = -a[0]; break;
      case OPS.setTextRise: st.rise = a[0]; break;
      case OPS.setFont: {
        const f = page.commonObjs.get(a[0]);
        st.font = f;
        st.fontMatrix = f.fontMatrix || [0.001, 0, 0, 0.001, 0, 0];
        st.fontDirection = a[1] < 0 ? -1 : 1;
        st.fontSize = Math.abs(a[1]);
        break;
      }
      case OPS.moveText: moveText(a[0], a[1]); break;
      case OPS.setLeadingMoveText: st.leading = a[1]; moveText(a[0], a[1]); break;
      case OPS.setTextMatrix: st.tm = Array.from(a[0]); st.x = st.lineX = st.y = st.lineY = 0; break;
      case OPS.nextLine: moveText(0, st.leading); break;
      case OPS.showText: {
        const font = st.font;
        if (!font || st.fontSize === 0) break;
        const fs = st.fontSize;
        const vertical = !!font.vertical;
        const hs = st.hScale * st.fontDirection;
        const was = fs * st.fontMatrix[0];
        let asc = font.ascent, desc = font.descent;
        if (!asc || asc > 1.5 || asc <= 0) asc = 0.8;
        if (desc === undefined || desc > 0 || desc < -1) desc = -0.2;
        if (font.isType3Font) { asc = 0.8; desc = -0.2; }
        let m = st.ctm;
        if (st.tm) m = mul(m, st.tm);
        m = mul(m, [1, 0, 0, 1, st.x, st.y + st.rise]);
        m = mul(m, [hs, 0, 0, 1, 0, 0]);
        let x = 0;
        for (const g of a[0]) {
          if (typeof g === "number") { x += (vertical ? 1 : -1) * g * fs / 1000; continue; }
          const spacing = (g.isSpace ? st.wordSpacing : 0) + st.charSpacing;
          const w = vertical ? -g.vmetric[0] * was : g.width * was;
          if (!vertical) {
            const y0 = desc * fs, y1 = asc * fs;
            glyphs.push({ u: g.unicode, quad: [apply(m, x, y0), apply(m, x + w, y0), apply(m, x + w, y1), apply(m, x, y1)] });
          }
          x += vertical ? w - spacing * st.fontDirection : w + spacing * st.fontDirection;
        }
        st.x += x * st.hScale * st.fontDirection;
        break;
      }
      default: break;
    }
  }
  return glyphs;
}

// Per-char normalization used only to align textContent chars with glyph unicode
// (spikes/s2-pdf-parity/pdfjs/norm.mjs, no-space level, single char).
const FOLD: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "″": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-",
};
const DROP = new Set(["­", "​", "‌", "‍", "﻿"]);
function alignNorm(s: string): string[] {
  const out: string[] = [];
  for (const ch of s) {
    if (DROP.has(ch) || /\s/u.test(ch)) continue;
    const piece = FOLD[ch] ?? ch.normalize("NFKC");
    for (const c of piece) {
      const f = FOLD[c] ?? c;
      if (/\s/u.test(f)) continue;
      for (let k = 0; k < f.length; k++) out.push(f[k]);
    }
  }
  return out;
}

interface Aligned { g: Glyph; k: number; n: number }
function align(textChars: { c: string; src: number }[], glyphs: Glyph[]): Map<number, Aligned> {
  const G: { c: string; g: Glyph; k: number; n: number }[] = [];
  for (const g of glyphs) {
    const piece = alignNorm(g.u || "");
    piece.forEach((c, k) => G.push({ c, g, k, n: piece.length }));
  }
  const out = new Map<number, Aligned>();
  let gi = 0;
  const T = textChars;
  for (let ti = 0; ti < T.length; ti++) {
    const tc = T[ti].c;
    if (gi < G.length && G[gi].c === tc) { out.set(T[ti].src, G[gi]); gi++; continue; }
    let found = -1;
    for (let k = gi; k < Math.min(G.length, gi + 60); k++) {
      if (G[k].c === tc && (ti + 1 >= T.length || k + 1 >= G.length || G[k + 1].c === T[ti + 1].c)) { found = k; break; }
    }
    if (found >= 0) { gi = found; out.set(T[ti].src, G[gi]); gi++; }
  }
  return out;
}

export function linesFromCharRects(rects: Rect[]): Rect[] {
  const lines: Rect[] = [];
  let cur: Rect | null = null;
  for (const r of rects) {
    const h = r[3] - r[1];
    if (cur) {
      const ch = cur[3] - cur[1];
      const cy = (cur[1] + cur[3]) / 2, ry = (r[1] + r[3]) / 2;
      if (Math.abs(cy - ry) < 0.5 * Math.max(h, ch) && r[0] > cur[0] - 2) {
        cur = [Math.min(cur[0], r[0]), Math.min(cur[1], r[1]), Math.max(cur[2], r[2]), Math.max(cur[3], r[3])];
        continue;
      }
      lines.push(cur);
    }
    cur = [...r] as Rect;
  }
  if (cur) lines.push(cur);
  return lines;
}

export interface TextItemLite { str: string; hasEOL: boolean; transform: number[] }

/** Page text as a reader builds it: items joined, "\n" after hasEOL items. */
export function pageText(items: TextItemLite[]) {
  let text = "";
  const starts: number[] = [];
  const breaks = new Set<number>();
  let prevSize = 0, prevBase: number | null = null;
  for (const it of items) {
    starts.push(text.length);
    // word boundary allowed where the font size or baseline changes (S3: footnote markers, sub/superscripts)
    const size = Math.hypot(it.transform[2], it.transform[3]);
    const base = it.transform[5];
    if (prevSize && it.str.trim() && (Math.abs(size - prevSize) > 0.15 * Math.max(prevSize, 1) ||
      (prevBase !== null && Math.abs(base - prevBase) > 0.2 * Math.max(prevSize, 1) && Math.abs(base - prevBase) < 2 * prevSize))) {
      breaks.add(text.length);
    }
    if (it.str.trim()) { prevSize = size; prevBase = base; }
    text += it.str;
    if (it.hasEOL) text += "\n";
  }
  return { text, starts, breaks };
}

export interface GlyphIndex { rects(start: number, end: number): Rect[]; matched: number; total: number }

/** Build the text->glyph index for a page. vt = viewport(scale 1).transform (PDF user space -> display space). */
export async function buildGlyphIndex(page: PDFPageProxy, items: TextItemLite[], starts: number[], text: string, vt: M): Promise<GlyphIndex> {
  const glyphs = await glyphBoxes(page);
  const textChars: { c: string; src: number }[] = [];
  items.forEach((it, idx) => {
    let off = 0;
    for (const ch of it.str) {
      for (const c of alignNorm(ch)) textChars.push({ c, src: starts[idx] + off });
      off += ch.length;
    }
  });
  const map = align(textChars, glyphs);
  const toRect = (quad: Pt[]): Rect => {
    const pts = quad.map(([x, y]) => apply(vt, x, y));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  return {
    matched: map.size,
    total: textChars.length,
    rects(start, end) {
      const out: Rect[] = [];
      for (let i = start; i < end; i++) {
        if (/\s/.test(text[i])) continue;
        const a = map.get(i);
        if (!a) continue;
        const r = toRect(a.g.quad);
        if (a.n > 1) { // ligature glyph: split evenly among its chars
          const w = (r[2] - r[0]) / a.n;
          out.push([r[0] + w * a.k, r[1], r[0] + w * (a.k + 1), r[3]]);
        } else out.push(r);
      }
      return linesFromCharRects(out).map((r) => r.map((v) => Math.round(v * 1000) / 1000) as Rect);
    },
  };
}
