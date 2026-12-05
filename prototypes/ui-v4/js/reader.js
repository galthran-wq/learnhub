// The reader: focus by default (just the page), chrome on demand.
import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
import { $, $$, h, esc, icon, kbd, keys, menu, closeMenu, place, toast, clamp, bus, accent, hexA } from "./util.js";
import { book as getBook, label, fromLabel, HIGHLIGHTS, MARGIN, BOOKMARKS } from "./data.js";
pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const docs = new Map();
export function getDoc(b) {
  if (!docs.has(b.id)) docs.set(b.id, (async () => {
    const doc = await pdfjsLib.getDocument(b.url).promise;
    b.pages = doc.numPages;
    try { b.labels = await doc.getPageLabels(); } catch { }
    return doc;
  })());
  return docs.get(b.id);
}
export async function renderCover(b, canvas, cssW = 200) {
  const doc = await getDoc(b); const page = await doc.getPage(1);
  const vp0 = page.getViewport({ scale: 1 }); const dpr = Math.min(devicePixelRatio || 1, 2);
  const vp = page.getViewport({ scale: (cssW / vp0.width) * dpr });
  canvas.width = vp.width; canvas.height = vp.height;
  const g = canvas.getContext("2d");
  await page.render({ canvasContext: g, viewport: vp }).promise;
  // A plain-text half-title page makes a poor cover: if page 1 is almost blank, draw a typographic one.
  const px = g.getImageData(0, 0, canvas.width, canvas.height).data; let dark = 0;
  for (let i = 0; i < px.length; i += 16) if (px[i] + px[i + 1] + px[i + 2] < 600) dark++;
  if (dark / (px.length / 16) > 0.04) return;
  await document.fonts.load(`600 40px "Source Serif 4"`).catch(() => { });
  const W = canvas.width, H = canvas.height, m = W * .12;
  const grd = g.createLinearGradient(0, 0, W, H); grd.addColorStop(0, b.color); grd.addColorStop(1, shade(b.color, -18));
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(255,255,255,.14)"; g.fillRect(m, H * .14, W * .18, Math.max(2, W * .012));
  g.fillStyle = "#fff"; g.font = `600 ${W * .15}px "Source Serif 4", Georgia, serif`; g.textBaseline = "top";
  const words = b.title.split(" "); let y = H * .2;
  for (const w of words) { g.fillText(w, m, y); y += W * .17; }
  g.font = `400 ${W * .065}px Inter, sans-serif`; g.fillStyle = "rgba(255,255,255,.78)";
  g.fillText(b.ed, m, y + W * .04);
  g.fillText(b.author, m, H - m - W * .065);
}
function shade(hex, pct) { const n = parseInt(hex.slice(1), 16); const f = c => Math.max(0, Math.min(255, Math.round(c * (1 + pct / 100)))); return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`; }
export async function getToc(b) {
  if (b.toc) return b.toc;
  const doc = await getDoc(b); const ol = (await doc.getOutline()) || [];
  const out = [];
  const resolve = async dest => {
    try { if (typeof dest === "string") dest = await doc.getDestination(dest); if (!dest) return null; return (await doc.getPageIndex(dest[0])) + 1; } catch { return null; }
  };
  for (const o of ol) {
    out.push({ title: o.title, page: await resolve(o.dest), level: 1 });
    for (const c of o.items || []) out.push({ title: c.title, page: await resolve(c.dest), level: 2 });
  }
  b.toc = out.filter(x => x.page); return b.toc;
}

const norm = c => ({ "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-" }[c] || c);
function quoteRange(pageEl, quote) {
  const tl = pageEl.querySelector(".textLayer"); if (!tl) return null;
  const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT); let n, s = ""; const map = [];
  while ((n = w.nextNode())) { const t = n.nodeValue; for (let i = 0; i < t.length; i++) if (!/\s/.test(t[i])) { s += norm(t[i]); map.push([n, i]); } }
  const q = [...quote].filter(c => !/\s/.test(c)).map(norm).join("");
  const at = s.indexOf(q); if (at < 0 || !q) return null;
  const r = document.createRange(); r.setStart(map[at][0], map[at][1]); const e = map[at + q.length - 1]; r.setEnd(e[0], e[1] + 1);
  return r;
}
function rangeRects(pageEl, range) {
  const pr = pageEl.getBoundingClientRect(); const lines = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const x = r.left - pr.left, y = r.top - pr.top;
    const line = lines.find(l => Math.abs(l.y + l.h / 2 - (y + r.height / 2)) < r.height * .5);
    if (line) { const x2 = Math.max(line.x + line.w, x + r.width); line.x = Math.min(line.x, x); line.w = x2 - line.x; line.y = Math.min(line.y, y); line.h = Math.max(line.h, r.height); }
    else lines.push({ x, y, w: r.width, h: r.height });
  }
  return lines.map(l => ({ x: l.x - 1, y: l.y - 1, w: l.w + 2, h: l.h + 2 }));
}

const COLORS = ["yellow", "green", "blue", "pink"];
const INK = { black: "#1c1917", blue: "#2563eb", red: "#dc2626", green: "#16a34a" };

export class Reader {
  constructor(bookId, ctx) {
    this.b = getBook(bookId); this.ctx = ctx;
    const pref = ctx.prefs;
    this.st = { page: this.b.last || 1, scale: 1, fit: "width", layout: pref.layout, cover: true, mode: pref.mode, back: [], side: "toc" };
    this.ink = {}; this.undo = []; this.redo = []; this.tool = "pen"; this.inkColor = "black"; this.inkW = { pen: 2, highlighter: 14 }; this.prevTool = "pen";
    this.gen = 0; this.rendered = new Map();
    this.el = h(`<div class="view reader">
      <div class="scroller"><div class="pages"></div></div>
      <div class="hot-edge"></div>
      <div class="rchrome" role="toolbar" aria-label="Reader controls"></div>
      <aside class="side" aria-label="Contents and highlights"></aside>
      <div class="pills"></div>
      <div class="scrollpill"></div>
    </div>`);
    this.sc = $(".scroller", this.el); this.pagesEl = $(".pages", this.el);
    this.init();
  }
  async init() {
    this.doc = await getDoc(this.b);
    const p1 = await this.doc.getPage(1); const vp = p1.getViewport({ scale: 1 });
    this.pw = vp.width; this.ph = vp.height;
    this.buildChrome(); this.bind();
    this.layout(); this.goTo(this.st.page, { push: false, instant: true });
    this.renderPills();
    bus.on("walk", () => this.renderPills());
    bus.on("chat", () => this.renderChrome());
    bus.on("prefs", () => { this.renderChrome(); });
  }
  label(n) { return label(this.b, n); }

  // ---------- layout ----------
  rows() {
    const N = this.b.pages, rows = [];
    if (this.st.layout === "two") {
      let i = 1; if (this.st.cover) { rows.push([1]); i = 2; }
      for (; i <= N; i += 2) rows.push(i + 1 <= N ? [i, i + 1] : [i]);
    } else for (let i = 1; i <= N; i++) rows.push([i]);
    return rows;
  }
  fitScale() {
    const W = this.sc.clientWidth, H = this.sc.clientHeight; const two = this.st.layout === "two";
    const pad = W < 700 ? 16 : 40; const gap = 16;
    if (this.st.fit === "page") return Math.min((H - 56) / this.ph, (W - pad * 2 - (two ? gap : 0)) / (this.pw * (two ? 2 : 1)));
    const maxW = two ? 1500 : 780;   // fit width, but never wider than a comfortable reading measure
    return Math.min(W - pad * 2 - (two ? gap : 0), maxW) / (this.pw * (two ? 2 : 1));
  }
  layout({ anchor, keepCanvases } = {}) {
    if (!this.pw || !this.sc.clientWidth) return;
    // keep the old canvases (stretched by CSS) until the new ones are rendered: no blank flash
    const stale = new Map();
    if (keepCanvases) for (const el of $$(".page", this.pagesEl)) { const c = el.querySelector("canvas.pdf"); if (c) stale.set(+el.dataset.n, c); }
    const keep = this.st.page; this._lastW = this.sc.clientWidth;
    if (this.st.fit) this.st.scale = this.fitScale();
    const s = this.st.scale, w = this.pw * s, hgt = this.ph * s, gap = 16;
    const W = this.sc.clientWidth;
    this.rowsArr = this.rows();
    const maxRowW = Math.max(...this.rowsArr.map(r => r.length * w + (r.length - 1) * gap));
    const contW = Math.max(W, maxRowW + 32);
    this.pagesEl.style.width = contW + "px";
    this.gen++; this.rendered.clear(); this.pagesEl.innerHTML = ""; this.pos = {};
    const pagesMode = this.st.mode === "pages";
    this.el.classList.toggle("pages-mode", pagesMode);
    let y = 28;
    this.rowsArr.forEach((r, ri) => {
      const rowW = r.length * w + (r.length - 1) * gap; let x = (contW - rowW) / 2;
      if (this.st.layout === "two" && r.length === 1 && !(this.st.cover && r[0] === 1)) x = (contW - rowW) / 2;
      r.forEach((n, k) => {
        const el = h(`<div class="page" data-n="${n}">${stale.has(n) ? "" : `<div class="pg-skel"></div>`}</div>`);
        if (stale.has(n)) el.appendChild(stale.get(n));
        el.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${hgt}px`;
        this.pagesEl.appendChild(el); this.pos[n] = { x, y, w, h: hgt, row: ri, side: r.length === 2 ? (k === 0 ? "L" : "R") : "S" };
        x += w + gap;
      });
      y += hgt + gap;
    });
    this.pagesEl.style.height = y + 120 + "px";
    this.marginMode = (contW - (this.st.layout === "two" ? 2 * w + gap : w)) / 2 >= 250 ? "cards" : "markers";
    this.observe();
    if (pagesMode) this.showRowOnly(keep);
    else if (!anchor) this.goTo(keep, { push: false, instant: true });
    if (anchor && this.pos[anchor.n]) {   // keep the point under the cursor fixed
      const P = this.pos[anchor.n];
      this.sc.scrollLeft = P.x + anchor.fx * P.w - anchor.x;
      this.sc.scrollTop = P.y + anchor.fy * P.h - anchor.y;
      this.updatePage();
    }
  }
  observe() {
    this.io?.disconnect();
    this.io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) this.renderPage(+e.target.dataset.n); }), { root: this.sc, rootMargin: "700px 0px" });
    $$(".page", this.pagesEl).forEach(p => this.io.observe(p));
  }
  pageEl(n) { return this.pagesEl.querySelector(`.page[data-n="${n}"]`); }
  async renderPage(n) {
    if (this.rendered.has(n)) return this.rendered.get(n);
    if (!this.el.isConnected) return;
    const gen = this.gen;
    const job = (async () => {
      const el = this.pageEl(n); if (!el) return;
      const page = await this.doc.getPage(n); if (gen !== this.gen) return;
      const vp = page.getViewport({ scale: this.st.scale }); const dpr = Math.min(devicePixelRatio || 1, 2);
      const c = document.createElement("canvas"); c.className = "pdf"; c.width = vp.width * dpr; c.height = vp.height * dpr;
      await page.render({ canvasContext: c.getContext("2d"), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
      if (gen !== this.gen) return;
      el.innerHTML = ""; el.appendChild(c);
      el.appendChild(h(`<div class="hls"></div>`));
      const tl = h(`<div class="textLayer"></div>`); el.appendChild(tl);
      el.style.setProperty("--scale-factor", vp.scale);
      await new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp }).render();
      if (gen !== this.gen) return;
      const ink = document.createElement("canvas"); ink.className = "ink"; ink.width = vp.width * dpr; ink.height = vp.height * dpr; el.appendChild(ink);
      this.bindInk(ink, n);
      this.drawOverlays(n); this.drawInk(n);
    })();
    this.rendered.set(n, job); return job;
  }

  // ---------- overlays: highlights, comment glyphs, margin notes, bookmarks ----------
  hls(n) { return HIGHLIGHTS.filter(x => x.book === this.b.id && (n == null || x.page === n)); }
  drawOverlays(n) {
    const el = this.pageEl(n); if (!el || !el.querySelector(".textLayer")) return;
    $$(".mmark,.bm-rib", el).forEach(x => x.remove());
    $$(`.mnote[data-page="${n}"],.mline[data-page="${n}"]`, this.pagesEl).forEach(x => x.remove());
    const layer = $(".hls", el); layer.innerHTML = "";
    for (const hl of this.hls(n)) {
      const r = quoteRange(el, hl.quote); if (!r) continue;
      hl._rects = rangeRects(el, r);
      for (const q of hl._rects) layer.appendChild(h(`<div class="hl ${hl.color} ${hl._flash ? "flash" : ""}" style="left:${q.x}px;top:${q.y}px;width:${q.w}px;height:${q.h}px"></div>`));
      hl._flash = false;
    }
    // bookmark ribbon
    if ((BOOKMARKS[this.b.id] || []).includes(n)) el.appendChild(h(`<div class="bm-rib" style="position:absolute;z-index:6;right:22px;top:-2px;color:var(--accent)">${icon("bookmark", 22).replace('fill="none"', 'fill="currentColor"')}</div>`));
    // margin items (tutor notes, pinned notes, highlight comments): cards beside the page when the
    // margin is wide, small markers in the page's own white margin otherwise. Never over the text.
    const items = [
      ...MARGIN.filter(x => x.book === this.b.id && x.page === n).map(m => ({ ...m, kind: m.tutor ? "tutor" : "is-note" })),
      ...this.hls(n).filter(x => x.comment).map(x => ({ quote: x.quote, text: x.comment, kind: "is-comment", hl: x, page: n })),
    ];
    const P = this.pos[n];
    const placed = items.map(m => { const r = quoteRange(el, m.quote); const q = r && rangeRects(el, r)[0]; return q ? { m, q } : null; }).filter(Boolean).sort((a, b) => a.q.y - b.q.y);
    let lastBottom = -1e9, lastMark = -1e9;
    for (const { m, q } of placed) {
      const ic = { tutor: icon("sparkles", 12), "is-note": icon("square-pen", 12), "is-comment": icon("message-square-text", 12) }[m.kind];
      const head = { tutor: "Tutor", "is-note": "Note", "is-comment": "Comment" }[m.kind];
      if (this.marginMode === "cards" && P.side !== "L") {
        let top = P.y + q.y - 8; if (top < lastBottom + 8) top = lastBottom + 8;
        const card = h(`<div class="mnote ${m.kind}" data-page="${n}" style="left:${P.x + P.w + 28}px;top:${top}px">
          <div class="mn-h">${ic}${head}</div>${m.kind === "is-note" ? `<b>${esc(m.text)}</b>` : esc(m.text)}</div>`);
        card.onclick = () => this.marginClick(m);
        this.pagesEl.appendChild(card); lastBottom = top + card.offsetHeight;
        const lineY = P.y + q.y + q.h / 2;
        this.pagesEl.appendChild(h(`<div class="mline" data-page="${n}" style="left:${P.x + P.w * .93}px;top:${lineY}px;width:${P.w * .07 + 24}px"></div>`));
      } else {
        const x = P.side === "L" ? P.w * .045 - 11 : P.w * .955 - 11;
        let y = q.y + q.h / 2 - 11; if (y < lastMark + 26) y = lastMark + 26; lastMark = y;
        const mk = h(`<button class="mmark ${m.kind}" style="left:${x}px;top:${y}px" aria-label="${head}: ${esc(m.text)}">${ic}</button>`);
        mk.onclick = e => { e.stopPropagation(); this.markerPop(mk, m); };
        el.appendChild(mk);
      }
    }
  }
  markerPop(anchor, m) {
    closeMenu();
    if (m.hl) return this.openHlBox(m.hl);
    menu(anchor, [{ html: `<div class="mnote ${m.kind}" style="position:static;width:auto;box-shadow:none;padding:4px 6px"><div class="mn-h">${m.tutor ? icon("sparkles", 12) + "Tutor" : icon("square-pen", 12) + "Note"}</div>${m.tutor ? esc(m.text) : `<b>${esc(m.text)}</b>`}</div>` },
      ...(m.note ? [{ label: "Open note", icon: "square-pen", onClick: () => this.ctx.openNote(m.note) }] : [{ label: "Ask the tutor about it", icon: "sparkles", onClick: () => this.ctx.askTutor({ text: m.quote.replace(/^>>> /, ""), page: m.page, book: this.b.id }) }])],
      { align: "end", width: 240 });
  }
  marginClick(m) { if (m.hl) return this.openHlBox(m.hl); if (m.note) this.ctx.openNote(m.note); else this.ctx.askTutor({ text: m.quote.replace(/^>>> /, ""), page: m.page, book: this.b.id }); }
  redraw(n) { if (n) this.drawOverlays(n); else Object.keys(this.pos || {}).forEach(k => this.rendered.has(+k) && this.drawOverlays(+k)); }

  // ---------- navigation ----------
  currentPage() {
    if (this.st.mode === "pages") return this.st.page;
    const mid = this.sc.scrollTop + this.sc.clientHeight * .3;
    let best = 1;
    for (const r of this.rowsArr || []) { const p = this.pos[r[0]]; if (p.y <= mid) best = r[0]; else break; }
    return best;
  }
  goTo(n, { push = true, quote, instant, flash } = {}) {
    n = clamp(n, 1, this.b.pages);
    if (push) { this.st.back.push(this.currentPage()); this.renderPills(); }
    this.st.page = n;
    if (this.st.mode === "pages") this.showRowOnly(n);
    else if (this.pos?.[n]) {
      let y = this.pos[n].y - 16;
      if (quote) { y = this.pos[n].y + this.pos[n].h * .25 - this.sc.clientHeight * .25; }
      this.sc.scrollTo({ top: y, behavior: instant ? "auto" : "smooth" });
    }
    if (quote || flash) this.renderPage(n).then(() => {
      const hl = this.hls(n).find(x => x.quote === (quote || flash)); if (hl) { hl._flash = true; this.drawOverlays(n); }
      const el = this.pageEl(n); const r = el && quoteRange(el, quote || flash);
      if (r && quote) { const rr = r.getBoundingClientRect(); const target = this.sc.scrollTop + rr.top - this.sc.getBoundingClientRect().top - this.sc.clientHeight * .3; this.sc.scrollTo({ top: target, behavior: "smooth" }); setTimeout(() => this.ctx.avoid?.(r.getBoundingClientRect()), 450); }
    });
    this.updatePage();
  }
  back() { const p = this.st.back.pop(); if (p != null) this.goTo(p, { push: false }); this.renderPills(); this.renderChrome(); }
  showRowOnly(n) {
    const ri = this.rowsArr.findIndex(r => r.includes(n)); if (ri < 0) return;
    const H = this.sc.clientHeight;
    $$(".page,.mnote,.mline", this.pagesEl).forEach(p => p.style.visibility = "hidden");
    for (const m of this.rowsArr[ri]) { const el = this.pageEl(m); el.style.visibility = "visible"; this.renderPage(m); }
    $$(".mnote,.mline", this.pagesEl).forEach(x => { if (this.rowsArr[ri].includes(+x.dataset.page)) x.style.visibility = "visible"; });
    const p = this.pos[this.rowsArr[ri][0]];
    this.sc.scrollTop = Math.max(0, p.y - Math.max(16, (H - p.h) / 2));
    this.st.page = this.rowsArr[ri][0];
    this.updatePage();
  }
  step(d) {
    if (this.st.mode === "pages") { const ri = this.rowsArr.findIndex(r => r.includes(this.st.page)); const nr = this.rowsArr[clamp(ri + d, 0, this.rowsArr.length - 1)]; this.showRowOnly(nr[0]); this.flashPill(); }
    else { const ri = this.rowsArr.findIndex(r => r.includes(this.currentPage())); const nr = this.rowsArr[clamp(ri + d, 0, this.rowsArr.length - 1)]; this.goTo(nr[0], { push: false }); }
  }
  updatePage() {
    const n = this.currentPage(); this.st.page = n; this.b.last = n;
    const inp = $(".pagefield input", this.el);
    if (inp && document.activeElement !== inp) inp.value = this.label(n);
    const sm = $(".pagefield small", this.el); if (sm) sm.textContent = `${n} / ${this.b.pages}`;
    this.ctx.onPage?.(this.b, n);
  }
  flashPill() {
    const p = $(".scrollpill", this.el); const n = this.currentPage();
    p.textContent = `p. ${this.label(n)}  ·  ${n} / ${this.b.pages}  ·  ${Math.round(this.st.scale * 100)}%`;
    p.classList.add("on"); clearTimeout(this._pt); this._pt = setTimeout(() => p.classList.remove("on"), 900);
  }
  // ---------- smooth zoom ----------
  // During a gesture only a CSS transform is applied to the page layer (cheap, 60 fps), anchored at the
  // pointer. When the gesture settles, the layout is rebuilt at the new scale, the old canvases stay in place
  // (stretched) until pdf.js has re-rendered, and the scroll position is set so the same point of the same
  // page is under the pointer again. Steps (⌘±, View menu, fit) animate the same transform first.
  anchorAt(cx, cy) {
    const r = this.sc.getBoundingClientRect();
    const x = cx == null ? this.sc.clientWidth / 2 : cx - r.left, y = cy == null ? this.sc.clientHeight / 2 : cy - r.top;
    const X = this.sc.scrollLeft + x, Y = this.sc.scrollTop + y;
    let n = null;
    for (const r of this.rowsArr || []) { const p = this.pos[r[0]]; if (p.y > Y + 8) break; if (Y >= p.y - 8 && Y <= p.y + p.h + 8) { n = r.find(k => X <= this.pos[k].x + this.pos[k].w + 8) || r.at(-1); } }
    if (n == null) n = this.currentPage();
    const P = this.pos[n];
    return { x, y, X, Y, n, fx: (X - P.x) / P.w, fy: (Y - P.y) / P.h };
  }
  previewZoom(f, a, animate) {
    const g = this._g || (this._g = { a });
    g.f = clamp(this.st.scale * f, .4, 4) / this.st.scale;
    const L = this.pagesEl.style;
    L.transition = animate ? "transform .16s cubic-bezier(.2,.7,.3,1)" : "none";
    L.transformOrigin = `${g.a.X}px ${g.a.Y}px`;
    L.transform = `scale(${g.f})`;
    this.hideSel();
  }
  commitZoom() {
    const g = this._g; if (!g) return; this._g = null;
    const L = this.pagesEl.style; L.transition = "none"; L.transform = ""; L.transformOrigin = "";
    if (Math.abs(g.f - 1) < .002) return;
    if (g.fit) this.st.fit = g.fit; else { this.st.fit = null; this.st.scale *= g.f; }
    this.layout({ anchor: g.a, keepCanvases: true });
    this.flashPill(); this.renderChrome();
  }
  zoom(f, cx, cy) {      // a step: animate the transform, then commit
    const a = this._g?.a || this.anchorAt(cx, cy);
    this.previewZoom((this._g?.f || 1) * f, a, true);
    clearTimeout(this._zt); this._zt = setTimeout(() => this.commitZoom(), 180);
  }
  setFit(fit) {
    const old = this.st.scale; const keepFit = this.st.fit; this.st.fit = fit; const target = this.fitScale(); this.st.fit = keepFit;
    this.previewZoom(target / old, this.anchorAt(), true); this._g.fit = fit;
    clearTimeout(this._zt); this._zt = setTimeout(() => this.commitZoom(), 180);
  }
  gestureZoom(f, cx, cy) {   // live (pinch, ctrl/⌘+wheel): transform now, re-render ~150 ms after the last event
    const a = this._g?.a || this.anchorAt(cx, cy);
    this.previewZoom(f, a, false);
    clearTimeout(this._zt); this._zt = setTimeout(() => this.commitZoom(), 150);
  }
  setLayout(l) { this.st.layout = l; this.ctx.prefs.layout = l; this.layout(); this.renderChrome(); }
  setMode(m) { this.st.mode = m; this.ctx.prefs.mode = m; const p = this.currentPage(); this.layout(); this.goTo(p, { push: false, instant: true }); this.renderChrome(); }
  toggleBookmark() {
    const n = this.currentPage(); const arr = (BOOKMARKS[this.b.id] ||= []);
    const i = arr.indexOf(n); if (i >= 0) arr.splice(i, 1); else arr.push(n), arr.sort((a, b) => a - b);
    this.redraw(n); toast(i >= 0 ? `Removed bookmark on p. ${this.label(n)}` : `Bookmarked p. ${this.label(n)}`);
  }

  // ---------- chrome ----------
  buildChrome() { this.renderChrome(); }
  renderChrome() {
    const c = $(".rchrome", this.el); const ipad = keys.ipad();
    const n = this.currentPage();
    c.innerHTML = `
      <button class="iconbtn ${this.el.classList.contains("side-on") ? "on" : ""}" data-a="side" title="Contents and highlights (C)">${icon("list-tree")}</button>
      <button class="iconbtn" data-a="back" title="Back${this.st.back.length ? " to p. " + this.label(this.st.back.at(-1)) : ""}" ${this.st.back.length ? "" : "disabled"}>${icon("arrow-left")}</button>
      <span class="sep"></span>
      <button class="iconbtn" data-a="prev" title="Previous page">${icon("chevron-left")}</button>
      <label class="pagefield" title="Go to page (G)"><span>p.</span><input value="${esc(this.label(n))}" inputmode="numeric" aria-label="Page (printed number)"><small>${n} / ${this.b.pages}</small></label>
      <button class="iconbtn" data-a="next" title="Next page">${icon("chevron-right")}</button>
      <span class="sep"></span>
      <button class="tbtn" data-a="view" data-menu-anchor title="View (V)">${icon("book-open-text", 16)}View${icon("chevron-down", 14)}</button>
      ${ipad ? `<button class="iconbtn ${this.ctx.pencil() ? "on" : ""}" data-a="pencil" title="Pencil tools (P)">${icon("pen-line")}</button>` : ""}
      <span class="sep"></span>
      <button class="tbtn ${this.ctx.chatOpen() ? "on" : ""}" data-a="tutor" title="Tutor (T)">${icon("sparkles", 16)}Tutor</button>`;
    c.onclick = e => {
      const a = e.target.closest("[data-a]")?.dataset.a; if (!a) return;
      if (a === "side") this.toggleSide();
      if (a === "back") this.back();
      if (a === "prev") this.step(-1);
      if (a === "next") this.step(1);
      if (a === "view") this.viewMenu(e.target.closest("[data-a]"));
      if (a === "pencil") this.ctx.togglePencil();
      if (a === "tutor") this.ctx.toggleChat();
      this.keepChrome();
    };
    const inp = $("input", c);
    inp.onfocus = () => { inp.select(); this.keepChrome(true); };
    inp.onblur = () => this.keepChrome(false);
    inp.onkeydown = e => {
      if (e.key === "Enter") { const p = fromLabel(this.b, inp.value); if (p) this.goTo(p); inp.blur(); }
      if (e.key === "Escape") { inp.value = this.label(this.currentPage()); inp.blur(); }
      if (!(e.metaKey || e.ctrlKey || e.altKey)) e.stopPropagation();
    };
  }
  showChrome(ms = 2200) {
    this.el.classList.add("chrome-on"); clearTimeout(this._ct);
    if (ms) this._ct = setTimeout(() => this.hideChrome(), ms);
  }
  hideChrome() {
    if (this._pin || this.el.matches(".rchrome:hover *") || $(".rchrome", this.el).matches(":hover") || $(".rchrome", this.el).contains(document.activeElement) || document.querySelector(".menu.view-menu")) { this._ct = setTimeout(() => this.hideChrome(), 800); return; }
    this.el.classList.remove("chrome-on");
  }
  keepChrome(pin) { if (pin !== undefined) this._pin = pin; this.showChrome(); }
  focusPage() { this.showChrome(0); const i = $(".pagefield input", this.el); i.focus(); i.select(); }
  viewMenu(anchor) {
    anchor = anchor || $('[data-a="view"]', this.el); this.showChrome(3000);
    const st = this.st, bms = BOOKMARKS[this.b.id] || [], n = this.currentPage(), marked = bms.includes(n);
    const seg = (name, opts, cur) => `<div class="seg full" data-seg="${name}">${opts.map(([v, l]) => `<button data-v="${v}" class="${cur === v ? "on" : ""}">${l}</button>`).join("")}</div>`;
    const el = menu(anchor, [
      { html: `<div class="vm">
        <div class="vm-r"><span>Zoom</span><div class="vm-zoom"><button class="iconbtn" data-z="out" title="Zoom out (${keys.cmd()}−)">${icon("minus", 16)}</button><b>${Math.round(st.scale * (this._g?.f || 1) * 100)}%</b><button class="iconbtn" data-z="in" title="Zoom in (${keys.cmd()}+)">${icon("plus", 16)}</button></div></div>
        <div class="vm-r"><span>Fit</span>${seg("fit", [["width", "Width"], ["page", "Page"]], st.fit)}</div>
        <div class="vm-r"><span>Layout</span>${seg("layout", [["single", "Single"], ["two", "Two-up"]], st.layout)}</div>
        ${st.layout === "two" ? `<label class="vm-check"><input type="checkbox" ${st.cover ? "checked" : ""} data-cover> Cover page alone</label>` : ""}
        <div class="vm-r"><span>Turn</span>${seg("mode", [["scroll", "Scroll"], ["pages", "Pages"]], st.mode)}</div>
      </div>` , onMount: c => {
          c.onclick = e => {
            const z = e.target.closest("[data-z]"); if (z) { this.zoom(z.dataset.z === "in" ? 1.15 : 1 / 1.15); this.viewMenu(anchor); return; }
            const s = e.target.closest("[data-seg] button"); if (s) { const k = s.parentElement.dataset.seg, v = s.dataset.v; if (k === "fit") this.setFit(v); if (k === "layout") this.setLayout(v); if (k === "mode") this.setMode(v); this.viewMenu(anchor); }
          };
          const cv = $("[data-cover]", c); if (cv) cv.onchange = () => { this.st.cover = cv.checked; this.layout(); };
        } },
      "-",
      { label: marked ? "Remove bookmark" : "Bookmark this page", icon: "bookmark", hint: "B", onClick: () => this.toggleBookmark() },
      ...(bms.length ? [{ html: `<div class="vm-bms">${bms.map(p => `<button class="chip" data-p="${p}">${icon("bookmark", 12)}p. ${esc(this.label(p))}</button>`).join("")}</div>`, onMount: c => c.onclick = e => { const b = e.target.closest("[data-p]"); if (b) { closeMenu(); this.goTo(+b.dataset.p); } } }] : []),
      "-",
      { label: "Full screen", icon: "maximize", hint: "F", onClick: () => this.ctx.toggleFullscreen() },
    ], { cls: "view-menu", width: 300, align: "center" });
    return el;
  }
  toggleSide(tab) {
    const on = tab ? true : !this.el.classList.contains("side-on");
    if (tab) this.st.side = tab;
    this.el.classList.toggle("side-on", on); if (on) this.renderSide(); this.renderChrome();
  }
  async renderSide() {
    const s = $(".side", this.el);
    s.innerHTML = `<div class="side-h"><div class="seg"><button data-t="toc" class="${this.st.side === "toc" ? "on" : ""}">Contents</button><button data-t="hl" class="${this.st.side === "hl" ? "on" : ""}">Highlights</button></div><span style="flex:1"></span><button class="iconbtn" data-x title="Close (Esc)">${icon("x")}</button></div><div class="side-b"></div>`;
    s.querySelector(".side-h").onclick = e => { const t = e.target.closest("[data-t]"); if (t) { this.st.side = t.dataset.t; this.renderSide(); } if (e.target.closest("[data-x]")) this.toggleSide(); };
    const body = $(".side-b", s);
    if (this.st.side === "toc") {
      const toc = await getToc(this.b); const cur = this.currentPage();
      const curIdx = toc.reduce((acc, t, i) => (t.page <= cur ? i : acc), -1);
      body.innerHTML = `<div class="toc">${toc.map((t, i) => `<a class="l${t.level} ${i === curIdx ? "cur" : ""}" data-p="${t.page}"><span>${esc(t.title)}</span><small>${esc(this.label(t.page))}</small></a>`).join("")}</div>`;
      body.onclick = e => { const a = e.target.closest("[data-p]"); if (a) { this.goTo(+a.dataset.p); if (this.sc.clientWidth < 760) this.toggleSide(); } };
      body.querySelector(".cur")?.scrollIntoView({ block: "center" });
    } else {
      const mine = this.hls().filter(x => !x.tutor), tut = this.hls().filter(x => x.tutor);
      const row = x => `<div class="hlitem" draggable="true" title="Drag onto a map to make a linked box" data-p="${x.page}" data-q="${esc(x.quote)}"><div class="hp">p. ${esc(this.label(x.page))}</div><div class="quote ${x.color}">${esc(x.quote)}</div>${x.comment ? `<div class="hc">${icon("message-square-text", 14)}${esc(x.comment)}</div>` : ""}</div>`;
      body.innerHTML = `${mine.map(row).join("")}
        ${tut.length ? `<div class="hist-g" style="display:flex;align-items:center">From the tutor<span style="flex:1"></span><button class="btn" data-clear style="height:26px;font-size:12px">Clear tutor marks</button></div>${tut.map(row).join("")}` : ""}`;
      body.onclick = e => {
        if (e.target.closest("[data-clear]")) { for (let i = HIGHLIGHTS.length - 1; i >= 0; i--) if (HIGHLIGHTS[i].tutor && HIGHLIGHTS[i].book === this.b.id) HIGHLIGHTS.splice(i, 1); this.redraw(); this.renderSide(); toast("Cleared tutor marks", { action: "Undo", onAction: () => toast("Undo is simulated in this prototype") }); return; }
        const r = e.target.closest("[data-p]"); if (r) this.goTo(+r.dataset.p, { quote: r.dataset.q });
      };
    }
  }

  // ---------- pills: back + walkthrough step ----------
  renderPills() {
    const box = $(".pills", this.el); if (!box) return;
    const w = this.ctx.walk?.();
    let html = "";
    if (w && w.book === this.b.id) html += `<div class="pill walk"><div class="step-t"><b>Step ${w.step} of ${w.total}</b><span>${esc(w.title)}</span></div>
      <button class="pbtn round" data-a="wprev" title="Previous step" ${w.step <= 1 ? "disabled style='opacity:.35'" : ""}>${icon("chevron-left", 16)}</button>
      <button class="pbtn round dark" data-a="wnext" title="Next step">${icon("chevron-right", 16)}</button>
      <button class="pbtn round" data-a="wend" title="End walkthrough">${icon("x", 16)}</button></div>`;
    if (this.st.back.length && !this._backHidden) html += `<div class="pill"><button class="pbtn" data-a="back">${icon("chevron-left", 16)}Back to p. ${esc(this.label(this.st.back.at(-1)))}</button><button class="pbtn round" data-a="bx" title="Dismiss">${icon("x", 14)}</button></div>`;
    box.innerHTML = html;
    box.onclick = e => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "back") this.back();
      if (a === "bx") { this._backHidden = true; this.renderPills(); }
      if (a === "wnext") this.ctx.walkStep(1);
      if (a === "wprev") this.ctx.walkStep(-1);
      if (a === "wend") this.ctx.walkEnd();
    };
    this._backHidden = false;
    this.renderChrome?.();
  }

  // ---------- selection + highlight box ----------
  bind() {
    let raf;
    this.sc.addEventListener("scroll", () => {
      cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { this.updatePage(); if (this.st.mode === "scroll" && this._userScroll) this.flashPill(); });
      this.hideSel();
    }, { passive: true });
    const hot = $(".hot-edge", this.el);
    this.el.addEventListener("pointermove", e => {
      if (e.pointerType !== "mouse") return;
      const top = this.el.getBoundingClientRect().top;
      if (e.clientY - top < 60) this.showChrome(1800);
    });
    hot.addEventListener("pointerenter", e => { if (e.pointerType === "mouse") this.showChrome(1800); });
    let down = null;
    for (const ev of ["wheel", "touchmove", "keydown"]) this.sc.addEventListener(ev, () => { this._userScroll = true; }, { passive: true });
    this.sc.addEventListener("pointerdown", () => { this._userScroll = true; });
    this.pagesEl.addEventListener("pointerdown", e => { down = { x: e.clientX, y: e.clientY, t: Date.now(), type: e.pointerType }; this.el.classList.add("selecting"); });
    // drag a text selection (or a row in Highlights) onto a map: it becomes a linked box
    this.el.addEventListener("dragstart", e => {
      const row = e.target.closest?.(".hlitem");
      if (row) { e.dataTransfer.setData("application/x-lh-passage", JSON.stringify({ book: this.b.id, page: +row.dataset.p, quote: row.dataset.q })); e.dataTransfer.setData("text/plain", row.dataset.q); return; }
      const sel = getSelection(); const text = sel.toString().replace(/\s+/g, " ").trim(); if (!text) return;
      const pg = (sel.anchorNode?.parentElement || sel.anchorNode)?.closest?.(".page"); if (!pg) return;
      e.dataTransfer.setData("application/x-lh-passage", JSON.stringify({ book: this.b.id, page: +pg.dataset.n, quote: text }));
      this.hideSel();
    });
    this.pagesEl.addEventListener("pointerup", e => {
      this.el.classList.remove("selecting");
      setTimeout(() => {
        const sel = getSelection();
        if (sel && !sel.isCollapsed && this.el.contains(sel.anchorNode)) { this.showSel(); return; }
        if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
        // click on a highlight?
        const pg = e.target.closest(".page");
        if (pg && !this.el.classList.contains("inking")) {
          const n = +pg.dataset.n, pr = pg.getBoundingClientRect(), x = e.clientX - pr.left, y = e.clientY - pr.top;
          const hit = this.hls(n).find(hl => (hl._rects || []).some(r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h));
          if (hit) { this.openHlBox(hit); return; }
        }
        if (down.type === "touch") { if (this.el.classList.contains("chrome-on")) this.hideChrome(); else this.showChrome(4000); }
        if (this.st.mode === "pages" && down.type !== "touch") {
          const r = this.sc.getBoundingClientRect(); const fx = (e.clientX - r.left) / r.width;
          if (fx < .18) this.step(-1); else if (fx > .82) this.step(1);
        }
      }, 10);
    });
    // swipe in pages mode
    let sx = null;
    this.sc.addEventListener("touchstart", e => { sx = e.touches[0].clientX; }, { passive: true });
    this.sc.addEventListener("touchend", e => { if (sx == null || this.st.mode !== "pages") return; const dx = e.changedTouches[0].clientX - sx; if (Math.abs(dx) > 60) this.step(dx < 0 ? 1 : -1); sx = null; });
    // pinch / ctrl-wheel zoom
    this.sc.addEventListener("wheel", e => {
      if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault();
      const d = clamp(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, -60, 60);
      this.gestureZoom((this._g?.f || 1) * Math.exp(-d * .006), e.clientX, e.clientY);
    }, { passive: false });
    // two-finger pinch on touch screens
    let pinch = null;
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    this.sc.addEventListener("touchstart", e => { if (e.touches.length === 2) { pinch = { d0: dist(e.touches), f0: this._g?.f || 1, cx: (e.touches[0].clientX + e.touches[1].clientX) / 2, cy: (e.touches[0].clientY + e.touches[1].clientY) / 2 }; } }, { passive: true });
    this.sc.addEventListener("touchmove", e => { if (pinch && e.touches.length === 2) { e.preventDefault(); this.gestureZoom(pinch.f0 * dist(e.touches) / pinch.d0, pinch.cx, pinch.cy); } }, { passive: false });
    this.sc.addEventListener("touchend", e => { if (e.touches.length < 2) pinch = null; });
    // Safari trackpad pinch sends gesture events instead of ctrl+wheel
    let gs = null;
    this.sc.addEventListener("gesturestart", e => { e.preventDefault(); gs = { f0: this._g?.f || 1 }; });
    this.sc.addEventListener("gesturechange", e => { if (!gs) return; e.preventDefault(); this.gestureZoom(gs.f0 * e.scale, e.clientX, e.clientY); });
    this.sc.addEventListener("gestureend", e => { e.preventDefault(); gs = null; });
    new ResizeObserver(() => { clearTimeout(this._rz); this._rz = setTimeout(() => { if (this.el.isConnected && this.sc.clientWidth && Math.abs((this._lastW || 0) - this.sc.clientWidth) > 4) { this._lastW = this.sc.clientWidth; this.layout(); } }, 120); }).observe(this.sc);
  }
  showSel() {
    const sel = getSelection(); const range = sel.getRangeAt(0); const text = sel.toString().replace(/\s+/g, " ").trim(); if (!text) return;
    const pg = (sel.anchorNode.parentElement || sel.anchorNode).closest(".page"); if (!pg) return;
    const n = +pg.dataset.n; const rr = range.getBoundingClientRect();
    this.hideSel(); this.lastSel = { page: n, text, book: this.b.id };
    // compact: inline colour dots, icon buttons with tooltips, one short label on the primary action
    const m = h(`<div class="selmenu" role="toolbar" aria-label="Selection">
      ${COLORS.map(c => `<button class="dotbtn" data-c="${c}" title="Highlight (${c})"><span class="dot ${c}"></span></button>`).join("")}
      <span class="sep"></span>
      <button class="sb" data-a="comment" title="Comment">${icon("message-square-text", 16)}</button>
      <button class="sb" data-a="note" title="New note">${icon("square-pen", 16)}</button>
      <button class="sb" data-a="copy" title="Copy">${icon("copy", 16)}</button>
      <span class="sep"></span>
      <button class="sb primary" data-a="ask" title="Ask the tutor about this">${icon("sparkles", 15)}Ask</button></div>`);
    document.body.appendChild(m);
    place(m, { left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom, width: rr.width, height: rr.height }, { side: "top", align: "center", gap: 8 });
    this._sel = m;
    m.onpointerdown = e => e.preventDefault();
    m.onclick = e => {
      const c = e.target.closest("[data-c]")?.dataset.c, a = e.target.closest("[data-a]")?.dataset.a;
      const add = color => { const hl = { id: "h" + Date.now(), book: this.b.id, page: n, quote: text, color, comment: "" }; HIGHLIGHTS.push(hl); this.drawOverlays(n); return hl; };
      if (c) add(c);
      if (a === "comment") { const hl = add("yellow"); setTimeout(() => this.openHlBox(hl, true), 0); }
      if (a === "note") this.ctx.newNote({ text, page: n, book: this.b.id });
      if (a === "ask") this.ctx.askTutor({ text, page: n, book: this.b.id });
      if (a === "copy") { navigator.clipboard?.writeText(text); toast("Copied"); }
      sel.removeAllRanges(); this.hideSel();
    };
  }
  hideSel() { this._sel?.remove(); this._sel = null; }
  openHlBox(hl, focus) {
    $$(".hlbox").forEach(x => x.remove());
    const el = this.pageEl(hl.page); const pr = el.getBoundingClientRect();
    const rects = hl._rects || []; const last = rects.at(-1) || { x: 0, y: 0, w: 0, h: 0 };
    const showC = focus || !!hl.comment;
    const box = h(`<div class="hlbox" role="dialog" aria-label="Highlight">
      <div class="hlrow">
        ${COLORS.map(c => `<button class="dotbtn ${hl.color === c ? "on" : ""}" data-c="${c}" title="${c}"><span class="dot ${c}"></span></button>`).join("")}
        <span class="sep"></span>
        <button class="sb ${showC ? "on" : ""}" data-a="comment" title="Comment">${icon("message-square-text", 16)}</button>
        <button class="sb" data-a="note" title="New note">${icon("square-pen", 16)}</button>
        <button class="sb" data-a="drag" draggable="true" title="Drag onto a map to make a linked box">${icon("grip-vertical", 16)}</button>
        <button class="sb danger" data-a="del" title="Delete highlight">${icon("trash-2", 16)}</button>
        <span class="sep"></span>
        <button class="sb primary" data-a="ask" title="Ask the tutor about this">${icon("sparkles", 15)}Ask</button>
      </div>
      <textarea class="hlc" rows="1" placeholder="Add a comment" ${showC ? "" : "hidden"}>${esc(hl.comment || "")}</textarea></div>`);
    document.body.appendChild(box);
    place(box, { left: pr.left + last.x, right: pr.left + last.x + last.w, top: pr.top + last.y, bottom: pr.top + last.y + last.h, width: last.w, height: last.h }, { align: "center", gap: 6 });
    const ta = $("textarea", box);
    const grow = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
    if (showC) requestAnimationFrame(grow);
    if (focus) ta.focus();
    ta.oninput = grow;
    const save = () => { hl.comment = ta.value.trim(); this.drawOverlays(hl.page); };
    $('[data-a="drag"]', box).addEventListener("dragstart", e => { e.dataTransfer.setData("application/x-lh-passage", JSON.stringify({ book: this.b.id, page: hl.page, quote: hl.quote })); e.dataTransfer.setData("text/plain", hl.quote); });
    box.onclick = e => {
      const c = e.target.closest("[data-c]")?.dataset.c; if (c) { hl.color = c; $$(".dotbtn", box).forEach(b => b.classList.toggle("on", b.dataset.c === c)); this.drawOverlays(hl.page); }
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "comment") { ta.hidden = !ta.hidden; e.target.closest("[data-a]").classList.toggle("on", !ta.hidden); if (!ta.hidden) { grow(); ta.focus(); } }
      if (a === "note") { close(); this.ctx.newNote({ text: hl.quote, page: hl.page, book: this.b.id }); }
      if (a === "ask") { close(); this.ctx.askTutor({ text: hl.quote, page: hl.page, book: this.b.id }); }
      if (a === "del") { const i = HIGHLIGHTS.indexOf(hl); HIGHLIGHTS.splice(i, 1); box.remove(); this.drawOverlays(hl.page); toast("Highlight deleted", { action: "Undo", onAction: () => { HIGHLIGHTS.splice(i, 0, hl); this.drawOverlays(hl.page); } }); }
    };
    const close = () => { save(); box.remove(); document.removeEventListener("pointerdown", outside, true); };
    const outside = e => { if (!box.contains(e.target)) close(); };
    setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
    ta.onkeydown = e => { if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); close(); } if (!(e.metaKey || e.ctrlKey || e.altKey)) e.stopPropagation(); };
  }

  // ---------- tutor marks from the chat ----------
  tutorMark(page, quote) {
    if (!this.hls(page).some(x => x.quote === quote)) HIGHLIGHTS.push({ id: "t" + Date.now(), book: this.b.id, page, quote, color: "tutor", tutor: true });
    this.goTo(page, { push: true, quote });
  }

  // ---------- Pencil ink ----------
  setInking(on) { this.el.classList.toggle("inking", on && !["select"].includes(this.tool)); this.el.classList.toggle("pencil-on", on); this.renderPencil(); }
  renderPencil() {
    $$(".pencil-bar,.undo-cap", this.el).forEach(x => x.remove());
    if (!this.ctx.pencil()) return;
    const tools = [["pen", "pen", "Pen"], ["highlighter", "highlighter", "Highlighter"], ["eraser", "eraser", "Eraser"], ["lasso", "lasso", "Lasso"], ["select", "text-cursor", "Select text"]];
    const bar = h(`<div class="pencil-bar"><div class="ptools" role="toolbar" aria-label="Pencil tools">
      ${tools.map(([id, ic, l]) => `<button class="iconbtn ${this.tool === id ? "on" : ""}" data-t="${id}" title="${l}">${icon(ic, 20)}</button>`).join("")}
      <span class="sep"></span>
      ${Object.entries(INK).map(([k, v]) => `<button class="cbtn ${this.inkColor === k ? "on" : ""}" data-col="${k}" title="${k}"><i style="background:${v}"></i></button>`).join("")}
      <span class="sep"></span>
      <button class="iconbtn" data-t="done" title="Done (P)">${icon("check", 20)}</button>
    </div>${this.optsHtml()}</div>`);
    const undo = h(`<div class="undo-cap"><button class="iconbtn" data-u="undo" title="Undo (${keys.cmd()}Z)" ${this.undo.length ? "" : "disabled"}>${icon("undo-2", 20)}</button><button class="iconbtn" data-u="redo" title="Redo" ${this.redo.length ? "" : "disabled"}>${icon("redo-2", 20)}</button></div>`);
    this.el.append(bar, undo);
    bar.onclick = e => {
      const t = e.target.closest("[data-t]")?.dataset.t, col = e.target.closest("[data-col]")?.dataset.col;
      if (t === "done") return this.ctx.togglePencil();
      if (t) this.setTool(t);
      if (col) { this.inkColor = col; if (["eraser", "lasso", "select"].includes(this.tool)) this.tool = "pen"; this.setInking(true); }
      const w = e.target.closest("[data-w]"); if (w) { this.inkW[this.tool] = +w.dataset.w; this.renderPencil(); }
      const o = e.target.closest("[data-o]"); if (o) { this.opt = { ...(this.opt || {}), [this.tool]: o.dataset.o }; this.renderPencil(); }
    };
    undo.onclick = e => { const u = e.target.closest("[data-u]")?.dataset.u; if (u === "undo") this.undoInk(); if (u === "redo") this.redoInk(); };
  }
  optsHtml() {
    const t = this.tool, o = (this.opt || {})[t];
    if (t === "pen" || t === "highlighter") {
      const ws = t === "pen" ? [1.2, 2, 3.5] : [8, 14, 22];
      return `<div class="popts">${ws.map(w => `<button class="w ${this.inkW[t] === w ? "on" : ""}" data-w="${w}" title="${w}"><i style="width:${t === "pen" ? w * 3 + 3 : 18}px;height:${t === "pen" ? w * 3 + 3 : w * .6 + 3}px;background:${t === "highlighter" ? "#fde047" : INK[this.inkColor]}"></i></button>`).join("")}
        <span class="sep" style="width:1px;height:20px;background:var(--line);margin:0 4px"></span><div class="seg">${(t === "pen" ? [["fine", "Fine"], ["ball", "Ballpoint"]] : [["free", "Freehand"], ["straight", "Straight"]]).map(([v, l], i) => `<button data-o="${v}" class="${(o || (i ? "" : v)) === v ? "on" : ""}">${l}</button>`).join("")}</div></div>`;
    }
    if (t === "eraser") return `<div class="popts"><div class="seg">${[["stroke", "Whole stroke"], ["part", "Partial"], ["hl", "Highlighter only"]].map(([v, l], i) => `<button data-o="${v}" class="${(o || "stroke") === v ? "on" : ""}">${l}</button>`).join("")}</div></div>`;
    if (t === "lasso") return `<div class="popts"><div class="seg">${[["free", "Freeform"], ["rect", "Rectangle"]].map(([v, l]) => `<button data-o="${v}" class="${(o || "free") === v ? "on" : ""}">${l}</button>`).join("")}</div><span class="lbl">Circle ink to move or ask</span></div>`;
    return `<div class="popts"><span class="lbl">${icon("text-cursor", 16)} Drag over text to select it. Finger and trackpad select too.</span></div>`;
  }
  setTool(t) { if (t !== this.tool) this.prevTool = this.tool; this.tool = t; this.setInking(true); }
  doubleTap() { this.setTool(this.tool === "eraser" ? this.prevTool || "pen" : "eraser"); toast(`Pencil double-tap · ${this.tool === "eraser" ? "Eraser" : "back to " + this.tool}`); }
  squeeze(x, y) {
    $$(".squeeze").forEach(s => s.remove());
    const s = h(`<div class="squeeze">${[["pen", "pen"], ["highlighter", "highlighter"], ["eraser", "eraser"], ["lasso", "lasso"], ["select", "text-cursor"]].map(([t, ic]) => `<button class="iconbtn ${this.tool === t ? "on" : ""}" data-t="${t}">${icon(ic, 20)}</button>`).join("")}</div>`);
    document.body.appendChild(s); s.style.left = clamp(x - 130, 8, innerWidth - 280) + "px"; s.style.top = clamp(y - 70, 8, innerHeight - 70) + "px";
    s.onclick = e => { const t = e.target.closest("[data-t]")?.dataset.t; if (t) this.setTool(t); s.remove(); };
    setTimeout(() => document.addEventListener("pointerdown", function f(e) { if (!s.contains(e.target)) { s.remove(); document.removeEventListener("pointerdown", f, true); } }, true), 0);
  }
  bindInk(cv, n) {
    let cur = null, lasso = null;
    const pt = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
    cv.addEventListener("pointerdown", e => {
      if (e.pointerType === "touch" && keys.ipad()) return;   // finger scrolls; Pencil (or mouse) draws
      this._lastPt = [e.clientX, e.clientY];
      cv.setPointerCapture(e.pointerId); e.preventDefault();
      if (this.tool === "eraser") { cur = { erase: true, removed: [] }; this.eraseAt(n, pt(e), cur); return; }
      if (this.tool === "lasso") { lasso = [pt(e)]; return; }
      cur = { tool: this.tool, color: this.tool === "highlighter" ? "#facc15" : INK[this.inkColor], w: this.inkW[this.tool], pts: [pt(e)] };
      (this.ink[n] ||= []).push(cur);
    });
    cv.addEventListener("pointermove", e => {
      if (lasso) { lasso.push(pt(e)); this.drawInk(n, lasso); return; }
      if (!cur) return;
      if (cur.erase) return this.eraseAt(n, pt(e), cur);
      if (cur.tool === "highlighter" && (this.opt || {}).highlighter === "straight") cur.pts = [cur.pts[0], pt(e)]; else cur.pts.push(pt(e));
      this.drawInk(n);
    });
    const end = () => {
      if (lasso) { this.lassoSelect(n, lasso); lasso = null; return; }
      if (!cur) return;
      if (cur.erase) { if (cur.removed.length) { this.undo.push({ type: "erase", n, strokes: cur.removed }); this.redo = []; } }
      else { this.undo.push({ type: "add", n, stroke: cur }); this.redo = []; }
      cur = null; this.renderPencil();
    };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  }
  eraseAt(n, [x, y], cur) {
    const arr = this.ink[n] || []; const r = .012;
    for (let i = arr.length - 1; i >= 0; i--) {
      if ((this.opt || {}).eraser === "hl" && arr[i].tool !== "highlighter") continue;
      if (arr[i].pts.some(([a, b]) => Math.hypot(a - x, (b - y) * this.ph / this.pw) < r)) cur.removed.push(arr.splice(i, 1)[0]);
    }
    this.drawInk(n);
  }
  lassoSelect(n, poly) {
    const inside = ([x, y]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
    const sel = (this.ink[n] || []).filter(s => s.pts.some(inside));
    (this.ink[n] || []).forEach(s => s.sel = sel.includes(s));
    this.drawInk(n);
    if (!sel.length) return;
    const r = this.pageEl(n).getBoundingClientRect(); const ys = sel.flatMap(s => s.pts.map(p => p[1])), xs = sel.flatMap(s => s.pts.map(p => p[0]));
    const box = { left: r.left + Math.min(...xs) * r.width, right: r.left + Math.max(...xs) * r.width, top: r.top + Math.min(...ys) * r.height, bottom: r.top + Math.max(...ys) * r.height }; box.width = box.right - box.left; box.height = box.bottom - box.top;
    menu(box, [
      { label: "Ask tutor about this", icon: "sparkles", onClick: () => this.ctx.askTutor({ text: `[ink selection on p. ${this.label(n)}]`, page: n, book: this.b.id }) },
      { label: "Delete", icon: "trash-2", danger: true, onClick: () => { this.ink[n] = this.ink[n].filter(s => !s.sel); this.undo.push({ type: "erase", n, strokes: sel }); this.drawInk(n); this.renderPencil(); } },
    ], { align: "center", side: "top", onClose: () => { sel.forEach(s => s.sel = false); this.drawInk(n); } });
  }
  undoInk() { const op = this.undo.pop(); if (!op) return; if (op.type === "add") this.ink[op.n] = this.ink[op.n].filter(s => s !== op.stroke); else (this.ink[op.n] ||= []).push(...op.strokes); this.redo.push(op); this.drawInk(op.n); this.renderPencil(); }
  redoInk() { const op = this.redo.pop(); if (!op) return; if (op.type === "add") (this.ink[op.n] ||= []).push(op.stroke); else this.ink[op.n] = this.ink[op.n].filter(s => !op.strokes.includes(s)); this.undo.push(op); this.drawInk(op.n); this.renderPencil(); }
  drawInk(n, lasso) {
    const el = this.pageEl(n); const cv = el?.querySelector("canvas.ink"); if (!cv) return;
    const g = cv.getContext("2d"), W = cv.width, H = cv.height, k = W / (this.pw);
    g.clearRect(0, 0, W, H);
    for (const s of this.ink[n] || []) {
      g.save(); g.lineCap = s.tool === "highlighter" ? "butt" : "round"; g.lineJoin = "round";
      g.strokeStyle = s.color; g.globalAlpha = s.tool === "highlighter" ? .35 : 1; g.lineWidth = s.w * k * this.st.scale / this.st.scale;
      if (s.sel) { g.shadowColor = accent().a; g.shadowBlur = 8; }
      g.beginPath(); s.pts.forEach(([x, y], i) => i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H)); g.stroke(); g.restore();
    }
    if (lasso) { g.save(); g.setLineDash([6, 5]); const A = accent(); g.strokeStyle = A.a; g.lineWidth = 1.5 * (devicePixelRatio || 1); g.fillStyle = hexA(A.a, .06); g.beginPath(); lasso.forEach(([x, y], i) => i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H)); g.closePath(); g.fill(); g.stroke(); g.restore(); }
  }

  onHide() { this._st = this.sc.scrollTop; this._kp = this.currentPage(); this.hideSel(); }
  onShow() {
    requestAnimationFrame(() => {
      if (!this.pw) return;
      if (Math.abs((this._lastW || 0) - this.sc.clientWidth) > 4) { this.st.page = this._kp || this.st.page; this.layout(); }
      else if (this._st != null) { if (this.st.mode === "pages") this.showRowOnly(this._kp); else this.sc.scrollTop = this._st; }
      this.renderChrome(); this.renderPencil(); this.renderPills();
      this.redraw();
    });
  }
}
