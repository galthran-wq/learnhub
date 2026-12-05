// Excalidraw map, loaded on demand. Boxes link to passages. Linking is never manual URL work:
// drop a passage from the book onto the map, or select a box and use ⌘K → "Link to current page".
const V = "0.18.0";
window.EXCALIDRAW_ASSET_PATH = `https://esm.sh/@excalidraw/excalidraw@${V}/dist/prod/`;
const css = document.createElement("link"); css.rel = "stylesheet"; css.href = `https://esm.sh/@excalidraw/excalidraw@${V}/dist/prod/index.css`; document.head.appendChild(css);
const React = (await import("https://esm.sh/react@18.3.1")).default;
const { createRoot } = await import("https://esm.sh/react-dom@18.3.1/client");
const X = await import(`https://esm.sh/@excalidraw/excalidraw@${V}?deps=react@18.3.1,react-dom@18.3.1`);

const PAGE = (p, q) => `https://learnhub.app/page/${p}` + (q ? `?q=${encodeURIComponent(q)}` : "");
const box = (id, x, y, text, link, bg = "#ffffff", w = 210, h = 60) => ({ type: "rectangle", id, x, y, width: w, height: h, backgroundColor: bg, fillStyle: "solid", strokeColor: "#57534e", strokeWidth: 1, roughness: 0, roundness: { type: 3 }, label: { text, fontSize: 17, fontFamily: 2 }, link });
const arrow = (a, b) => {
  const side = Math.abs(a.y - b.y) < 10;
  const sx = side ? a.x + a.width : a.x + a.width, sy = a.y + a.height / 2, ex = b.x, ey = b.y + b.height / 2;
  return { type: "arrow", x: sx, y: sy, width: ex - sx, height: ey - sy, start: { id: a.id }, end: { id: b.id }, strokeColor: "#78716c", strokeWidth: 1, roughness: 0 };
};
const SCENES = {
  m1() {
    const b = [
      box("calls", 0, 120, "Function calls\ntype(42)", PAGE(39, "The name of the function is type"), "#eef0fe"),
      box("math", 290, 20, "Math functions\nimport math", PAGE(40, "A module is a file that contains a collection of related functions")),
      box("comp", 580, 20, "Composition", PAGE(41, "Almost anywhere you can put a value")),
      box("new", 290, 220, "Adding new functions\ndef", PAGE(41)),
      box("defs", 580, 220, "Definitions and uses", PAGE(42)),
      box("flow", 870, 220, "Flow of execution", PAGE(43)),
    ];
    const m = Object.fromEntries(b.map(x => [x.id, x]));
    return [...b, arrow(m.calls, m.math), arrow(m.math, m.comp), arrow(m.calls, m.new), arrow(m.new, m.defs), arrow(m.defs, m.flow),
    ];
  },
  m2() {
    const b = [box("a", 0, 0, "Values and types", PAGE(25), "#eef0fe"), box("b", 280, 0, "Variables", PAGE(31)), box("c", 560, 0, "Functions", PAGE(39)), box("d", 280, 150, "Conditionals", PAGE(63)), box("e", 560, 150, "Recursion", PAGE(65))];
    const m = Object.fromEntries(b.map(x => [x.id, x]));
    return [...b, arrow(m.a, m.b), arrow(m.b, m.c), arrow(m.b, m.d), arrow(m.d, m.e)];
  },
};
export function mount(host, map, { openPage, toast, labelFor, onEmpty }) {
  const root = createRoot(host);
  const soft = getComputedStyle(document.body).getPropertyValue("--accent-soft").trim() || "#f5f5f4";
  const scene = (SCENES[map.id] || (() => []))().map(e => (e.backgroundColor === "#eef0fe" ? { ...e, backgroundColor: soft } : e));
  const elements = X.convertToExcalidrawElements(scene, { regenerateIds: false });
  let api = null;
  const onLinkOpen = (el, e) => {
    const link = el.link || ""; if (!link.startsWith("https://learnhub.app/")) return;
    e.preventDefault(); const u = new URL(link); const [, kind, arg] = u.pathname.split("/");
    if (kind === "page") openPage(+arg, u.searchParams.get("q"));
  };
  let wasEmpty = null;
  const onChange = els => { const empty = !els.some(e => !e.isDeleted); if (empty !== wasEmpty) { wasEmpty = empty; onEmpty?.(empty); } };
  root.render(React.createElement("div", { style: { height: "100%", width: "100%" } },
    React.createElement(X.Excalidraw, {
      initialData: { elements, appState: { viewBackgroundColor: "#fcfcfb", currentItemFontFamily: 2, currentItemRoughness: 0 }, scrollToContent: true },
      onLinkOpen, onChange,
      excalidrawAPI: a => { api = a; setTimeout(() => { try { if (!a.getSceneElements().length) return; a.scrollToContent(a.getSceneElements(), { fitToContent: true, animate: false }); if (a.getAppState().zoom.value > 1) { a.updateScene({ appState: { zoom: { value: 1 } } }); a.scrollToContent(a.getSceneElements(), { animate: false }); } } catch (e) { console.warn(e); } }, 150); },
      UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false, saveAsImage: false, clearCanvas: false, changeViewBackgroundColor: false }, tools: { image: false } },
    })));
  const short = q => { q = q.replace(/\s+/g, " ").trim(); if (q.length <= 46) return q; const cut = q.slice(0, 46); return cut.slice(0, cut.lastIndexOf(" ")) + "…"; };
  return {
    /** a passage dropped at client (cx, cy) becomes a box linked to it */
    addPassage({ page, quote }, cx, cy) {
      if (!api) return;
      const st = api.getAppState(), r = host.getBoundingClientRect(), z = st.zoom.value;
      const x = (cx - r.left) / z - st.scrollX - 120, y = (cy - r.top) / z - st.scrollY - 34;
      const els = X.convertToExcalidrawElements([box("p" + Date.now(), x, y, `${short(quote)}\np. ${labelFor(page)}`, PAGE(page, quote), soft, 250, 68)]);
      api.updateScene({ elements: [...api.getSceneElements(), ...els] });
      toast(`Added a box linked to p. ${labelFor(page)}`);
    },
    /** link the selected box(es) to a page / passage; returns how many were linked */
    linkSelected({ page, quote }) {
      if (!api) return 0;
      const ids = Object.keys(api.getAppState().selectedElementIds || {}).filter(k => api.getAppState().selectedElementIds[k]);
      if (!ids.length) return 0;
      const all = api.getSceneElements();
      const targets = new Set(ids.map(id => { const e = all.find(x => x.id === id); return e?.containerId || id; }));
      api.updateScene({ elements: all.map(e => targets.has(e.id) ? { ...e, link: PAGE(page, quote), version: e.version + 1, versionNonce: (Math.random() * 2 ** 31) | 0, updated: Date.now() } : e) });
      return targets.size;
    },
  };
}
