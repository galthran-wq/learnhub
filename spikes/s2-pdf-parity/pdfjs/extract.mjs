// pdf.js side of spike S2.
// node extract.mjs --samples ../samples.json --books ../../../.data/books --out ../out/pdfjs
//
// For every sample page: page boxes, rotation, display size, text content,
// and for every quote the highlight rects in the canonical DISPLAY space
// (CropBox-relative, /Rotate applied, top-left origin, 1 unit = 1 pt).
// Two rect methods:
//   glyph     - exact glyph advances replayed from the operator list (the
//               same text-state math as pdf.js' CanvasGraphics.showText)
//   textlayer - emulation of the stock pdf.js TextLayer + DOM Range: item
//               box from the item transform, char positions interpolated by
//               measuring the fallback font and scaling to the item width
// Renders each page at SCALE to PNG, plus an overlay PNG with rects + grid.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument, OPS, Util, version } from "pdfjs-dist/legacy/build/pdf.mjs";
import { findQuote, normalize } from "./norm.mjs";

const SCALE = 2;
const require = createRequire(import.meta.url);
const pdfjsDir = path.dirname(require.resolve("pdfjs-dist/package.json"));

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]]] : a), []),
);
const samples = JSON.parse(fs.readFileSync(args.samples, "utf8"));
const outDir = args.out;
fs.mkdirSync(path.join(outDir, "png"), { recursive: true });
const samplesDir = path.dirname(path.resolve(args.samples));
const only = args.only ? new Set(args.only.split(",")) : null;

function bookPath(book) {
  const b = samples.books[book];
  return b.path ? path.join(samplesDir, b.path) : path.join(args.books, book, "book.pdf");
}

const mul = (m, n) => Util.transform(m, n);
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ---------------------------------------------------------------- glyphs
// Replays the operator list and returns [{u, quad:[4 pts in PDF user space]}]
async function glyphBoxes(page) {
  const ol = await page.getOperatorList();
  const glyphs = [];
  let st = {
    ctm: [1, 0, 0, 1, 0, 0], tm: null, x: 0, y: 0, lineX: 0, lineY: 0,
    font: null, fontSize: 0, fontDirection: 1, fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0,
  };
  const stack = [];
  const moveText = (x, y) => { st.x = st.lineX += x; st.y = st.lineY += y; };
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i];
    const a = ol.argsArray[i];
    switch (fn) {
      case OPS.save: stack.push({ ...st }); break;
      case OPS.restore: if (stack.length) st = stack.pop(); break;
      case OPS.transform: st.ctm = mul(st.ctm, Array.from(a)); break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...st });
        if (a[0]) st.ctm = mul(st.ctm, Array.from(a[0]));
        break;
      case OPS.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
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
        const fs_ = st.fontSize;
        const vertical = !!font.vertical;
        const hs = st.hScale * st.fontDirection;
        const was = fs_ * st.fontMatrix[0];
        let asc = font.ascent, desc = font.descent;
        if (!asc || asc > 1.5 || asc <= 0) asc = 0.8;
        if (desc === undefined || desc > 0 || desc < -1) desc = -0.2;
        if (font.isType3Font) { asc = 0.8; desc = -0.2; }
        // text space -> user space
        let m = st.ctm;
        if (st.tm) m = mul(m, st.tm);
        m = mul(m, [1, 0, 0, 1, st.x, st.y + st.rise]);
        m = mul(m, [hs, 0, 0, 1, 0, 0]);
        let x = 0;
        for (const g of a[0]) {
          if (typeof g === "number") { x += (vertical ? 1 : -1) * g * fs_ / 1000; continue; }
          const spacing = (g.isSpace ? st.wordSpacing : 0) + st.charSpacing;
          const w = vertical ? -g.vmetric[0] * was : g.width * was;
          if (!vertical) {
            const y0 = desc * fs_, y1 = asc * fs_;
            glyphs.push({ u: g.unicode, quad: [apply(m, x, y0), apply(m, x + w, y0), apply(m, x + w, y1), apply(m, x, y1)] });
          }
          x += vertical ? w - spacing * st.fontDirection : w + spacing * st.fontDirection;
        }
        st.x += x * st.hScale * st.fontDirection; // matches CanvasGraphics: current.x += x * textHScale
        break;
      }
      default: break;
    }
  }
  return glyphs;
}

// ------------------------------------------------------- text <-> glyphs
// Aligns textContent chars (UTF-16 index in the joined page string) to glyph
// boxes by walking both non-space normalized sequences.
function alignTextToGlyphs(textChars, glyphs) {
  const G = [];
  for (const g of glyphs) {
    const piece = normalize(g.u || "", true);
    const n = [...piece].length;
    [...piece].forEach((c, k) => G.push({ c, g, k, n }));
  }
  const T = textChars; // [{c, src}]
  const out = new Map();
  let gi = 0, matched = 0;
  for (let ti = 0; ti < T.length; ti++) {
    const tc = T[ti].c;
    if (gi < G.length && G[gi].c === tc) { out.set(T[ti].src, G[gi]); gi++; matched++; continue; }
    let found = -1;
    for (let k = gi; k < Math.min(G.length, gi + 60); k++) {
      if (G[k].c === tc && (ti + 1 >= T.length || k + 1 >= G.length || G[k + 1].c === T[ti + 1].c)) { found = k; break; }
    }
    if (found >= 0) { gi = found; out.set(T[ti].src, G[gi]); gi++; matched++; }
  }
  return { map: out, matched, total: T.length };
}

// ------------------------------------------------------------- textlayer
const measureCanvas = createCanvas(10, 10).getContext("2d");
function measure(str, family, size) {
  measureCanvas.font = `${size}px ${family}`;
  return measureCanvas.measureText(str).width;
}

function quadToDisplayRect(quad, vt) {
  const pts = quad.map(([x, y]) => apply(vt, x, y));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// group per-char display rects into line rects
function linesFromCharRects(rects) {
  const lines = [];
  let cur = null;
  for (const r of rects) {
    const h = r[3] - r[1];
    if (cur) {
      const ch = cur[3] - cur[1];
      const cy = (cur[1] + cur[3]) / 2, ry = (r[1] + r[3]) / 2;
      const sameLine = Math.abs(cy - ry) < 0.5 * Math.max(h, ch) && r[0] > cur[0] - 2;
      if (sameLine) {
        cur = [Math.min(cur[0], r[0]), Math.min(cur[1], r[1]), Math.max(cur[2], r[2]), Math.max(cur[3], r[3])];
        continue;
      }
      lines.push(cur);
    }
    cur = [...r];
  }
  if (cur) lines.push(cur);
  return lines;
}

const round = (v) => Math.round(v * 1000) / 1000;
const rr = (r) => r.map(round);

function drawGrid(ctx, w, h, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  for (let x = 36; x < w; x += 72) {
    for (let y = 36; y < h; y += 72) {
      ctx.beginPath();
      ctx.moveTo((x - 6) * SCALE, y * SCALE); ctx.lineTo((x + 6) * SCALE, y * SCALE);
      ctx.moveTo(x * SCALE, (y - 6) * SCALE); ctx.lineTo(x * SCALE, (y + 6) * SCALE);
      ctx.stroke();
    }
  }
}

// ----------------------------------------------------------------- main
const results = { engine: "pdfjs", version, scale: SCALE, pages: [] };
const docs = {};
for (const sp of samples.pages) {
  if (only && !only.has(sp.book)) continue;
  docs[sp.book] ??= await getDocument({
    url: bookPath(sp.book),
    fontExtraProperties: true,
    verbosity: 0,
    standardFontDataUrl: path.join(pdfjsDir, "standard_fonts") + "/",
    cMapUrl: path.join(pdfjsDir, "cmaps") + "/",
    cMapPacked: true,
  }).promise;
  const doc = docs[sp.book];
  const page = await doc.getPage(sp.page + 1);
  const vp = page.getViewport({ scale: 1 });
  const vt = vp.transform; // PDF user space -> display space (scale 1)
  const tc = await page.getTextContent();
  // page string as a reader would build it: items joined, '\n' on hasEOL
  let text = "";
  const itemsAt = [];
  for (const it of tc.items) {
    if (it.str === undefined) continue;
    itemsAt.push({ it, start: text.length });
    text += it.str;
    if (it.hasEOL) text += "\n";
  }
  const glyphs = await glyphBoxes(page);
  const textChars = [];
  for (const { it, start } of itemsAt) {
    let off = 0;
    for (const ch of it.str) {
      for (const c of normalize(ch, true)) textChars.push({ c, src: start + off });
      off += ch.length;
    }
  }
  const align = alignTextToGlyphs(textChars, glyphs);

  // textlayer emulation: per-char rect from item geometry
  const tlRect = new Map();
  for (const { it, start } of itemsAt) {
    if (!it.str.length) continue;
    const tx = mul(vt, it.transform);
    const style = tc.styles[it.fontName] || {};
    const fh = Math.hypot(tx[2], tx[3]);
    const angle = Math.atan2(tx[1], tx[0]);
    let asc = fh;
    if (style.ascent) asc *= style.ascent; else if (style.descent) asc *= 1 + style.descent;
    const family = style.fontFamily || "sans-serif";
    const total = measure(it.str, family, fh) || 1;
    const itemW = (style.vertical ? it.height : it.width) * vp.scale;
    const k = itemW / total;
    const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
    const [nx, ny] = [Math.sin(angle), -Math.cos(angle)]; // "up" in display space
    let off = 0;
    for (const ch of it.str) {
      const a0 = measure(it.str.slice(0, off), family, fh) * k;
      const a1 = measure(it.str.slice(0, off + ch.length), family, fh) * k;
      const p = (d, up) => [tx[4] + ux * d + nx * up, tx[5] + uy * d + ny * up];
      const quad = [p(a0, asc - fh), p(a1, asc - fh), p(a1, asc), p(a0, asc)];
      const xs = quad.map((q) => q[0]), ys = quad.map((q) => q[1]);
      tlRect.set(start + off, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      off += ch.length;
    }
  }

  const quotes = [];
  for (const q of sp.quotes) {
    const hit = findQuote(text, q.exact);
    const res = { id: q.id, found: !!hit };
    if (hit) {
      res.level = hit.level;
      res.matched = text.slice(hit.start, hit.end);
      const gRects = [], tRects = [];
      let missing = 0;
      for (let i = hit.start; i < hit.end; i++) {
        if (/\s/.test(text[i])) continue;
        const a = align.map.get(i);
        if (a) {
          const r = quadToDisplayRect(a.g.quad, vt);
          // split ligature glyph boxes among their chars
          if (a.n > 1) {
            const w = (r[2] - r[0]) / a.n;
            gRects.push([r[0] + w * a.k, r[1], r[0] + w * (a.k + 1), r[3]]);
          } else gRects.push(r);
        } else if (tlRect.has(i)) { missing++; gRects.push(tlRect.get(i)); }
        if (tlRect.has(i)) tRects.push(tlRect.get(i));
      }
      res.rects = linesFromCharRects(gRects).map(rr);
      res.rects_textlayer = linesFromCharRects(tRects).map(rr);
      res.glyph_fallback_chars = missing;
    }
    quotes.push(res);
  }

  // render
  const W = Math.round(vp.width * SCALE), H = Math.round(vp.height * SCALE);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, W, H);
  await page.render({ canvasContext: ctx, canvas, viewport: page.getViewport({ scale: SCALE }) }).promise;
  const base = `${sp.book}-p${String(sp.page).padStart(4, "0")}`;
  fs.writeFileSync(path.join(outDir, "png", `${base}.png`), canvas.toBuffer("image/png"));
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = "#ff8800";
  for (const q of quotes) for (const r of q.rects || []) ctx.fillRect(r[0] * SCALE, r[1] * SCALE, (r[2] - r[0]) * SCALE, (r[3] - r[1]) * SCALE);
  ctx.globalAlpha = 1;
  drawGrid(ctx, vp.width, vp.height, "#ff0000");
  fs.writeFileSync(path.join(outDir, "png", `${base}-overlay.png`), canvas.toBuffer("image/png"));

  const [vx0, vy0, vx1, vy1] = page.view;
  results.pages.push({
    book: sp.book,
    page: sp.page,
    rotation: page.rotate,
    view: [vx0, vy0, vx1, vy1].map(round), // effective CropBox (CropBox ∩ MediaBox)
    display_size: [round(vp.width), round(vp.height)],
    render: { file: `png/${base}.png`, px: [W, H] },
    text,
    align: { matched: align.matched, total: align.total },
    quotes,
  });
  console.log(base, `rot=${page.rotate}`, `view=${page.view.map(round)}`, `align=${align.matched}/${align.total}`,
    `found=${quotes.filter((q) => q.found).length}/${quotes.length}`);
}
fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 1));
