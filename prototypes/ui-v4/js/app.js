// learnhub ui-v4: shell, tabs, split, home, palette, hotkeys, settings.
import { $, $$, h, esc, icon, kbd, keys, menu, closeMenu, toast, prompt, clamp, params, IS_MAC, bus, ACCENTS } from "./util.js";
import { BOOKS, NOTES, MAPS, COLLECTIONS, FOLDERS, PROJECTS, CHATS, MODELS, VOICES, book, label, HIGHLIGHTS } from "./data.js";
import { Reader, renderCover, getDoc } from "./reader.js";
import { initChat, chatApi, chatEl, md } from "./chat.js";

// ---------- state ----------
const S = {
  tabs: [
    { id: "b:tp", kind: "book", ref: "tp" },
    { id: "n:n1", kind: "note", ref: "n1" },
    { id: "m:m1", kind: "map", ref: "m1" },
  ],
  active: "b:tp", split: null, ratio: .5, fs: false, pencil: false, homeFolder: null,
  prefs: { layout: "single", mode: "scroll" },
  voice: { setup: "cascade", voice: "eve", speed: 1, lang: "en", interrupt: true, captions: true },
  set: { model: "kimi", fade: true, printed: true, margin: "auto", reopen: true },
};
const views = new Map();
if (params.get("ipad") === "1") document.body.classList.add("ipad");
if (params.get("portrait") === "1") document.body.classList.add("frame-portrait");
document.body.dataset.accent = ACCENTS[params.get("accent")] ? params.get("accent") : "terracotta";
if (params.get("tab")) S.active = params.get("tab");

const HOME = { id: "home", kind: "home" };
const tabOf = id => (id === "home" ? HOME : S.tabs.find(t => t.id === id));
function tabTitle(t) {
  if (t.kind === "home") return "Home";
  if (t.kind === "book") return book(t.ref).title;
  if (t.kind === "note") return NOTES.find(n => n.id === t.ref)?.title || "Note";
  if (t.kind === "map") return MAPS.find(m => m.id === t.ref)?.title || "Map";
  if (t.kind === "coll") return COLLECTIONS.find(c => c.id === t.ref)?.title || "Collection";
  if (t.kind === "settings") return "Settings";
}
// icon dictionary: BookOpen = a book, SquarePen = a note, Waypoints = a map, Sparkles = the tutor
const KIND_ICON = { home: "layout-grid", book: "book-open", note: "square-pen", map: "waypoints", coll: "library", settings: "settings" };

// ---------- context handed to the reader and the chat ----------
const ctx = {
  prefs: S.prefs,
  pencil: () => S.pencil && keys.ipad(),
  togglePencil() { S.pencil = !S.pencil; document.body.classList.toggle("pencil-mode", S.pencil); currentReaders().forEach(r => r.setInking(S.pencil)); toast(S.pencil ? "Pencil tools on · finger scrolls, Pencil writes" : "Pencil tools off"); },
  chatOpen: () => chatApi.isOpen(),
  toggleChat: () => chatApi.toggle(),
  toggleFullscreen,
  askTutor: q => chatApi.attachQuote(q),
  openNote: id => openTab({ kind: "note", ref: id }),
  openMap: id => openTab({ kind: "map", ref: id }),
  newNote(q) {
    const n = { id: "n" + Date.now(), title: `Note on p. ${label(q.book, q.page)}`, folder: "ch03", pinned: { book: q.book, page: q.page }, edited: "Now", preview: q.text, quote: q.text };
    NOTES.unshift(n); openTab({ kind: "note", ref: n.id }); toast("New note pinned to the passage");
  },
  openPage(bookId, page, quote) {
    const r = ensureReader(bookId);
    r.goTo(page, { quote });
  },
  tutorMark(bookId, page, quote) { const r = ensureReader(bookId); if (r.pw) r.tutorMark(page, quote); else setTimeout(() => r.tutorMark(page, quote), 900); },
  walk: () => chatApi.walk(),
  walkStep: d => chatApi.walkStep(d),
  walkEnd: () => chatApi.walkEnd(),
  avoid: r => chatApi.avoid(r),
  onPage: () => { },
};
function ensureReader(bookId) {
  const id = "b:" + bookId;
  const visible = visibleIds().includes(id);
  if (!visible) openTab({ kind: "book", ref: bookId });
  return view(tabOf(id)).reader;
}

// ---------- views ----------
function view(t) {
  if (views.has(t.id)) return views.get(t.id);
  let v;
  if (t.kind === "home") v = homeView();
  if (t.kind === "book") { const r = new Reader(t.ref, ctx); v = { el: r.el, reader: r, onShow: () => r.onShow(), onHide: () => r.onHide() }; }
  if (t.kind === "note") v = noteView(t.ref);
  if (t.kind === "map") v = mapView(t.ref);
  if (t.kind === "coll") v = collView(t.ref);
  if (t.kind === "settings") v = settingsView();
  views.set(t.id, v); return v;
}
const visibleIds = () => (S.split && S.split.includes(S.active) ? S.split : [S.active]);
const currentReaders = () => visibleIds().map(id => views.get(id)?.reader).filter(Boolean);
const focusedReader = () => views.get(S.active)?.reader;

function openTab({ kind, ref }, { beside } = {}) {
  if (kind === "home") { S.active = "home"; render(); return; }
  const id = kind === "home" ? "home" : kind === "settings" ? "settings" : `${kind[0]}:${ref}`;
  if (!tabOf(id)) S.tabs.push({ id, kind, ref });
  if (beside && S.active !== id && S.active !== "home") S.split = [S.active, id];
  else if (S.split && !S.split.includes(id) && S.split.includes(S.active) && kind !== "home" && kind !== "settings" && !beside) {
    // opening from inside a split replaces the focused pane, like a link in a browser pane
    if (kind === "book" || kind === "note" || kind === "map" || kind === "coll") S.split[S.split.indexOf(S.active)] = id;
  }
  S.active = id; render();
}
function closeTab(id) {
  if (id === "home") return;
  const i = S.tabs.findIndex(t => t.id === id); if (i < 0) return;
  S.tabs.splice(i, 1);
  if (S.split?.includes(id)) { const other = S.split.find(x => x !== id); S.split = null; if (S.active === id) S.active = other; }
  if (S.active === id) S.active = (S.tabs[i] || S.tabs[i - 1] || HOME).id;
  const v = views.get(id); v?.onHide?.(); views.delete(id);
  render();
}
function activate(id) { if (!tabOf(id)) return; S.active = id; render(); }
function cycle(d) { if (!S.tabs.length) return; let i = S.tabs.findIndex(t => t.id === S.active); if (i < 0) i = d > 0 ? -1 : 0; activate(S.tabs[(i + d + S.tabs.length) % S.tabs.length].id); }

// ---------- render: tab bar + panes ----------
function render() { renderTabs(); renderPanes(); }
function renderTabs() {
  const nav = $("#tabs");
  nav.innerHTML = S.tabs.map(t => {
    const inSplit = S.split?.includes(t.id) && S.split.includes(S.active);
    return `<div class="tab ${S.active === t.id ? "on" : ""} ${inSplit ? "in-split" : ""}" data-id="${t.id}" role="tab" title="${esc(tabTitle(t))}">
      ${icon(KIND_ICON[t.kind], 16, "ti")}<span class="tt">${esc(tabTitle(t))}</span><button class="tx" data-close="${t.id}" aria-label="Close tab" title="Close (${keys.ipad() ? "⌘W" : keys.alt() + "W"})">${icon("x", 14)}</button></div>`;
  }).join("");
  $("#homeBtn").innerHTML = icon("layout-grid", 18); $("#homeBtn").title = "Home: books, notes, maps"; $("#homeBtn").classList.toggle("on", S.active === "home");
  $("#searchBtn").innerHTML = icon("search", 18);
  $("#searchBtn").title = `Search files and commands (${keys.cmd()}K)`;
}
function renderPanes() {
  const panes = $("#panes");
  const ids = visibleIds();
  // hide what is going away
  for (const p of $$(".pane", panes)) { const id = p.dataset.id; if (!ids.includes(id)) views.get(id)?.onHide?.(); }
  [...panes.children].forEach(c => { if (!c.classList.contains("drop-zone")) c.remove(); });
  ids.forEach((id, i) => {
    const t = tabOf(id); if (!t) return;
    const v = view(t);
    const pane = h(`<div class="pane" data-id="${id}"></div>`);
    if (ids.length === 2) pane.style.flex = `${i === 0 ? S.ratio : 1 - S.ratio} 1 0`;
    pane.appendChild(v.el);
    pane.addEventListener("pointerdown", () => { if (S.active !== id) { S.active = id; renderTabs(); } }, true);
    if (i === 1) panes.appendChild(divider());
    panes.appendChild(pane);
    v.onShow?.();
  });
  if (!$(".drop-zone", panes)) panes.appendChild(h(`<div class="drop-zone"><span>${icon("columns-2", 16)}Open beside</span></div>`));
}
function divider() {
  const d = h(`<div class="divider" role="separator" aria-label="Resize panes"><div class="div-handle">
    <button class="iconbtn" data-a="swap" title="Swap panes">${icon("arrow-left-right", 15)}</button>
    <button class="iconbtn" data-a="unsplit" title="Close the right pane">${icon("x", 15)}</button></div></div>`);
  const reveal = () => { d.classList.add("show"); clearTimeout(d._t); d._t = setTimeout(() => d.classList.remove("show"), 3000); };
  d.onclick = e => {
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "swap") { S.split.reverse(); S.ratio = 1 - S.ratio; renderPanes(); renderTabs(); }
    if (a === "unsplit") { const keep = S.split[0]; S.split = null; S.active = keep; render(); }
  };
  d.addEventListener("pointerdown", e => {
    if (e.target.closest("button")) return; e.preventDefault();
    const box = $("#panes").getBoundingClientRect(); const min = 320 / box.width; const sx = e.clientX; let moved = false;
    const press = setTimeout(() => { if (!moved) reveal(); }, 450);   // long-press reveals the handle on touch
    const mv = ev => { if (Math.abs(ev.clientX - sx) > 4) moved = true; if (!moved) return; S.ratio = clamp((ev.clientX - box.left) / box.width, min, 1 - min); const [a, b] = $$(".pane"); a.style.flex = `${S.ratio} 1 0`; b.style.flex = `${1 - S.ratio} 1 0`; };
    const up = () => { clearTimeout(press); removeEventListener("pointermove", mv); removeEventListener("pointerup", up); if (!moved) { reveal(); return; } visibleIds().forEach(id => views.get(id)?.onShow?.()); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
  return d;
}

// tab interactions: click, close, drag to reorder, drag to the right half to split
$("#tabs").addEventListener("pointerdown", e => {
  if (e.button > 0) return;
  const close = e.target.closest("[data-close]"); if (close) return;
  const tab = e.target.closest(".tab"); if (!tab) return;
  const id = tab.dataset.id; const sx = e.clientX, sy = e.clientY; let drag = null;
  const mv = ev => {
    if (!drag && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
      drag = { ghost: h(`<div class="tab-ghost">${icon(KIND_ICON[tabOf(id).kind], 16)}${esc(tabTitle(tabOf(id)))}</div>`) };
      document.body.appendChild(drag.ghost); tab.classList.add("dragging");
    }
    if (!drag) return;
    drag.ghost.style.left = ev.clientX + 10 + "px"; drag.ghost.style.top = ev.clientY + 8 + "px";
    const ws = $("#panes").getBoundingClientRect();
    const overRight = ev.clientY > ws.top + 20 && ev.clientX > ws.left + ws.width / 2;
    $(".drop-zone").classList.toggle("on", overRight); drag.split = overRight;
    $$(".tab-gap").forEach(g => g.remove()); drag.index = null;
    if (ev.clientY < ws.top) {
      const tabs = $$(".tab", $("#tabs")); let idx = tabs.length;
      for (let i = 0; i < tabs.length; i++) { const r = tabs[i].getBoundingClientRect(); if (ev.clientX < r.left + r.width / 2) { idx = i; break; } }
      drag.index = idx; const gap = h(`<div class="tab-gap"></div>`);
      if (tabs[idx]) tabs[idx].before(gap); else $("#tabs").appendChild(gap);
    }
  };
  const up = () => {
    removeEventListener("pointermove", mv); removeEventListener("pointerup", up);
    if (!drag) { activate(id); return; }
    drag.ghost.remove(); $(".drop-zone").classList.remove("on"); $$(".tab-gap").forEach(g => g.remove()); tab.classList.remove("dragging");
    if (drag.split) {
      let left = S.active !== id && S.active !== "home" ? S.active : (S.split?.find(x => x !== id) || S.tabs.find(t => t.id !== id)?.id);
      if (!left || left === "home") { toast("Open another file first, then drag a tab here"); return; }
      S.split = [left, id]; S.active = id; render(); return;
    }
    if (drag.index != null) {
      const t = tabOf(id); const from = S.tabs.indexOf(t); const rest = S.tabs.filter(x => x !== t);
      rest.splice(Math.min(rest.length, drag.index - (from < drag.index ? 1 : 0)), 0, t);
      S.tabs = rest; renderTabs();
    }
  };
  addEventListener("pointermove", mv); addEventListener("pointerup", up);
});
$("#tabs").addEventListener("click", e => { const c = e.target.closest("[data-close]"); if (c) { e.stopPropagation(); closeTab(c.dataset.close); } });
$("#tabs").addEventListener("auxclick", e => { const t = e.target.closest(".tab"); if (e.button === 1 && t) closeTab(t.dataset.id); });
$("#searchBtn").onclick = () => palette();
$("#homeBtn").onclick = () => activate("home");

// ---------- HOME ----------
function homeView() {
  const el = h(`<div class="view home"></div>`);
  const v = { el, onShow: () => drawHome(el) };
  return v;
}
function itemMore(kind, id) { return `<button class="more" data-more="${kind}:${id}" data-menu-anchor aria-label="More">${icon("ellipsis", 16)}</button>`; }
function drawHome(el) {
  const proj = PROJECTS[0]; const b = book("tp");
  const lastChat = CHATS[0];
  const folder = S.homeFolder;
  const notes = NOTES.filter(n => (folder ? n.folder === folder : !n.folder));
  const tocTitle = b.toc ? (b.toc.filter(t => t.page <= b.last && t.level === 2).at(-1)?.title) : "Function calls";
  el.innerHTML = `<div class="home-in">
    <div class="home-top">
      <button class="proj-btn" data-a="proj" data-menu-anchor><span class="pmark" style="background:${proj.color}">T</span><h1>${esc(proj.name)}</h1>${icon("chevron-down", 18, "chev")}</button>
      <span class="grow"></span>
      <button class="btn outline" data-a="new" data-menu-anchor>${icon("plus", 16)}New</button>
    </div>
    <div class="continue" data-open="book:tp">
      <div class="cover"><canvas data-cover="tp"></canvas></div>
      <div class="c-body">
        <div class="eyebrow">Continue reading</div>
        <h2>${esc(b.title)}</h2>
        <div class="where">Chapter 3 · Functions — §3.1 ${esc(tocTitle || "Function calls")} · p. ${esc(label(b, b.last))}</div>
        <div class="progress"><i style="width:${Math.max(3, Math.round(b.last / b.pages * 100))}%"></i></div>
        <div class="meta">${icon("sparkles", 12)}Last chat: “${esc(lastChat.title)}” · walkthrough at step ${lastChat.walk?.step || 2} of 4</div>
      </div>
      <div class="c-act"><button class="btn accent" data-open="book:tp">Continue${icon("arrow-right", 16)}</button><button class="btn outline" data-a="resume">${icon("sparkles", 16)}Resume chat</button></div>
    </div>

    <div class="sec-h"><h3>Books</h3><span class="count">${BOOKS.length}</span></div>
    <div class="grid">
      ${BOOKS.map(x => `<div class="item" data-open="book:${x.id}"><div class="cover"><canvas data-cover="${x.id}"></canvas>${x.progress ? `<div class="bar"><i style="width:${Math.max(4, x.progress * 100)}%"></i></div>` : ""}</div>
        <div class="name">${esc(x.title)}</div><div class="sub">${x.progress ? `p. ${esc(label(x, x.last))} · ${Math.round(x.progress * 100)}%` : esc(x.author)}</div>${itemMore("book", x.id)}</div>`).join("")}
      <div class="item add-tile" data-a="upload"><div class="thumb">${icon("plus", 22)}</div><div class="name">Add book</div><div class="sub">PDF</div></div>
    </div>

    <div class="sec-h"><h3>${folder ? `<span class="crumb"><button data-a="up">Notes</button>${icon("chevron-right", 14)}</span>${esc(folder)}` : "Notes"}</h3><span class="count">${folder ? notes.length : NOTES.length}</span></div>
    <div class="grid">
      ${folder ? "" : FOLDERS.map(f => `<div class="item" data-folder="${f}"><div class="folder-thumb"><div class="fold"><span>${NOTES.filter(n => n.folder === f).length} notes</span></div></div><div class="name">${esc(f)}</div><div class="sub">Folder</div>${itemMore("folder", f)}</div>`).join("")}
      ${notes.map(n => `<div class="item" data-open="note:${n.id}"><div class="thumb"><div class="note-thumb"><b>${esc(n.title)}</b><p>${esc(n.preview)}</p>${n.hasDiagram ? `<div class="mini-diagram"><i></i>${icon("arrow-right", 10)}<i></i>${icon("arrow-right", 10)}<i></i></div>` : ""}</div></div>
        <div class="name">${esc(n.title)}</div><div class="sub">${n.pinned ? `p. ${esc(label(n.pinned.book, n.pinned.page))} · ` : ""}${esc(n.edited)}</div>${itemMore("note", n.id)}</div>`).join("")}
    </div>

    <div class="sec-h"><h3>Maps</h3><span class="count">${MAPS.length}</span></div>
    <div class="grid">
      ${MAPS.map((m, i) => `<div class="item" data-open="map:${m.id}"><div class="thumb"><div class="map-thumb">${mapThumb(i)}</div></div><div class="name">${esc(m.title)}</div><div class="sub">${m.links} links · ${esc(m.edited)}</div>${itemMore("map", m.id)}</div>`).join("")}
    </div>

    <div class="sec-h"><h3>Collections</h3><span class="count">${COLLECTIONS.length}</span></div>
    <div class="grid">
      ${COLLECTIONS.map(c => `<div class="item" data-open="coll:${c.id}"><div class="thumb"><div class="coll-thumb">${c.items.slice(0, 4).map(([t, g]) => `<div><b>${esc(t)}</b> · ${esc(g.split(" ").slice(0, 4).join(" "))}…</div>`).join("")}</div></div><div class="name">${esc(c.title)}</div><div class="sub">${c.count} terms · the tutor adds to it</div>${itemMore("coll", c.id)}</div>`).join("")}
    </div>
  </div>`;
  $$("canvas[data-cover]", el).forEach(cv => {
    const bk = book(cv.dataset.cover);
    if (bk.coverURL) { const img = new Image(); img.src = bk.coverURL; img.style.cssText = "width:100%;height:100%;display:block"; cv.replaceWith(img); return; }
    renderCover(bk, cv, 220).then(() => { bk.coverURL = cv.toDataURL(); }).catch(() => { });
  });
  el.onclick = e => {
    const more = e.target.closest("[data-more]");
    if (more) { e.stopPropagation(); return itemMenu(more, ...more.dataset.more.split(":")); }
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "proj") return projectMenu(e.target.closest("[data-a]"));
    if (a === "new") return newMenu(e.target.closest("[data-a]"));
    if (a === "resume") { e.stopPropagation(); openTab({ kind: "book", ref: "tp" }); chatApi.open(); return; }
    if (a === "upload") return toast("Choose a PDF… (upload is simulated)");
    if (a === "up") { S.homeFolder = null; return drawHome(el); }
    const f = e.target.closest("[data-folder]"); if (f) { S.homeFolder = f.dataset.folder; return drawHome(el); }
    const o = e.target.closest("[data-open]"); if (o) { const [kind, ref] = o.dataset.open.split(":"); openTab({ kind, ref }); }
  };
}
function mapThumb(i) {
  const boxes = i === 0 ? [[10, 40], [70, 20], [130, 20], [70, 62], [130, 62]] : [[20, 20], [90, 20], [55, 55], [20, 90], [90, 90]];
  return `<svg width="100%" height="100%" viewBox="0 0 180 130">${boxes.map(([x, y], k) => (k ? `<path d="M${boxes[0][0] + 38} ${boxes[0][1] + 9} L${x} ${y + 9}" stroke="#a8a29e" stroke-width="1.2" fill="none"/>` : "")).join("")}
    ${boxes.map(([x, y], k) => `<rect x="${x}" y="${y}" width="38" height="18" rx="4" style="fill:${k === 0 ? "var(--accent-soft)" : "#fff"};stroke:${k === 0 ? "var(--accent)" : "#a8a29e"}" stroke-width="1.2"/>`).join("")}</svg>`;
}
function projectMenu(anchor) {
  menu(anchor, [
    { heading: "Projects" },
    ...PROJECTS.map(p => ({ label: p.name, sub: p.sub, checked: p.current, onClick: () => p.current ? null : toast(`“${p.name}” is sample data in this prototype`) })),
    { label: "All projects", icon: "layout-grid", onClick: projectsScreen },
    { label: "New project…", icon: "plus", onClick: () => prompt({ title: "New project", placeholder: "Name", ok: "Create" }).then(v => v && toast(`Created “${esc(v)}” (simulated)`)) },
    "-",
    { label: "Rename project…", icon: "pencil", onClick: () => prompt({ title: "Rename project", value: PROJECTS[0].name }).then(v => { if (v) { PROJECTS[0].name = v; render(); } }) },
    { label: "Settings", icon: "settings", hint: keys.cmd() + ",", onClick: () => openTab({ kind: "settings" }) },
    { label: "Log out", icon: "log-out", onClick: () => toast("Logged out (simulated)") },
  ], { width: 280 });
}
function newMenu(anchor) {
  menu(anchor, [
    { label: "Add book", sub: "Upload a PDF", icon: "book-open", onClick: () => toast("Choose a PDF… (upload is simulated)") },
    { label: "New note", icon: "square-pen", onClick: () => { const n = { id: "n" + Date.now(), title: "Untitled note", folder: S.homeFolder, edited: "Now", preview: "" }; NOTES.unshift(n); openTab({ kind: "note", ref: n.id }); } },
    { label: "New map", icon: "waypoints", onClick: () => prompt({ title: "New map", placeholder: "Map name", ok: "Create" }).then(v => { if (v) { const m = { id: "m" + Date.now(), title: v, edited: "Now", links: 0, empty: true }; MAPS.push(m); openTab({ kind: "map", ref: m.id }); } }) },
    { label: "New folder", icon: "folder-plus", onClick: () => prompt({ title: "New folder", placeholder: "Folder name", ok: "Create" }).then(v => { if (v) { FOLDERS.push(v); views.get("home")?.onShow(); } }) },
    { label: "New collection", icon: "library", onClick: () => toast("Collections are usually started by the tutor (e.g. vocabulary)") },
  ], { align: "end", width: 240 });
}
function itemMenu(anchor, kind, id) {
  const coll = { book: BOOKS, note: NOTES, map: MAPS, coll: COLLECTIONS }[kind];
  const it = coll?.find(x => x.id === id);
  const name = it?.title || id;
  menu(anchor, [
    ...(kind !== "folder" ? [{ label: "Open beside", icon: "columns-2", onClick: () => { openTab({ kind, ref: id }, { beside: S.active !== "home" }); } }] : []),
    { label: "Rename", icon: "pencil", onClick: async () => { const v = await prompt({ title: `Rename ${kind === "coll" ? "collection" : kind}`, value: name }); if (v) { if (it) it.title = v; else { const i = FOLDERS.indexOf(id); FOLDERS[i] = v; NOTES.forEach(n => { if (n.folder === id) n.folder = v; }); } render(); } } },
    ...(kind === "note" ? [{ label: "Move to folder…", icon: "folder-input", onClick: () => toast("Pick a folder (simulated)") }] : []),
    "-",
    { label: "Delete", icon: "trash-2", danger: true, onClick: () => {
      if (kind === "folder") return toast("Folders are deleted when empty (simulated)");
      const i = coll.indexOf(it); coll.splice(i, 1); const tid = `${kind[0]}:${id}`; if (tabOf(tid)) closeTab(tid); else render();
      toast(`Deleted “${esc(name)}”`, { action: "Undo", onAction: () => { coll.splice(i, 0, it); render(); } });
    } },
  ], { align: "end", width: 220 });
}
function projectsScreen() {
  const el = h(`<div class="projects" style="position:fixed;inset:0;z-index:500;background:var(--bg)"><div class="home-in">
    <div class="home-top"><h1 style="margin:0;font:600 28px var(--serif)">Projects</h1><span class="grow"></span>
      <button class="btn" data-a="settings">${icon("settings", 16)}Settings</button><button class="btn" data-a="logout">${icon("log-out", 16)}Log out</button></div>
    <div class="proj-grid">${PROJECTS.map(p => `<button class="proj-card" data-p="${p.id}"><span class="pmark" style="background:${p.color}">${esc(p.name[0])}</span><span><b>${esc(p.name)}</b><small>${esc(p.sub)}</small></span></button>`).join("")}
      <button class="proj-card" data-p="new" style="box-shadow:none;border:1.5px dashed var(--line-2);background:transparent"><span class="pmark" style="background:#e7e5e4;color:var(--icon)">${icon("plus", 20)}</span><span><b>New project</b><small>A book, a language, a topic</small></span></button></div></div></div>`);
  document.body.appendChild(el);
  el.onclick = e => {
    const p = e.target.closest("[data-p]")?.dataset.p;
    if (p === "think-python") el.remove(); else if (p) toast("Sample data: only Think Python opens");
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "settings") { el.remove(); openTab({ kind: "settings" }); }
    if (a === "logout") toast("Logged out (simulated)");
  };
}

// ---------- NOTE ----------
function noteView(id) {
  const n = NOTES.find(x => x.id === id);
  const el = h(`<div class="view noteview"><div class="note-in"></div></div>`);
  const pin = n.pinned ? `<a class="chip" data-p="${n.pinned.page}" data-b="${n.pinned.book}">${icon("book-open", 13)}${esc(book(n.pinned.book).title)} · p. ${esc(label(n.pinned.book, n.pinned.page))}</a>` : "";
  const body = id === "n1" ? `
      <p>A <b>function</b> is a named sequence of statements that performs a computation. You <b>call</b> it by name to run it. See <a class="chip" data-p="39" data-b="tp">${icon("book-open", 13)}§3.1</a>.</p>
      <pre><code>type(42)    # returns &lt;class 'int'&gt;</code></pre>
      <p><code>type</code> is the function name, <code>42</code> is the <b>argument</b>, and <code>&lt;class 'int'&gt;</code> is the <b>return value</b>.</p>
      <div class="quote tutor">It is common to say that a function “takes” an argument and “returns” a result.</div>
      <div class="mermaid-box" contenteditable="false"><div class="mm" data-src="flowchart LR\n  A[&quot;Function name<br/>type&quot;] --> C[&quot;Call<br/>type(42)&quot;]\n  B[&quot;Argument<br/>42&quot;] --> C\n  C --> D[&quot;Return value<br/>int&quot;]">Rendering diagram…</div>
        <div class="mm-acts"><button class="btn">${icon("pencil", 14)}Edit</button><button class="btn">${icon("waypoints", 14)}Copy to map</button></div></div>
      <h2>Conversions</h2>
      <p><code>int('32')</code> → 32, <code>int(3.99)</code> → 3 (chops, never rounds; see <a class="chip" data-note="n2">${icon("square-pen", 13)}Why int() truncates</a>).</p>`
    : `${n.quote ? `<div class="quote">${esc(n.quote)}</div>` : ""}<p>${esc(n.quote ? "" : n.preview) || "<span style='color:var(--muted)'>Type / for blocks: heading, list, code, Mermaid diagram, link to a passage…</span>"}</p>`;
  $(".note-in", el).innerHTML = `<h1 contenteditable="true" spellcheck="false">${esc(n.title)}</h1>
    <div class="nmeta">${n.folder ? `<span style="display:inline-flex;gap:6px;align-items:center">${icon("folder", 14)}${esc(n.folder)}</span><span>·</span>` : ""}${pin ? `<span>Pinned to</span>${pin}<span>·</span>` : ""}<span>Edited ${esc(n.edited)}</span></div>
    <div class="nbody" contenteditable="true">${body}</div>`;
  $("h1", el).oninput = e => { n.title = e.target.textContent.trim() || "Untitled note"; renderTabs(); };
  el.onclick = e => {
    const c = e.target.closest(".chip"); if (!c) return; e.preventDefault();
    if (c.dataset.p) ctx.openPage(c.dataset.b || "tp", +c.dataset.p);
    if (c.dataset.note) ctx.openNote(c.dataset.note);
  };
  bindSlash($(".nbody", el), () => renderMermaid(el));
  let drawn = false;
  return { el, onShow: () => { if (!drawn) { drawn = true; renderMermaid(el); } } };
}
let mmN = 0;
async function renderMermaid(root) {
  const boxes = $$(".mm", root).filter(m => !m.querySelector("svg")); if (!boxes.length) return;
  try {
    const { default: mermaid } = await import("https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs");
    mermaid.initialize({ startOnLoad: false, theme: "base", themeVariables: { fontFamily: "Inter, sans-serif", fontSize: "14px", primaryColor: "#ffffff", primaryBorderColor: "#a8a29e", primaryTextColor: "#1c1917", lineColor: "#78716c" } });
    for (const mm of boxes) { const { svg } = await mermaid.render("mm" + (++mmN), mm.dataset.src.replace(/\\n/g, "\n")); mm.innerHTML = svg; }
  } catch (err) { boxes.forEach(mm => mm.textContent = "Diagram failed to load"); }
}
// "/" at the start of a line or after a space opens the block menu; typing filters it
const BLOCKS = [
  ["Heading", "heading-2", "h2", () => `<h2>Heading</h2><p><br></p>`],
  ["Bulleted list", "list", "ul bullet", () => `<ul><li>Item</li></ul>`],
  ["Numbered list", "list-ordered", "ol number", () => `<ol><li>Item</li></ol>`],
  ["Code block", "code", "pre", () => `<pre><code>code</code></pre><p><br></p>`],
  ["Quote", "quote", "blockquote", () => `<div class="quote">Quote</div><p><br></p>`],
  ["Mermaid diagram", "workflow", "flowchart chart", () => `<div class="mermaid-box" contenteditable="false"><div class="mm" data-src="flowchart LR\\n  A[Idea] --> B[Example]\\n  B --> C[Check]">Rendering diagram…</div></div><p><br></p>`],
  ["Link to the page I'm reading", "book-open", "passage page chip", () => { const b = book("tp"); return `<a class="chip" data-p="${b.last}" data-b="tp" contenteditable="false">${icon("book-open", 13)}${esc(b.title)} · p. ${esc(label(b, b.last))}</a>&nbsp;`; }],
  ["Divider", "minus", "hr rule", () => `<hr><p><br></p>`],
];
function bindSlash(body, after) {
  let st = null;
  const close = () => { st?.m.remove(); st = null; };
  const check = () => {
    const sel = getSelection(); if (!sel.rangeCount || !sel.isCollapsed) return close();
    const node = sel.anchorNode, off = sel.anchorOffset;
    if (!node || node.nodeType !== 3 || !body.contains(node)) return close();
    const m = /(^|[\s ])\/(\w*)$/.exec(node.nodeValue.slice(0, off));
    if (!m) return close();
    const q = m[2].toLowerCase();
    const items = BLOCKS.filter(([l, , kw]) => !q || (l + " " + kw).toLowerCase().includes(q));
    if (!items.length) return close();
    if (!st) { st = { m: h(`<div class="menu slashmenu" role="listbox"></div>`), i: 0 }; document.body.appendChild(st.m); }
    Object.assign(st, { node, start: off - m[2].length - 1, end: off, items }); st.i = Math.min(st.i, items.length - 1);
    st.m.innerHTML = `<div class="menu-h">Blocks</div>` + items.map(([l, ic], i) => `<button class="menu-i ${i === st.i ? "on" : ""}" data-i="${i}" tabindex="-1"><span class="menu-ic">${icon(ic, 16)}</span><span class="menu-l">${esc(l)}</span></button>`).join("");
    const r = sel.getRangeAt(0).getBoundingClientRect();
    st.m.style.left = Math.min(r.left, innerWidth - 240) + "px"; st.m.style.top = (r.bottom + 6 + 300 > innerHeight ? r.top - st.m.offsetHeight - 6 : r.bottom + 6) + "px";
  };
  const pick = i => {
    const it = st.items[i]; const r = document.createRange(); r.setStart(st.node, st.start); r.setEnd(st.node, st.end);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    close(); document.execCommand("insertHTML", false, it[3]()); after?.();
  };
  body.addEventListener("input", check);
  body.addEventListener("keydown", e => {
    if (!st) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); st.i = (st.i + (e.key === "ArrowDown" ? 1 : -1) + st.items.length) % st.items.length; $$(".menu-i", st.m).forEach((b, k) => b.classList.toggle("on", k === st.i)); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(st.i); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  });
  body.addEventListener("blur", () => setTimeout(close, 150));
  document.addEventListener("mousedown", e => { if (st && st.m.contains(e.target)) { e.preventDefault(); const b = e.target.closest("[data-i]"); if (b) pick(+b.dataset.i); } }, true);
}

// ---------- MAP ----------
function mapView(id) {
  const el = h(`<div class="view mapview"><div class="loading">Loading map…</div><div class="xhost" style="position:absolute;inset:0"></div>
    <div class="map-hint" hidden>${icon("waypoints", 22)}<b>An empty map</b><span>Drag a highlight or a text selection from the book onto the map to make a box linked to that passage. With a box selected, <kbd>${keys.cmd()}K</kbd> → <i>Link to current page</i>. The tutor can make linked boxes too.</span></div>
    <div class="map-drop"><span>${icon("plus", 16)}Drop to add a box linked to this passage</span></div></div>`);
  const v = { el, ctl: null };
  const isPassage = e => [...(e.dataTransfer?.types || [])].includes("application/x-lh-passage");
  el.addEventListener("dragover", e => { if (!isPassage(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; el.classList.add("dropping"); }, true);
  el.addEventListener("dragleave", e => { if (!el.contains(e.relatedTarget)) el.classList.remove("dropping"); }, true);
  el.addEventListener("drop", e => {
    if (!isPassage(e)) return; e.preventDefault(); e.stopPropagation(); el.classList.remove("dropping");
    v.ctl?.addPassage(JSON.parse(e.dataTransfer.getData("application/x-lh-passage")), e.clientX, e.clientY);
  }, true);
  let mounted = false;
  v.onShow = async () => {
    if (mounted) return; mounted = true;
    try {
      const m = await import("./map.js");
      v.ctl = m.mount($(".xhost", el), MAPS.find(x => x.id === id), { openPage: (p, q) => ctx.openPage("tp", p, q), toast, labelFor: p => label("tp", p), onEmpty: empty => { $(".map-hint", el).hidden = !empty; } });
      $(".loading", el).remove();
    } catch (err) { console.error(err); $(".loading", el).textContent = "The map editor couldn't load (it comes from a CDN)."; }
  };
  return v;
}
/** the book the user is looking at beside a map: the other pane, else the open book tab */
function sourceReader() {
  const other = S.split?.find(x => x !== S.active); const r = other && views.get(other)?.reader;
  return r || views.get("b:tp")?.reader || null;
}
function linkCurrentPage() {
  const v = views.get(S.active), r = sourceReader();
  if (!v?.ctl) return toast("Open a map first");
  if (!r) return toast("Open the book beside the map first");
  const n = r.currentPage(), sel = r.lastSel && Math.abs(r.lastSel.page - n) <= 1 ? r.lastSel : null;
  const k = v.ctl.linkSelected({ page: sel ? sel.page : n, quote: sel?.text });
  toast(k ? `Linked ${k > 1 ? k + " boxes" : "the box"} to ${sel ? "the selection on " : ""}p. ${r.label(sel ? sel.page : n)}` : "Select a box on the map first");
}

// ---------- COLLECTION ----------
function collView(id) {
  const c = COLLECTIONS.find(x => x.id === id);
  const el = h(`<div class="view coll"><div class="coll-in"><h1>${esc(c.title)}</h1><div class="sub">${c.count} terms from Think Python · the tutor adds terms as you read</div>
    <table>${c.items.map(([t, g, p]) => `<tr><td>${esc(t)}</td><td>${esc(g)}</td><td><a class="chip" data-p="${p}">${icon("book-open", 13)}p. ${esc(label("tp", p))}</a></td></tr>`).join("")}</table></div></div>`);
  el.onclick = e => { const ch = e.target.closest("[data-p]"); if (ch) ctx.openPage("tp", +ch.dataset.p); };
  return { el };
}

// ---------- SETTINGS ----------
function settingsView() {
  const el = h(`<div class="view settings"></div>`);
  const draw = () => {
    const V = S.voice, vs = VOICES[V.setup === "phonic" ? "phonic" : "cascade"];
    const sw = (k, obj = "voice") => `<button class="switch ${S[obj][k] ? "on" : ""}" data-sw="${obj}.${k}" role="switch" aria-checked="${!!S[obj][k]}"></button>`;
    el.innerHTML = `<div class="set-in">
      <nav class="set-nav"><h1>Settings</h1>
        ${[["voice", "audio-lines", "Voice"], ["tutor", "sparkles", "Tutor"], ["reader", "book-open", "Reader"], ["account", "user-round", "Account"]].map(([k, ic, l], i) => `<button data-go="${k}" class="${i === 0 ? "on" : ""}">${icon(ic, 16)}${l}</button>`).join("")}
        <button data-a="keys">${icon("keyboard", 16)}Shortcuts</button></nav>
      <div>
        <section class="set-sec" id="set-voice"><h2>Voice</h2><p>How voice calls with the tutor work. A call is a normal chat: same tools, same history.</p>
          <div class="set-card">
            <div class="setup-opts">
              <button class="setup-opt ${V.setup === "cascade" ? "on" : ""}" data-setup="cascade"><b>${icon("sparkles", 16)}Tutor voice</b><small>Your tutor hears and speaks: speech-to-text → the tutor → text-to-speech. It can use the book and its tools; about 2 s to reply.</small><span class="tag">Recommended · about $0.30 / hour</span></button>
              <button class="setup-opt ${V.setup === "phonic" ? "on" : ""}" data-setup="phonic"><b>${icon("audio-lines", 16)}Phonic</b><small>A speech-to-speech voice that answers quickly and hands book questions to the tutor. Feels snappier; it sometimes answers without the tutor.</small><span class="tag">Experimental · about 4.5× the cost</span></button>
            </div>
            <div class="set-row" style="border-bottom:0;padding-bottom:6px"><div class="sl"><b>Voice</b><small>Tap to hear a sample</small></div></div>
            <div class="voices">${vs.map(v => `<button class="voice-opt ${V.voice === v.id ? "on" : ""}" data-voice="${v.id}"><span class="play">${icon("play", 14)}</span><span><b>${esc(v.name)}</b><small>${esc(v.sub)}</small></span></button>`).join("")}</div>
            <div class="set-row"><div class="sl"><b>Speed</b><small>How fast the tutor talks</small></div><div class="range"><input type="range" min="0.8" max="1.5" step="0.05" value="${V.speed}" data-speed><output>${V.speed.toFixed(2)}×</output></div></div>
            <div class="set-row"><div class="sl"><b>Language</b><small>What you speak; the tutor answers in it too</small></div>
              <select class="select" data-lang>${[["en", "English"], ["ja", "Japanese"], ["ru", "Russian"], ["de", "German"], ["es", "Spanish"], ["auto", "Detect automatically"]].map(([k, l]) => `<option value="${k}" ${V.lang === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
            <div class="set-row"><div class="sl"><b>Let me interrupt</b><small>Talking over the tutor stops it</small></div>${sw("interrupt")}</div>
            <div class="set-row"><div class="sl"><b>Live captions</b><small>Show the words under the orb during a call</small></div>${sw("captions")}</div>
            <div class="set-row"><div class="sl"><b>Try it</b><small>Starts a call in the tutor panel</small></div><button class="btn outline" data-a="call">${icon("audio-lines", 16)}Start a voice call</button></div>
          </div></section>
        <section class="set-sec" id="set-tutor"><h2>Tutor</h2><p>The model a new chat starts with, and what it costs.</p>
          <div class="set-card">
            <div class="set-row"><div class="sl"><b>Default model</b><small>A new chat takes the last model you picked</small></div><select class="select" data-model>${MODELS.map(m => `<option value="${m.id}" ${S.set.model === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></div>
            <div class="set-row"><div class="sl"><b>Spending</b><small>Today $0.06 · this month $1.84 of the $20 cap</small></div><div class="progress" style="width:160px;margin:0"><i style="width:9%"></i></div></div>
            <div class="set-row"><div class="sl"><b>Fade tutor marks</b><small>Highlights and margin notes from an answer fade after the next turn</small></div>${sw("fade", "set")}</div>
          </div></section>
        <section class="set-sec" id="set-reader"><h2>Reader</h2><p>Defaults for new books; each book remembers its own.</p>
          <div class="set-card">
            <div class="set-row"><div class="sl"><b>Page turning</b></div><div class="seg"><button class="${S.prefs.mode === "scroll" ? "on" : ""}" data-pm="scroll">Scroll</button><button class="${S.prefs.mode === "pages" ? "on" : ""}" data-pm="pages">Pages</button></div></div>
            <div class="set-row"><div class="sl"><b>Layout</b></div><div class="seg"><button class="${S.prefs.layout === "single" ? "on" : ""}" data-pl="single">Single</button><button class="${S.prefs.layout === "two" ? "on" : ""}" data-pl="two">Two-up</button></div></div>
            <div class="set-row"><div class="sl"><b>Printed page numbers</b><small>Show “p. 17” as printed in the book, not the PDF's 39</small></div>${sw("printed", "set")}</div>
            <div class="set-row"><div class="sl"><b>Reopen where I left off</b><small>Opening the app shows Home with “Continue reading” first</small></div>${sw("reopen", "set")}</div>
          </div></section>
        <section class="set-sec" id="set-account"><h2>Account</h2><p>One user; devices stay signed in.</p>
          <div class="set-card">
            <div class="set-row"><div class="sl"><b>This browser</b><small>Signed in · Linux · Chrome</small></div></div>
            <div class="set-row"><div class="sl"><b>iPad</b><small>Signed in · last seen 2 h ago</small></div><button class="btn">Sign out</button></div>
            <div class="set-row"><div class="sl"><b>Log out</b><small>Signs this browser out</small></div><button class="btn outline danger" data-a="logout">${icon("log-out", 16)}Log out</button></div>
          </div></section>
      </div></div>`;
  };
  draw();
  el.addEventListener("click", e => {
    const t = e.target;
    const go = t.closest("[data-go]"); if (go) { $(`#set-${go.dataset.go}`, el).scrollIntoView({ behavior: "smooth" }); $$(".set-nav button", el).forEach(b => b.classList.toggle("on", b === go)); return; }
    const su = t.closest("[data-setup]"); if (su) { S.voice.setup = su.dataset.setup; S.voice.voice = VOICES[su.dataset.setup][0].id; return keepScroll(draw); }
    const vo = t.closest("[data-voice]"); if (vo) { S.voice.voice = vo.dataset.voice; keepScroll(draw); return toast(`Playing a sample · ${esc(vo.querySelector("b").textContent)}`); }
    const s = t.closest("[data-sw]"); if (s) { const [o, k] = s.dataset.sw.split("."); S[o][k] = !S[o][k]; s.classList.toggle("on", S[o][k]); return; }
    const pm = t.closest("[data-pm]"); if (pm) { S.prefs.mode = pm.dataset.pm; return keepScroll(draw); }
    const pl = t.closest("[data-pl]"); if (pl) { S.prefs.layout = pl.dataset.pl; return keepScroll(draw); }
    const a = t.closest("[data-a]")?.dataset.a;
    if (a === "call") { chatApi.startVoice(); }
    if (a === "keys") help();
    if (a === "logout") toast("Logged out (simulated)");
  });
  el.addEventListener("input", e => { if (e.target.matches("[data-speed]")) { S.voice.speed = +e.target.value; e.target.nextElementSibling.textContent = S.voice.speed.toFixed(2) + "×"; } });
  el.addEventListener("change", e => { if (e.target.matches("[data-lang]")) S.voice.lang = e.target.value; if (e.target.matches("[data-model]")) S.set.model = e.target.value; });
  const keepScroll = fn => { const y = el.scrollTop; fn(); el.scrollTop = y; };
  return { el, scrollTo: k => setTimeout(() => $(`#set-${k}`, el)?.scrollIntoView(), 30) };
}

// ---------- full screen ----------
function toggleFullscreen(force) {
  S.fs = force ?? !S.fs;
  document.body.classList.toggle("fs", S.fs);
  try { if (S.fs && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => { }); if (!S.fs && document.fullscreenElement) document.exitFullscreen?.(); } catch { }
  if (S.fs) toast(`Full screen · ${keys.ipad() ? "tap the top edge for controls · " : ""}Esc to leave`);
  visibleIds().forEach(id => views.get(id)?.onShow?.());
}
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && S.fs) toggleFullscreen(false); });

// ---------- Cmd+K palette ----------
function fuzzy(q, s) {
  if (!q) return { score: 1, html: esc(s) };
  const ql = q.toLowerCase(), sl = s.toLowerCase(); let i = 0, score = 0, last = -2; const hit = [];
  for (let j = 0; j < sl.length && i < ql.length; j++) if (sl[j] === ql[i]) { hit.push(j); score += (j === last + 1 ? 3 : 1) + (j === 0 || /[\s·§(]/.test(sl[j - 1]) ? 2 : 0); last = j; i++; }
  if (i < ql.length) return null;
  if (sl.includes(ql)) score += 10;
  let html = ""; for (let j = 0; j < s.length; j++) html += hit.includes(j) ? `<mark>${esc(s[j])}</mark>` : esc(s[j]);
  return { score: score - s.length * .02, html };
}
function commands() {
  const r = focusedReader(), A = keys.alt(), M = keys.cmd(), fl = chatApi.mode() === "floating";
  const list = [
    r && { g: "Reader", l: "Go to page…", ic: "hash", k: "G", run: () => palette("page") },
    r && { g: "Reader", l: "Contents", ic: "list-tree", k: "C", run: () => r.toggleSide("toc") },
    r && { g: "Reader", l: "Highlights", ic: "list-tree", run: () => r.toggleSide("hl") },
    r && { g: "Reader", l: "View options", sub: "zoom, layout, pages", ic: "book-open-text", k: "V", run: () => r.viewMenu() },
    r && { g: "Reader", l: "Bookmark this page", ic: "bookmark", k: "B", run: () => r.toggleBookmark() },
    r && { g: "Reader", l: "Bookmarks", ic: "bookmark", run: () => r.viewMenu() },
    r && { g: "Reader", l: "Back", sub: r.st.back.length ? `to p. ${r.label(r.st.back.at(-1))}` : "nothing to go back to", ic: "arrow-left", k: `${A}←`, run: () => r.back() },
    r && { g: "Reader", l: "Zoom in", ic: "zoom-in", k: `${M}+`, run: () => r.zoom(1.15) },
    r && { g: "Reader", l: "Zoom out", ic: "zoom-out", k: `${M}−`, run: () => r.zoom(1 / 1.15) },
    r && { g: "Reader", l: "Fit width", ic: "move-horizontal", run: () => r.setFit("width") },
    r && { g: "Reader", l: "Fit page", ic: "move-vertical", run: () => r.setFit("page") },
    r && { g: "Reader", l: r.st.layout === "two" ? "Single page" : "Two-up", ic: "columns-2", run: () => r.setLayout(r.st.layout === "two" ? "single" : "two") },
    r && { g: "Reader", l: r.st.mode === "pages" ? "Scroll mode" : "Pages mode", ic: "gallery-vertical", run: () => r.setMode(r.st.mode === "pages" ? "scroll" : "pages") },
    r && keys.ipad() && { g: "Reader", l: S.pencil ? "Hide Pencil tools" : "Pencil tools", ic: "pen-line", k: "P", run: () => ctx.togglePencil() },
    r && { g: "Reader", l: "Clear tutor marks", ic: "eraser", run: () => { for (let i = HIGHLIGHTS.length - 1; i >= 0; i--) if (HIGHLIGHTS[i].tutor) HIGHLIGHTS.splice(i, 1); r.redraw(); toast("Cleared tutor marks"); } },
    S.active.startsWith("m:") && { g: "Map", l: "Link to current page", sub: (() => { const r = sourceReader(); if (!r) return "open the book beside the map"; const s = r.lastSel && Math.abs(r.lastSel.page - r.currentPage()) <= 1; return `${s ? "selection on " : ""}p. ${r.label(s ? r.lastSel.page : r.currentPage())} · ${r.b.title}`; })(), ic: "link", run: linkCurrentPage },
    { g: "Tutor", l: chatApi.isOpen() ? "Close tutor" : "Open tutor", ic: "sparkles", k: "T", run: () => chatApi.toggle() },
    { g: "Tutor", l: "New chat", ic: "message-square-plus", k: `${A}N`, run: () => chatApi.newChat() },
    { g: "Tutor", l: "Chat history", ic: "history", k: `${A}H`, run: () => chatApi.showHistory() },
    { g: "Tutor", l: "Switch model…", sub: MODELS.find(m => m.id === (CHATS[0]?.model))?.name, ic: "cpu", run: () => palette("model") },
    { g: "Tutor", l: fl ? "Dock tutor" : "Float tutor", ic: fl ? "panel-right" : "picture-in-picture-2", k: `${A}D`, run: () => chatApi.float() },
    { g: "Tutor", l: "Minimise tutor", ic: "minus", run: () => chatApi.minimise() },
    { g: "Tutor", l: "Start voice call", ic: "audio-lines", k: `${A}V`, run: () => chatApi.startVoice() },
    { g: "Tutor", l: "End voice call", ic: "phone-off", run: () => chatApi.endVoice() },
    { g: "Tutor", l: "Ask about the page I'm on", ic: "sparkles", k: "/", run: () => chatApi.focus() },
    { g: "Tabs", l: "Open beside…", sub: "split view", ic: "columns-2", k: `${A}\\`, run: () => palette("beside") },
    S.split && { g: "Tabs", l: "Close split", ic: "square", run: () => { S.split = null; render(); } },
    S.split && { g: "Tabs", l: "Swap panes", ic: "arrow-left-right", run: () => { S.split.reverse(); S.ratio = 1 - S.ratio; render(); } },
    { g: "Tabs", l: "Close tab", ic: "x", k: keys.ipad() ? "⌘W" : `${A}W`, run: () => closeTab(S.active) },
    { g: "App", l: "Home", sub: "books, notes, maps", ic: "layout-grid", run: () => activate("home") },
    { g: "App", l: S.fs ? "Leave full screen" : "Full screen", ic: S.fs ? "minimize" : "maximize", k: S.fs ? "Esc" : "F", run: () => toggleFullscreen() },
    { g: "App", l: "New note", ic: "square-pen", run: () => newMenuAction("note") },
    { g: "App", l: "New map", ic: "waypoints", run: () => newMenuAction("map") },
    { g: "App", l: "Add book", sub: "upload a PDF", ic: "book-open", run: () => toast("Choose a PDF… (upload is simulated)") },
    { g: "App", l: "Settings", ic: "settings", k: `${M},`, run: () => openTab({ kind: "settings" }) },
    { g: "App", l: "Voice settings", ic: "audio-lines", run: () => { openTab({ kind: "settings" }); views.get("settings").scrollTo("voice"); } },
    { g: "App", l: "Keyboard shortcuts", ic: "keyboard", k: "?", run: help },
    { g: "App", l: "All projects", ic: "layout-grid", run: projectsScreen },
    { g: "App", l: "Log out", ic: "log-out", run: () => toast("Logged out (simulated)") },
  ];
  return list.filter(Boolean);
}
function newMenuAction(kind) {
  if (kind === "note") { const n = { id: "n" + Date.now(), title: "Untitled note", folder: null, edited: "Now", preview: "" }; NOTES.unshift(n); openTab({ kind: "note", ref: n.id }); }
  if (kind === "map") prompt({ title: "New map", placeholder: "Map name", ok: "Create" }).then(v => { if (v) { const m = { id: "m" + Date.now(), title: v, edited: "Now", links: 0, empty: true }; MAPS.push(m); openTab({ kind: "map", ref: m.id }); } });
}
function files() {
  return [
    ...BOOKS.map(b => ({ kind: "book", ref: b.id, l: b.title, sub: b.author, ic: "book-open" })),
    ...NOTES.map(n => ({ kind: "note", ref: n.id, l: n.title, sub: n.folder ? `Note · ${n.folder}` : "Note", ic: "square-pen" })),
    ...MAPS.map(m => ({ kind: "map", ref: m.id, l: m.title, sub: "Map", ic: "waypoints" })),
    ...COLLECTIONS.map(c => ({ kind: "coll", ref: c.id, l: c.title, sub: "Collection", ic: "library" })),
  ];
}
let palOpen = null;
function palette(mode = "all") {
  palOpen?.remove();
  const r = focusedReader();
  const ph = { all: "Search files and commands", page: `Page number as printed, e.g. 17 (PDF pages: ${r ? "39/" + r.b.pages : "#39"})`, model: "Switch model", beside: "Open beside: pick a file" }[mode];
  const el = h(`<div class="scrim" style="padding-top:12vh"><div class="palette" role="dialog" aria-label="Command palette">
    <div class="pal-in">${icon(mode === "page" ? "hash" : "search", 18)}${mode !== "all" ? `<span class="mode">${{ page: "Go to page", model: "Model", beside: "Open beside" }[mode]}</span>` : ""}<input placeholder="${esc(ph)}" spellcheck="false" autocomplete="off"></div>
    <div class="pal-list"></div>
    <div class="pal-foot"><span>${kbd("↑ ↓")} move</span><span>${kbd("↵")} open</span>${mode === "all" ? `<span>${kbd(keys.cmd() + "↵")} open beside</span>` : ""}<span>${kbd("esc")} close</span></div></div></div>`);
  document.body.appendChild(el); palOpen = el;
  const inp = $("input", el), list = $(".pal-list", el); let items = [], sel = 0;
  const close = () => { el.remove(); palOpen = null; };
  const build = () => {
    const q = inp.value.trim(); items = [];
    if (mode === "page") {
      if (r) { const n = r.b.labels ? r.b.labels.findIndex(l => l === q) + 1 : 0; const pdf = q.includes("/") ? +q.split("/")[0] : null;
        if (q) items.push({ g: "Go to", l: pdf ? `PDF page ${pdf}` : n ? `p. ${q}` : `p. ${q}`, sub: pdf ? `printed p. ${r.label(pdf)}` : n ? `PDF page ${n} of ${r.b.pages}` : "", ic: "arrow-right", run: () => { const t = pdf || n || null; if (t) r.goTo(t); else toast("No such page"); } });
        (r.b.toc || []).filter(t => !q || fuzzy(q, t.title)).slice(0, 8).forEach(t => items.push({ g: "Sections", l: t.title, sub: `p. ${r.label(t.page)}`, ic: "list-tree", run: () => r.goTo(t.page) }));
      }
    } else if (mode === "model") {
      const c = CHATS[0];
      MODELS.forEach(m => { const f = fuzzy(q, m.name); if (f) items.push({ g: "Models", l: m.name, html: f.html, sub: m.price + " per M", ic: c.model === m.id ? "check" : "cpu", run: () => { chatApi.setModel(m.id); toast(`${m.name} for this chat`); } }); });
    } else {
      const open = S.tabs;
      const pool = [];
      if (mode === "all" && r && /^\d+$/.test(q)) pool.push({ g: "Go to", l: `Go to p. ${q}`, sub: `in ${r.b.title}`, ic: "hash", run: () => { const p = r.b.labels?.indexOf(q) + 1 || +q + r.b.front; r.goTo(p); }, score: 99 });
      files().forEach(f => {
        const id = `${f.kind[0]}:${f.ref}`; const isOpen = open.some(t => t.id === id);
        pool.push({ g: mode === "beside" ? "Open beside" : isOpen ? "Open tabs" : "Files", l: f.l, sub: isOpen && mode === "all" ? "Switch to tab" : f.sub, ic: f.ic, file: f, run: (beside) => openTab(f, { beside: beside || mode === "beside" }) });
      });
      if (mode === "all") commands().forEach(c => pool.push(c));
      for (const p of pool) { const f = fuzzy(q, p.l + (p.sub && q ? "" : "")); if (!f && !(p.file && p.sub && p.sub !== "Switch to tab" && fuzzy(q, p.sub) && q.length > 2)) continue; p.html = f ? f.html : esc(p.l); p.s = (f ? f.score : 0) + (p.score || 0) + (p.g === "Open tabs" ? 2 : 0); items.push(p); }
      if (q) items.sort((a, b) => b.s - a.s);
      else { const order = ["Map", "Open tabs", "Files", "Open beside", "Reader", "Tutor", "Tabs", "App"]; items.sort((a, b) => order.indexOf(a.g) - order.indexOf(b.g)); }
    }
    sel = clamp(sel, 0, Math.max(0, items.length - 1));
    let lastG = null;
    list.innerHTML = items.length ? items.map((it, i) => { const head = !inp.value.trim() || mode !== "all" ? (it.g !== lastG ? `<div class="pal-g">${esc(it.g)}</div>` : "") : ""; lastG = it.g; return `${head}<div class="pal-i ${i === sel ? "on" : ""}" data-i="${i}">${icon(it.ic, 16)}<span class="pl">${it.html || esc(it.l)}</span>${it.sub ? `<span class="ps">${esc(it.sub)}</span>` : ""}${it.k ? kbd(it.k) : ""}</div>`; }).join("") : `<div class="pal-empty">Nothing matches “${esc(inp.value)}”</div>`;
    list.querySelector(".pal-i.on")?.scrollIntoView({ block: "nearest" });
  };
  const run = (i, beside) => { const it = items[i]; if (!it) return; close(); it.run(beside); };
  inp.oninput = () => { sel = 0; build(); };
  inp.onkeydown = e => {
    if (e.key === "ArrowDown") { sel = Math.min(items.length - 1, sel + 1); build(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); build(); e.preventDefault(); }
    else if (e.key === "Enter") { run(sel, e.metaKey || e.ctrlKey); e.preventDefault(); }
    else if (e.key === "Escape") { close(); }
    else if (e.key === "Backspace" && !inp.value && mode !== "all") { close(); palette("all"); }
    e.stopPropagation();
  };
  list.onmousemove = e => { const i = e.target.closest("[data-i]"); if (i && +i.dataset.i !== sel) { sel = +i.dataset.i; list.querySelectorAll(".pal-i").forEach(x => x.classList.toggle("on", +x.dataset.i === sel)); } };
  list.onclick = e => { const i = e.target.closest("[data-i]"); if (i) run(+i.dataset.i, e.metaKey || e.ctrlKey); };
  el.onclick = e => { if (e.target === el) close(); };
  if (mode === "page" && r && !r.b.toc) import("./reader.js").then(m => m.getToc(r.b)).then(build);
  build(); inp.focus();
}

// ---------- ? overlay ----------
function help() {
  $$(".help-scrim").forEach(x => x.remove());
  const ip = keys.ipad(), A = keys.alt(), M = keys.cmd();
  const G = [
    ["Tabs", ip ? [["Go to tab 1–9", "⌘1 … ⌘9"], ["Next / previous tab", "Ctrl+Tab ⌘⇧] ⌘⇧["], ["Close tab", "⌘W"], ["Open beside (split)", `${A}\\`]]
      : [["Go to tab 1–9", "Alt+1 … Alt+9"], ["Next / previous tab", "Alt+] / Alt+["], ["Close tab", "Alt+W"], ["Open beside (split)", "Alt+\\"]]],
    ["Find", [["Home (books, notes, maps)", "grid\u00a0button · ⌘K"], ["Files and commands", `${M}K`], ["Open a file beside", `${M}K ${M}↵`], ["This list", "?"]]],
    ["Reader", [["Show the controls", "top\u00a0edge · tap"], ["Go to page", "G"], ["Contents and highlights", "C"], ["View options", "V"], ["Bookmark this page", "B"], ["Back", `${A}←`], ["Next / previous page", "→ ← · Space"], ["Zoom", `${M}+ / ${M}−`], ["Full screen / leave", "F / Esc"]]],
    ["Tutor", [["Open / close", "T"], ["Ask about this page", "/"], ["New chat", `${A}N`], ["Chat history", `${A}H`], ["Float / dock", `${A}D`], ["Voice call", `${A}V`], ["Mute during a call", "M"]]],
    ...(ip ? [["Pencil (simulated here)", [["Pencil tools", "P"], ["Pencil double-tap: eraser ⇄ last tool", "D"], ["Pencil squeeze: tool palette", "S"], ["Undo / redo", "⌘Z / ⌘⇧Z"]]]] : []),
  ];
  const el = h(`<div class="scrim help-scrim" style="padding-top:8vh"><div class="help" role="dialog" aria-label="Keyboard shortcuts"><div class="help-h"><h3>Keyboard shortcuts</h3><span style="font-size:12px;color:var(--muted)">${ip ? "iPad keyboard" : "PC"} · switch with the dev toggle</span><button class="iconbtn" data-x>${icon("x")}</button></div>
    <div class="help-cols">${G.map(([g, rows]) => `<div class="help-g"><h4>${g}</h4>${rows.map(([l, k]) => `<div class="help-r"><span>${esc(l)}</span>${kbd(k)}</div>`).join("")}</div>`).join("")}</div></div></div>`);
  document.body.appendChild(el);
  el.onclick = e => { if (e.target === el || e.target.closest("[data-x]")) el.remove(); };
}

// ---------- hotkeys ----------
// ⌘K is caught in the capture phase so editors (Excalidraw uses it for links) can't swallow it
addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); e.stopPropagation(); palOpen ? (palOpen.remove(), palOpen = null) : palette(); }
}, true);
const typing = e => e.target.closest?.("input,textarea,select,[contenteditable=true],.excalidraw");
addEventListener("keydown", e => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key === ",") { e.preventDefault(); return openTab({ kind: "settings" }); }
  if (palOpen) return;
  // tabs: Alt+1–9 (PC), Cmd+1–9 (iPad)
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && (e.altKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); const t = S.tabs[+digit[1] - 1]; return t && activate(t.id); }
  if (e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight")) { e.preventDefault(); return cycle(e.code === "BracketLeft" ? -1 : 1); }
  if (e.metaKey && e.shiftKey && (e.code === "BracketLeft" || e.code === "BracketRight")) { e.preventDefault(); return cycle(e.code === "BracketLeft" ? -1 : 1); }
  if (e.ctrlKey && e.key === "Tab") { e.preventDefault(); return cycle(e.shiftKey ? -1 : 1); }
  if ((e.altKey && e.code === "KeyW") || (e.metaKey && e.code === "KeyW")) { e.preventDefault(); return closeTab(S.active); }
  if (e.altKey && e.code === "Backslash") { e.preventDefault(); return palette("beside"); }
  if (e.altKey && e.code === "KeyN") { e.preventDefault(); return chatApi.newChat(); }
  if (e.altKey && e.code === "KeyH") { e.preventDefault(); return chatApi.showHistory(); }
  if (e.altKey && e.code === "KeyD") { e.preventDefault(); return chatApi.float(); }
  if (e.altKey && e.code === "KeyV") { e.preventDefault(); return chatApi.startVoice(); }
  if (e.altKey && e.code === "ArrowLeft") { e.preventDefault(); return focusedReader()?.back(); }
  const r = focusedReader();
  if (mod && (e.key === "=" || e.key === "+")) { if (r) { e.preventDefault(); r.zoom(1.15); } return; }
  if (mod && e.key === "-") { if (r) { e.preventDefault(); r.zoom(1 / 1.15); } return; }
  if (mod && e.code === "KeyZ" && r && S.pencil) { e.preventDefault(); return e.shiftKey ? r.redoInk() : r.undoInk(); }
  if (e.key === "Escape") {
    if ($(".help-scrim")) return $(".help-scrim").remove();
    if (document.querySelector(".menu")) return closeMenu();
    if (r?.el.classList.contains("side-on")) return r.toggleSide();
    if (S.fs) return toggleFullscreen(false);
    return;
  }
  if (typing(e) || mod || e.altKey) return;
  const k = e.key;
  if (k === "?") return help();
  if (k === "f" || k === "F") return toggleFullscreen();
  if (k === "t" || k === "T") return chatApi.toggle();
  if (k === "/") { e.preventDefault(); return chatApi.focus(); }
  if (k === "m" && chatApi.isOpen()) { const b = document.querySelector('[data-v="mute"]'); if (b) return b.click(); }
  if (!r) return;
  if (k === "g") { e.preventDefault(); return r.focusPage(); }
  if (k === "c") return r.toggleSide("toc");
  if (k === "v") return r.viewMenu();
  if (k === "b") return r.toggleBookmark();
  if (k === "p" && keys.ipad()) return ctx.togglePencil();
  if (k === "d" && keys.ipad() && S.pencil) return r.doubleTap();
  if (k === "s" && keys.ipad() && S.pencil) { const p = r._lastPt || [innerWidth / 2, innerHeight / 2]; return r.squeeze(p[0], p[1]); }
  if (k === "ArrowRight" || k === "ArrowLeft") { if (r.st.mode === "pages") { e.preventDefault(); r.step(k === "ArrowRight" ? 1 : -1); } }
  if (k === " " && r.st.mode === "pages") { e.preventDefault(); r.step(e.shiftKey ? -1 : 1); }
});

// ---------- dev switch (outside the design) ----------
function dev() {
  const d = $("#dev");
  d.innerHTML = `<button title="Prototype switches (not part of the design)">dev</button>`;
  d.firstElementChild.onclick = () => {
    if ($(".dev-p", d)) return $(".dev-p", d).remove();
    const cur = document.body.dataset.accent || "terracotta";
    const p = h(`<div class="dev-p"><b>Prototype switches</b>
      <div class="dev-acc"><span>Accent</span>${Object.entries(ACCENTS).map(([k, l]) => `<button data-acc="${k}" class="${k === cur ? "on" : ""}" title="${l}"><i data-sw="${k}"></i>${l}</button>`).join("")}</div>
      <label><input type="checkbox" data-k="ipad" ${keys.ipad() ? "checked" : ""}> iPad mode (touch sizes, Pencil)</label>
      <label><input type="checkbox" data-k="portrait" ${document.body.classList.contains("frame-portrait") ? "checked" : ""}> iPad portrait frame (820 px)</label>
      <label><input type="checkbox" data-k="pencil" ${S.pencil ? "checked" : ""} ${keys.ipad() ? "" : "disabled"}> Pencil tools</label>
      <p>URL: ?accent=teal · ?ipad=1 · &portrait=1</p></div>`);
    d.appendChild(p);
    p.onclick = e => {
      const b = e.target.closest("[data-acc]"); if (!b) return;
      setAccent(b.dataset.acc); $$("[data-acc]", p).forEach(x => x.classList.toggle("on", x === b));
    };
    p.onchange = e => {
      const k = e.target.dataset.k, on = e.target.checked;
      if (k === "ipad") { document.body.classList.toggle("ipad", on); if (!on) S.pencil = false; }
      if (k === "portrait") document.body.classList.toggle("frame-portrait", on);
      if (k === "pencil") ctx.togglePencil();
      syncUrl(); p.remove(); dev(); refresh();
    };
  };
}
function setAccent(k) { document.body.dataset.accent = k; syncUrl(); }
function syncUrl() {
  const u = new URL(location); ["ipad", "portrait", "accent"].forEach(k => u.searchParams.delete(k));
  if (document.body.dataset.accent && document.body.dataset.accent !== "terracotta") u.searchParams.set("accent", document.body.dataset.accent);
  if (keys.ipad()) u.searchParams.set("ipad", "1"); if (document.body.classList.contains("frame-portrait")) u.searchParams.set("portrait", "1");
  history.replaceState(null, "", u);
}
function refresh() {
  render(); chatApi.relayout(); currentReaders().forEach(r => r.setInking(S.pencil));
}
// narrow layout (iPad portrait, small windows): the tutor becomes a bottom sheet
new ResizeObserver(() => {
  const narrow = $("#app").clientWidth < 900;
  if (narrow !== document.body.classList.contains("narrow")) { document.body.classList.toggle("narrow", narrow); chatApi.relayout(); }
}).observe($("#app"));

// ---------- boot ----------
document.body.classList.toggle("narrow", $("#app").clientWidth < 900);
initChat(ctx);
if (params.get("chat") === "closed" || document.body.classList.contains("narrow")) chatApi.close();
if (params.get("chat") === "float") chatApi.float();
render();
dev();
BOOKS.forEach(b => getDoc(b).catch(() => { }));
window.__lh = { S, palette, help, chatApi, toggleFullscreen, ctx, views, openTab, focusedReader };
