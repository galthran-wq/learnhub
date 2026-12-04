// learnhub canvas page renderer (spike S6). One renderer for the iPad web layer and the PC viewer, so
// both lay out text, math, images, SVG and snippets with the same engine rules. Plain JS, no build step.
//
// Coordinates: 1 CSS px = 1 pt of the canvas page (top-left origin). Element boxes come straight from
// canvas.json; z-order is array order (later = on top). The ink layer (if any) is drawn above everything.
//
//   LHCanvas.render(rootEl, doc, {assetBase, snippetURL(anchor, el), inkURL}) -> Promise<measure>
//   LHCanvas.update(doc)                 re-render, reusing unchanged element nodes
//   LHCanvas.setRect(id, x, y, w, h)     move/resize one element (iPad live drag)
//   LHCanvas.setScale(k)                 paint at k x (iPad: sharp text at zoom; layout unchanged)
//   LHCanvas.measure()                   element boxes + text content heights, in page pt
"use strict";

(function () {
  const S = { root: null, page: null, ink: null, doc: null, opts: {}, scale: 1, nodes: new Map() };
  const GEOM = new Set(["x", "y", "w", "h"]);

  function contentKey(el) {
    const o = {};
    for (const k of Object.keys(el).sort()) if (!GEOM.has(k)) o[k] = el[k];
    return JSON.stringify(o);
  }

  function place(node, el, z) {
    node.style.left = el.x + "px";
    node.style.top = el.y + "px";
    node.style.width = el.w + "px";
    node.style.height = el.h + "px";
    node.style.zIndex = String(z);
  }

  function makeImg(src) {
    const img = document.createElement("img");
    img.draggable = false;
    img.alt = "";
    img.src = src;
    return img;
  }

  function build(el) {
    const node = document.createElement("div");
    node.className = "lh-el lh-" + el.type;
    node.dataset.id = el.id;
    const base = S.opts.assetBase || "";
    switch (el.type) {
      case "text": {
        const inner = document.createElement("div");
        inner.className = "lh-text-inner" + (el.font === "system" ? " lh-font-system" : "");
        inner.innerHTML = window.lhMarkdown.render(el.md);
        node.appendChild(inner);
        break;
      }
      case "image":
      case "svg":
        // SVG goes through <img>: scripts and external loads inside AI-written SVG never run.
        node.appendChild(makeImg(base + el.src));
        break;
      case "snippet": {
        const img = makeImg("");
        node.appendChild(img);
        Promise.resolve(S.opts.snippetURL ? S.opts.snippetURL(el.anchor, el) : "").then((u) => { img.src = u || ""; });
        node.title = `${el.anchor?.source} p.${el.anchor?.page}`;
        break;
      }
      default:
        node.classList.add("lh-unknown");
        node.textContent = `unsupported element: ${el.type}`;
    }
    node._key = contentKey(el);
    return node;
  }

  function sync() {
    const { doc, page } = S;
    page.style.width = doc.size.w + "px";
    page.style.height = doc.size.h + "px";
    const seen = new Set();
    doc.elements.forEach((el, i) => {
      seen.add(el.id);
      let node = S.nodes.get(el.id);
      const key = contentKey(el);
      if (!node || node._key !== key) {
        const fresh = build(el);
        if (node) node.replaceWith(fresh); else page.insertBefore(fresh, S.ink);
        node = fresh;
        S.nodes.set(el.id, node);
      }
      place(node, el, i + 1);
    });
    for (const [id, node] of S.nodes) if (!seen.has(id)) { node.remove(); S.nodes.delete(id); }
    // Keep DOM order = z-order too (helps hit-testing and accessibility order).
    doc.elements.forEach((el) => page.insertBefore(S.nodes.get(el.id), S.ink));
  }

  async function settled() {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const imgs = [...S.page.querySelectorAll("img")];
    // Snippet URLs may arrive asynchronously; wait briefly for them to be set.
    for (let i = 0; i < 50 && imgs.some((im) => !im.getAttribute("src")); i++) await new Promise((r) => setTimeout(r, 20));
    await Promise.all(imgs.map((im) => (im.complete && im.naturalWidth ? Promise.resolve() : im.decode().catch(() => {}))));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    markOverflow();
  }

  function markOverflow() {
    for (const node of S.nodes.values()) {
      const inner = node.querySelector(".lh-text-inner");
      if (!inner) continue;
      node.classList.toggle("lh-overflow", inner.scrollHeight > node.clientHeight + 0.5);
    }
  }

  async function render(root, doc, opts = {}) {
    if (!doc || doc.v !== 1) throw new Error("unsupported canvas version: " + (doc && doc.v));
    S.root = root; S.doc = doc; S.opts = opts; S.nodes.clear();
    root.innerHTML = "";
    S.page = document.createElement("div");
    S.page.id = "lh-page";
    S.ink = document.createElement("img");
    S.ink.id = "lh-ink";
    S.ink.alt = "";
    if (opts.inkURL) S.ink.src = opts.inkURL; else S.ink.hidden = true;
    S.page.appendChild(S.ink);
    root.appendChild(S.page);
    setScale(S.scale);
    sync();
    await settled();
    return measure();
  }

  async function update(doc) {
    S.doc = doc;
    sync();
    await settled();
    return measure();
  }

  function setRect(id, x, y, w, h) {
    const node = S.nodes.get(id);
    const el = S.doc && S.doc.elements.find((e) => e.id === id);
    if (!node || !el) return false;
    Object.assign(el, { x, y, w, h });
    place(node, el, S.doc.elements.indexOf(el) + 1);
    if (node.querySelector(".lh-text-inner")) markOverflow();
    return true;
  }

  function setScale(k) {
    S.scale = k;
    if (S.page) {
      S.page.style.transformOrigin = "0 0";
      S.page.style.transform = k === 1 ? "" : `scale(${k})`;
    }
    return k;
  }

  const r2 = (v) => Math.round(v * 100) / 100;

  function measure() {
    const pr = S.page.getBoundingClientRect();
    const k = pr.width / S.doc.size.w;
    const elements = S.doc.elements.map((el) => {
      const node = S.nodes.get(el.id);
      const r = node.getBoundingClientRect();
      const out = { id: el.id, type: el.type, box: [r.left - pr.left, r.top - pr.top, r.width, r.height].map((v) => r2(v / k)) };
      const inner = node.querySelector(".lh-text-inner");
      if (inner) {
        out.contentH = r2(inner.getBoundingClientRect().height / k);
        out.overflow = node.classList.contains("lh-overflow");
        out.lines = Math.round(inner.getBoundingClientRect().height / k / 21.6);
        out.font = getComputedStyle(inner).fontFamily;
      }
      const img = node.querySelector("img");
      if (img) out.natural = [img.naturalWidth, img.naturalHeight];
      return out;
    });
    return {
      page: [S.doc.size.w, S.doc.size.h], scale: S.scale, elements,
      fonts: { text: document.fonts ? document.fonts.check("16px LHText") : null, katex: document.fonts ? document.fonts.check("16px KaTeX_Main") : null },
      userAgent: navigator.userAgent,
    };
  }

  window.LHCanvas = { render, update, setRect, setScale, measure };
})();
