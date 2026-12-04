// learnhub UI sketch v1. Mock data only; nothing is saved.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const uid = () => Math.random().toString(36).slice(2, 9);

// ---------- mock book (original text) ----------
const BOOK = { id: "book", title: "Thinking in Programs", short: "Thinking in Programs", pages: 380 };
const PAGES = [
  { n: 41, html: `<h2>3 · Recursion</h2>
<p>A function is <em>recursive</em> when its definition refers to itself. That sounds circular, and it would be, if every call simply made the same call again. What saves recursion from circularity is that each call works on a smaller version of the problem, and that somewhere there is a version so small that it can be answered directly.</p>
<p>Consider the problem of adding up a list of numbers. If the list is empty, the answer is zero. Otherwise, the answer is the first number plus the sum of the rest of the list. The second sentence uses the very idea it is defining, yet nothing is circular about it: the rest of the list is always shorter than the list itself.</p>
<pre>def total(xs):
    if not xs:
        return 0
    return xs[0] + total(xs[1:])</pre>
<p>Read the function aloud and it says exactly what the paragraph above said. This is the first habit worth building: write the recursive definition in plain language before you write any code, and check that every case either answers directly or moves towards a smaller case.</p>` },
  { n: 42, html: `<h4>3.1 The two parts of every recursion</h4>
<p>Every recursive function has two kinds of case. A <strong>base case</strong> answers a problem small enough to solve on the spot. A <strong>recursive case</strong> reduces the problem and trusts the function to solve the smaller version. The trust is the part beginners find hardest, and it is the part that matters most.</p>
<p>When you read a recursive call, do not try to follow it down to the bottom. Instead, assume the call returns the right answer for the smaller problem, and ask only whether your function uses that answer correctly. This assumption is sometimes called the <em>leap of faith</em>; it is really the same reasoning as a proof by induction.</p>
<p>A missing or unreachable base case is the most common recursion bug. The function keeps calling itself on problems that never get small enough, until the program runs out of stack space. If you see a stack overflow, first look for the base case, and then check that every recursive call really moves towards it.</p>` },
  { n: 43, html: `<h4>3.2 Recursion and iteration</h4>
<p>Anything written with a loop can be written with recursion, and the other way round. The choice is about clarity, not power. A loop is often clearer when you walk through a sequence one step at a time. Recursion is often clearer when the data itself is recursive, such as a tree whose branches are smaller trees.</p>
<p>The cost of recursion is memory: each pending call keeps a frame on the stack until it returns. A loop that runs a million times uses constant space, while a naive recursion a million calls deep needs a million frames. Some languages remove this cost for <em>tail calls</em>, where the recursive call is the very last thing a function does; many popular languages do not.</p>
<pre>def total_iter(xs):
    acc = 0
    for x in xs:
        acc += x
    return acc</pre>
<p>Compare this with <code>total</code> from the start of the chapter. The loop keeps a running total in a variable; the recursive version keeps it implicitly, in the chain of pending additions waiting on the stack.</p>` },
  { n: 44, html: `<h4>3.3 Recursion on trees</h4>
<p>A tree is either empty or a node holding a value and a list of subtrees. This definition is recursive, and functions over trees follow its shape almost mechanically: handle the empty tree, then combine the node's value with the results for its subtrees.</p>
<pre>def size(tree):
    if tree is None:
        return 0
    return 1 + sum(size(t) for t in tree.children)</pre>
<p>Notice that the function needs no explicit stack and no bookkeeping. The structure of the code mirrors the structure of the data, which is why recursion is the natural tool here. Writing the same function with a loop requires you to manage the stack of unvisited subtrees yourself.</p>
<p><strong>Exercise 3.1.</strong> Write a recursive function <code>depth(tree)</code> that returns the length of the longest path from the root to a leaf. State the base case in words before writing code.</p>` },
  { n: 45, html: `<h4>3.4 Divide and conquer</h4>
<p>Some problems become easier when split into halves. To sort a list, split it in two, sort each half, and merge the two sorted halves. The merge step is simple because both halves are already in order. This strategy, called <em>divide and conquer</em>, turns a hard problem into two smaller copies of itself plus a cheap combining step.</p>
<p>The running time of such algorithms follows from the same recursive structure. If splitting and merging take time proportional to the length of the list, and the list is halved at each level, there are about log₂ n levels, each doing about n work, for a total of roughly n log n.</p>
<p><strong>Exercise 3.2.</strong> Explain in your own words why merge sort needs a base case for lists of length one, and what goes wrong without it.</p>` },
];

// ---------- state ----------
const S = {
  tabs: [
    { id: "t-book", type: "book", title: "Thinking in Programs" },
    { id: "t-map", type: "map", title: "Map: Overview" },
  ],
  active: "t-book",
  anns: [], // {id, color, text, page, author, comment}
  notes: [
    { id: "n-ch2", title: "Ch.2 summary: functions", attached: "p.18", by: "ai", pages: ["flow"] },
  ],
  back: [],
  mode: "select",
  strategy: "Guided",
  quote: null,
  zoom: 1,
  strokes: {}, // key -> [[{x,y,p}]]
  aiActions: {},
  mapName: "overview",
};

// ---------- tabs ----------
function renderTabs() {
  const icon = { book: "📖", note: "📝", map: "🗺", canvas: "🖼" };
  $("#tabs").innerHTML = S.tabs.map(t => `<button class="tab ${t.id === S.active ? "on" : ""}" data-id="${t.id}">${icon[t.type]} ${t.title}${t.type !== "book" ? ' <span class="x" data-close="' + t.id + '">✕</span>' : ""}</button>`).join("");
}
$("#tabs").addEventListener("click", e => {
  const close = e.target.dataset.close;
  if (close) { S.tabs = S.tabs.filter(t => t.id !== close); if (S.active === close) S.active = "t-book"; showActive(); return; }
  const b = e.target.closest(".tab"); if (b) { S.active = b.dataset.id; showActive(); }
});
function openTab(tab) {
  if (!S.tabs.find(t => t.id === tab.id)) S.tabs.push(tab);
  S.active = tab.id; showActive();
}
function showActive() {
  renderTabs();
  const t = S.tabs.find(t => t.id === S.active);
  for (const v of ["book", "note", "map", "canvas"]) $("#view-" + v).hidden = v !== t.type;
  $("#modeSwitch").style.visibility = (t.type === "book" || t.type === "canvas") ? "visible" : "hidden";
  if (t.type === "note") renderNote(t.ref);
  if (t.type === "map") renderMap();
  if (t.type === "canvas") renderCanvas();
}

// ---------- book ----------
function renderBook() {
  $("#pages").innerHTML = PAGES.map(p => `<div class="page" data-page="${p.n}">${p.html}<div class="pno">${p.n}</div><canvas class="ink" data-key="p${p.n}"></canvas></div>`).join("");
  $$(".page canvas.ink").forEach(setupInk);
}
const scroller = () => $("#scroller");
function currentPage() {
  const top = scroller().getBoundingClientRect().top + 80;
  let cur = PAGES[0].n;
  for (const el of $$(".page")) if (el.getBoundingClientRect().top <= top) cur = +el.dataset.page;
  return cur;
}
function updatePageInfo() { const p = currentPage(); $("#pageInfo").textContent = `p. ${p} / ${BOOK.pages}`; $("#tutorPage").textContent = p; }
$("#scroller").addEventListener("scroll", () => requestAnimationFrame(updatePageInfo));

function navigateTo(el, { flash = true } = {}) {
  if (S.active !== "t-book") { S.active = "t-book"; showActive(); }
  S.back.push(scroller().scrollTop); $("#backBtn").disabled = false;
  const sr = scroller().getBoundingClientRect(), r = el.getBoundingClientRect();
  scroller().scrollTo({ top: scroller().scrollTop + r.top - sr.top - 120, behavior: "smooth" });
  if (flash && el.tagName === "MARK") { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
}
$("#backBtn").onclick = () => { const y = S.back.pop(); if (y != null) scroller().scrollTo({ top: y, behavior: "smooth" }); $("#backBtn").disabled = !S.back.length; };
function setZoom(z) { S.zoom = Math.max(.6, Math.min(2, z)); $("#pages").style.zoom = S.zoom; $("#zoomLbl").textContent = Math.round(S.zoom * 100) + "%"; $$(".page canvas.ink").forEach(c => sizeInk(c)); }
$("#zoomIn").onclick = () => setZoom(S.zoom + .2); $("#zoomOut").onclick = () => setZoom(S.zoom - .2);

// find a phrase inside a page and return a Range
function findRange(pageN, phrase) {
  const root = $(`.page[data-page="${pageN}"]`);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let nodes = [], text = "";
  while (walker.nextNode()) { nodes.push([walker.currentNode, text.length]); text += walker.currentNode.data; }
  const i = text.indexOf(phrase); if (i < 0) return null;
  const at = off => { for (let k = nodes.length - 1; k >= 0; k--) if (nodes[k][1] <= off) return [nodes[k][0], off - nodes[k][1]]; };
  const r = document.createRange(); const [sn, so] = at(i); const [en, eo] = at(i + phrase.length);
  r.setStart(sn, so); r.setEnd(en, eo); return r;
}
// wrap every text node inside a range in <mark>
function wrapRange(range, cls, id) {
  const marks = [];
  const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentNode;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = []; while (walker.nextNode()) if (range.intersectsNode(walker.currentNode)) texts.push(walker.currentNode);
  for (let t of texts) {
    let s = 0, e = t.data.length;
    if (t === range.startContainer) s = range.startOffset;
    if (t === range.endContainer) e = range.endOffset;
    if (e <= s || !t.data.slice(s, e).trim()) continue;
    if (t.parentNode.closest("pre") && t.parentNode.tagName !== "PRE") {}
    const mid = t.splitText(s); mid.splitText(e - s);
    const m = document.createElement("mark"); m.className = cls; m.dataset.id = id;
    mid.parentNode.insertBefore(m, mid); m.appendChild(mid); marks.push(m);
  }
  return marks;
}
function unwrap(id) { $$(`mark[data-id="${id}"]`).forEach(m => { m.replaceWith(...m.childNodes); }); $$(".page p").forEach(p => p.normalize()); }
function addAnnotation({ range, color, author = "user", comment = "" }) {
  const id = uid(); const text = range.toString().trim();
  const pageEl = (range.startContainer.parentElement || range.startContainer).closest(".page");
  const page = +pageEl.dataset.page;
  const marks = wrapRange(range, (author === "ai" ? "ai" : color) + (comment ? " has-comment" : ""), id);
  S.anns.push({ id, color: author === "ai" ? "ai" : color, text, page, author, comment });
  if (!$("#drawer").hidden && S.drawer === "highlights") openDrawer("highlights");
  return { id, marks };
}

// ---------- selection menu ----------
let selRange = null;
function onSelection() {
  const sel = getSelection();
  if (S.mode !== "select" || !sel.rangeCount || sel.isCollapsed) { $("#selMenu").hidden = true; return; }
  const r = sel.getRangeAt(0);
  if (!$("#pages").contains(r.commonAncestorContainer)) { $("#selMenu").hidden = true; return; }
  selRange = r.cloneRange();
  const rect = r.getBoundingClientRect(), m = $("#selMenu");
  m.hidden = false;
  const touch = matchMedia("(pointer: coarse)").matches; // iOS shows its own callout above, so go below
  const top = touch ? rect.bottom + 12 : rect.top - m.offsetHeight - 10;
  m.style.top = Math.min(innerHeight - m.offsetHeight - 50, Math.max(56, top)) + "px";
  m.style.left = Math.min(innerWidth - m.offsetWidth - 8, Math.max(8, rect.left + rect.width / 2 - m.offsetWidth / 2)) + "px";
}
let selTimer; document.addEventListener("selectionchange", () => { clearTimeout(selTimer); selTimer = setTimeout(onSelection, 180); });
$$("#selMenu .dot").forEach(d => d.onclick = () => { if (!selRange) return; addAnnotation({ range: selRange, color: d.dataset.color }); getSelection().removeAllRanges(); $("#selMenu").hidden = true; });
$("#selComment").onclick = () => {
  if (!selRange) return; const r = selRange; const rect = r.getBoundingClientRect();
  $("#selMenu").hidden = true;
  showPopover(rect, `<b>Comment</b><textarea id="cmt" placeholder="Your note on this passage…"></textarea><div class="row"><button data-act="cancel">Cancel</button><button class="primary" data-act="ok">Save</button></div>`, act => {
    if (act === "ok") { addAnnotation({ range: r, color: "yellow", comment: $("#cmt").value }); getSelection().removeAllRanges(); }
  });
  setTimeout(() => $("#cmt").focus(), 30);
};
$("#selAsk").onclick = () => askAbout(selRange);
function askAbout(range) {
  if (!range) return;
  const pageEl = (range.startContainer.parentElement || range.startContainer).closest(".page");
  S.quote = { text: range.toString().trim(), page: +pageEl.dataset.page };
  $("#selMenu").hidden = true; getSelection().removeAllRanges();
  setTutor(true); renderQuote(); $("#input").focus();
}
function renderQuote() {
  $("#quoteSlot").innerHTML = S.quote ? `<div class="quotecard">“${trunc(S.quote.text, 160)}” <span class="muted small">p.${S.quote.page}</span><button class="x" id="qx">✕</button></div>` : "";
  if (S.quote) $("#qx").onclick = () => { S.quote = null; renderQuote(); };
}
const trunc = (s, n) => s.length > n ? s.slice(0, n - 1) + "…" : s;

// clicking a mark: popover with its actions
$("#pages").addEventListener("click", e => {
  const m = e.target.closest("mark"); if (!m || S.mode !== "select" || !getSelection().isCollapsed) return;
  const a = S.anns.find(x => x.id === m.dataset.id); if (!a) return;
  showPopover(m.getBoundingClientRect(), `<div class="muted small">${a.author === "ai" ? "✦ Highlighted by the tutor" : "Your highlight"} · p.${a.page}</div>
    ${a.comment ? `<p style="margin:6px 0">${a.comment}</p>` : ""}
    <div class="row"><button data-act="ask">✦ Ask</button><button data-act="del">Remove</button></div>`, act => {
    if (act === "del") { unwrap(a.id); S.anns = S.anns.filter(x => x !== a); }
    if (act === "ask") { const r = document.createRange(); const ms = $$(`mark[data-id="${a.id}"]`); r.setStartBefore(ms[0]); r.setEndAfter(ms.at(-1)); askAbout(r); }
  });
});

// ---------- popover / toast ----------
function showPopover(rect, html, cb) {
  const p = $("#popover"); p.innerHTML = html; p.hidden = false;
  p.style.top = Math.min(innerHeight - p.offsetHeight - 10, rect.bottom + 8) + "px";
  p.style.left = Math.min(innerWidth - 290, Math.max(8, rect.left)) + "px";
  p.onclick = e => { const act = e.target.dataset.act; if (!act) return; cb && cb(act); p.hidden = true; };
}
document.addEventListener("pointerdown", e => { if (!e.target.closest("#popover") && !e.target.closest("#selMenu")) $("#popover").hidden = true; });
function toast(html, ms = 3500) { const t = $("#toast"); t.innerHTML = html; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, ms); }

// ---------- tutor ----------
function setTutor(on) { document.body.classList.toggle("tutor-off", !on); $("#aiToggle").classList.toggle("on", on); }
$("#aiToggle").onclick = () => setTutor(document.body.classList.contains("tutor-off"));
$("#strategyBtn").onclick = e => {
  const opts = [["Guided", "explains, checks understanding, suggests what to read next"], ["Low-energy", "short answers, no quizzes; for tired days"], ["Socratic", "answers with questions; you do the thinking"], ["Review", "quizzes you on what you've read"]];
  showPopover(e.target.getBoundingClientRect(), `<b>How should the tutor teach?</b>` + opts.map(([n, d]) => `<div class="item" data-act="${n}"><b data-act="${n}">${n}</b><div class="meta" data-act="${n}">${d}</div></div>`).join(""), act => { S.strategy = act; $("#strategyBtn").textContent = act + " ▾"; addMsg("ai", `<p class="muted small">Switched to <b>${act}</b>.</p>`); });
};
$("#newChat").onclick = () => { $("#chat").innerHTML = ""; greet(); };
function addMsg(who, html) { const d = document.createElement("div"); d.className = "msg " + who; d.innerHTML = html; $("#chat").appendChild(d); $("#chat").scrollTop = 1e9; return d; }
function addAction(icon, text, { undo, open } = {}) {
  const id = uid();
  const d = addMsg("ai", `<div class="action" id="act-${id}"><span class="ic">${icon}</span><span class="t">${text}</span>${open ? '<button data-open>Open</button>' : ""}${undo ? '<button data-undo>Undo</button>' : ""}</div>`);
  const el = d.querySelector(".action");
  if (undo) el.querySelector("[data-undo]").onclick = () => { undo(); el.classList.add("undone"); el.querySelector("[data-undo]").remove(); };
  if (open) el.querySelector("[data-open]").onclick = open;
  return el;
}
function greet() {
  addMsg("ai", `<p>Hi! You're on <b>chapter 3, Recursion</b>. Last time you finished chapter 2 and said base cases still felt slippery.</p>
  <div class="suggest"><button data-say="Where should I start in this chapter?">Where do I start?</button><button data-say="Quiz me on chapter 2">Quiz me on ch.2</button><button data-say="Explain the leap of faith simply">Explain “leap of faith”</button></div>`);
}
$("#chat").addEventListener("click", e => {
  const say = e.target.dataset.say; if (say) { send(say); return; }
  const c = e.target.closest(".cite"); if (c) { const r = findRange(+c.dataset.page, c.dataset.q); if (r) { const id = uid(); const ms = wrapRange(r, "ai", id); S.anns.push({ id, color: "ai", text: c.dataset.q, page: +c.dataset.page, author: "ai" }); navigateTo(ms[0]); } }
});
$("#composer").onsubmit = e => { e.preventDefault(); const v = $("#input").value.trim(); if (v || S.quote) send(v || "Explain this"); };
$("#input").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer").requestSubmit(); } });
$("#input").addEventListener("input", e => { e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; });

function send(text) {
  const q = S.quote; S.quote = null; renderQuote(); $("#input").value = ""; $("#input").style.height = "auto";
  addMsg("user", (q ? `<div class="quote">“${trunc(q.text, 140)}” · p.${q.page}</div>` : "") + escapeHtml(text));
  const typing = addMsg("ai", `<span class="typing">✦ thinking…</span>`);
  setTimeout(() => { typing.remove(); reply(text, q); }, 900);
}
const escapeHtml = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

function aiHighlight(page, phrase) {
  const r = findRange(page, phrase); if (!r) return null;
  const { id, marks } = addAnnotation({ range: r, author: "ai" });
  return { id, marks };
}
function reply(text, q) {
  const t = text.toLowerCase();
  if (q || t.includes("leap")) {
    addMsg("ai", `<p>Short version: when you hit a recursive call, <b>don't trace it</b>. Pretend it already works for the smaller input, and only check that <i>your</i> step uses that answer correctly. It's the same move as the induction step in a proof.</p>
    <p>The book says it directly on the previous page. I've highlighted it and moved you there:</p>`);
    const h = aiHighlight(42, "assume the call returns the right answer for the smaller problem");
    if (h) {
      const y = scroller().scrollTop; navigateTo(h.marks[0]);
      addAction("🖍", `Highlighted “assume the call returns the right answer…” on <span class="cite" data-page="42" data-q="assume the call returns the right answer for the smaller problem">p.42</span>`, { undo: () => { unwrap(h.id); S.anns = S.anns.filter(a => a.id !== h.id); } });
      addAction("↪", `Moved your view to p.42`, { undo: () => scroller().scrollTo({ top: y, behavior: "smooth" }) });
    }
    addMsg("ai", `<p>Check: in <code>total(xs[1:])</code>, what are you allowed to assume it returns?</p>
      <div class="suggest"><button data-say="It returns the sum of the rest of the list">The sum of the rest</button><button data-say="Make me a note comparing recursion and iteration">Make a note on recursion vs loops</button></div>`);
    return;
  }
  if (t.includes("sum of the rest")) {
    addMsg("ai", `<p>Exactly. So <code>xs[0] + total(xs[1:])</code> is correct as long as the base case is right. You've got the leap of faith. I've noted in your memory that base cases are getting clearer.</p>`);
    addAction("🧠", `Updated memory: “base cases: improving (ch.3)”`, { undo: () => {} , open: () => openDrawer("memory") });
    return;
  }
  if (t.includes("note")) {
    const note = { id: "n-" + uid(), title: "Recursion vs iteration", attached: "p.43", by: "ai", pages: ["flow", "canvas"] };
    S.notes.push(note); addMarginMarker(43, note);
    addMsg("ai", `<p>Done. I wrote a one-page note and attached it to §3.2 on p.43 (look for the 📝 in the margin). I also added a blank canvas page to it for your own sketch.</p>`);
    addAction("📝", `Created note “Recursion vs iteration”, attached to p.43`, { open: () => openNote(note), undo: () => { S.notes = S.notes.filter(n => n !== note); $$(`.margin-marker[data-note="${note.id}"]`).forEach(m => m.remove()); S.tabs = S.tabs.filter(x => x.ref !== note.id); showActive(); } });
    return;
  }
  if (t.includes("start")) {
    addMsg("ai", `<p>Read §3.1 (p.42) carefully; it's the core. Skim §3.2, then do Exercise 3.1 on p.44 by hand before reading §3.4. I'd skip the tail-call paragraph for now.</p>`);
    const h = aiHighlight(44, "Exercise 3.1.");
    if (h) addAction("🖍", `Marked <span class="cite" data-page="44" data-q="Exercise 3.1.">Exercise 3.1 (p.44)</span> as your next stop`, { undo: () => { unwrap(h.id); S.anns = S.anns.filter(a => a.id !== h.id); } });
    return;
  }
  if (t.includes("quiz")) {
    addMsg("ai", `<p>Q1 of 3 (ch.2): what's the difference between a <i>parameter</i> and an <i>argument</i>? Answer in your own words.</p>`);
    return;
  }
  addMsg("ai", `<p>(Mock tutor.) In the real app I'd answer using the page you're on, p.${currentPage()}, and cite it like <span class="cite" data-page="43" data-q="The choice is about clarity, not power.">p.43</span>. Tap a citation to jump there.</p>`);
}

function addMarginMarker(page, note) {
  const pg = $(`.page[data-page="${page}"]`); const r = findRange(page, "Recursion and iteration") || findRange(page, "loop");
  const m = document.createElement("div"); m.className = "margin-marker"; m.textContent = "📝"; m.title = note.title; m.dataset.note = note.id;
  const top = r ? r.getBoundingClientRect().top - pg.getBoundingClientRect().top : 60; m.style.top = (top / S.zoom - 4) + "px";
  m.onclick = () => openNote(note); pg.appendChild(m);
}

// ---------- drawers ----------
function openDrawer(name) {
  S.drawer = name; $("#drawer").hidden = false;
  $$("#rail button").forEach(b => b.classList.toggle("on", b.dataset.drawer === name));
  const titles = { library: "Library", highlights: "Highlights & comments", notes: "Notes", maps: "Maps", collections: "Lists", memory: "What the tutor knows" };
  $("#drawerTitle").textContent = titles[name];
  const body = $("#drawerBody");
  if (name === "library") body.innerHTML = `
    <div class="item" data-go="book"><b>📖 Thinking in Programs</b><div class="meta">380 pages · you're on p.${currentPage()} · 12 highlights</div></div>
    <div class="item"><b>📄 Notes on stack frames (paper)</b><div class="meta">14 pages · not started</div></div>
    <button class="addbtn">＋ Upload PDF</button>`;
  if (name === "highlights") {
    const f = S.hlFilter || "all";
    const list = S.anns.filter(a => f === "all" || (f === "mine" ? a.author === "user" : a.author === "ai"));
    body.innerHTML = `<div class="filters">${["all", "mine", "tutor"].map(k => `<button class="chip ${f === k ? "on" : ""}" data-f="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join("")}</div>` +
      (list.length ? list.map(a => `<div class="item" data-ann="${a.id}"><span class="sw" style="background:${a.author === "ai" ? "rgba(112,72,232,.4)" : `var(--hl-${a.color})`}"></span>${trunc(a.text, 110)}${a.comment ? `<div style="margin-top:4px">💬 ${a.comment}</div>` : ""}<div class="meta">p.${a.page} · ${a.author === "ai" ? "✦ tutor" : "you"}</div></div>`).join("")
        : `<p class="muted small" style="padding:10px">Nothing yet. Select text in the book and pick a colour.</p>`);
  }
  if (name === "notes") body.innerHTML = S.notes.map(n => `<div class="item" data-note="${n.id}"><b>📝 ${n.title}</b><div class="meta">attached to ${n.attached} · ${n.by === "ai" ? "✦ tutor" : "you"} · ${n.pages.length} page${n.pages.length > 1 ? "s" : ""}</div></div>`).join("") +
    `<div class="item" data-canvas="1"><b>🖼 Exercise 3.1 (handwritten)</b><div class="meta">canvas page · attached to p.44</div></div><button class="addbtn" data-newnote>＋ New note</button>`;
  if (name === "maps") body.innerHTML = `<div class="item" data-map="overview"><b>🗺 Overview</b><div class="meta">whole book · 7 nodes</div></div><div class="item" data-map="ch3"><b>🗺 Chapter 3: Recursion</b><div class="meta">submap · 6 nodes</div></div><button class="addbtn">＋ New map</button>`;
  if (name === "collections") body.innerHTML = `<div class="drawer-section">Terms (12) · kept by the tutor</div>` +
    [["base case", "the input small enough to answer directly", 42], ["recursive case", "reduces the problem and calls itself", 42], ["leap of faith", "assume the smaller call is right", 42], ["tail call", "recursive call as the very last step", 43], ["divide and conquer", "split, solve halves, combine", 45]]
      .map(([t, d, p]) => `<div class="item" data-jump="${p}"><b>${t}</b> — ${d}<div class="meta">first seen p.${p}</div></div>`).join("") + `<div class="drawer-section">Other lists</div><div class="item muted">＋ New list (vocabulary, formulas…)</div>`;
  if (name === "memory") body.innerHTML = `<div class="item" style="cursor:default;font-family:ui-monospace,monospace;font-size:12px;white-space:pre-wrap">## Goal
Finish chapters 3–5 by January; exercises by hand.

## How I learn
- prefers short explanations, then an example
- likes being quizzed at the end of a section

## Concepts
| concept | status |
| functions, scope | solid |
| base cases | improving (ch.3) |
| recursion on trees | not yet |</div><p class="muted small" style="padding:0 10px">MEMORY.md in the project. You can edit it; the tutor keeps it tidy.</p>`;
}
$$("#rail button").forEach(b => b.onclick = () => { if (S.drawer === b.dataset.drawer && !$("#drawer").hidden) closeDrawer(); else openDrawer(b.dataset.drawer); });
$("#drawerClose").onclick = closeDrawer;
function closeDrawer() { $("#drawer").hidden = true; S.drawer = null; $$("#rail button").forEach(b => b.classList.remove("on")); }
$("#drawerBody").addEventListener("click", e => {
  const el = e.target.closest("[data-f],[data-ann],[data-note],[data-map],[data-jump],[data-go],[data-canvas],[data-newnote]"); if (!el) return;
  if (el.dataset.f) { S.hlFilter = el.dataset.f; openDrawer("highlights"); return; }
  if (el.dataset.ann) { const m = $(`mark[data-id="${el.dataset.ann}"]`); if (m) navigateTo(m); }
  if (el.dataset.note) openNote(S.notes.find(n => n.id === el.dataset.note));
  if (el.dataset.map) { S.mapName = el.dataset.map; openTab({ id: "t-map", type: "map", title: "Map: " + (el.dataset.map === "ch3" ? "Ch.3" : "Overview") }); }
  if (el.dataset.jump) navigateTo($(`.page[data-page="${el.dataset.jump}"] h4, .page[data-page="${el.dataset.jump}"] h2`), { flash: false });
  if (el.dataset.go) { S.active = "t-book"; showActive(); }
  if (el.dataset.canvas) openTab({ id: "t-canvas", type: "canvas", title: "Exercise 3.1" });
  if (el.dataset.newnote) { const n = { id: "n-" + uid(), title: "Untitled note", attached: "—", by: "user", pages: ["flow"] }; S.notes.push(n); openNote(n); }
  if (matchMedia("(max-width: 1000px)").matches) closeDrawer();
});

// ---------- note view ----------
function openNote(note) { openTab({ id: "t-" + note.id, type: "note", title: note.title, ref: note.id }); }
function renderNote(ref) {
  const n = S.notes.find(x => x.id === ref); if (!n) return;
  const body = n.title === "Recursion vs iteration" ? `
    <p>Both express repetition. Pick by <b>clarity</b>, not power (<span class="cite" data-page="43" data-q="The choice is about clarity, not power.">p.43</span>).</p>
    <ul><li><b>Loop:</b> walking a sequence step by step; constant memory.</li>
    <li><b>Recursion:</b> data that is itself recursive (trees); each pending call costs a stack frame, so depth <span class="math">d</span> needs <span class="math">O(d)</span> memory.</li>
    <li>Tail calls can remove that cost, but many languages don't do it.</li></ul>
    <p><b>Your check:</b> rewrite <code>size(tree)</code> from p.44 with a loop. What do you have to keep track of yourself?</p>`
    : n.title === "Untitled note" ? `<p class="muted">Start typing… (in the real app: Markdown with math, code and images; the tutor can edit it too)</p>`
    : `<p>Functions take <b>parameters</b>; calls pass <b>arguments</b>. A function's local names live only during the call (<span class="cite" data-page="41" data-q="A function is">p.18</span>).</p>`;
  $("#view-note").innerHTML = `<div class="doc-scroll"><div class="doc" contenteditable="${n.by === "user"}">
    <h1>${n.title}</h1>
    <div class="attached">${n.by === "ai" ? '<span class="by-ai">✦ written by the tutor</span> ·' : ""} attached to <span class="cite" data-page="43" data-q="Recursion and iteration">${BOOK.short}, ${n.attached}</span> · <button class="ghost small">＋ attach to passage</button></div>
    ${body}
    <div class="doc-pages">Pages: <button class="chip on">1 · text</button>${n.pages.includes("canvas") ? '<button class="chip" data-opencanvas>2 · canvas</button>' : ""}<button class="chip">＋ page</button></div>
  </div></div>`;
  $("#view-note").onclick = e => {
    const c = e.target.closest(".cite"); if (c) { const r = findRange(+c.dataset.page, c.dataset.q); if (r) { const ms = wrapRange(r, "ai", uid()); navigateTo(ms[0]); } }
    if (e.target.dataset.opencanvas !== undefined) openTab({ id: "t-canvas", type: "canvas", title: "Recursion vs iteration · p.2" });
  };
}

// ---------- canvas page ----------
let canvasBuilt = false;
function renderCanvas() {
  if (canvasBuilt) return; canvasBuilt = true;
  $("#view-canvas").innerHTML = `<div class="canvas-wrap"><div class="canvas-page">
    <div class="cel" style="left:40px;top:36px;width:420px"><b>Exercise 3.1</b>: depth(tree)<br><span class="muted small">Base case first, in words.</span></div>
    <div class="cel snip" style="left:420px;top:120px;width:310px">“Write a recursive function depth(tree) that returns the length of the longest path from the root to a leaf.”<div class="src">↗ Thinking in Programs, p.44</div></div>
    <div class="cel" style="left:40px;top:300px;width:340px;font-family:ui-monospace,monospace;font-size:13px;white-space:pre">def depth(tree):
    if tree is None:
        return 0
    return 1 + max(depth(t)
        for t in tree.children)</div>
    <div class="cel" style="left:440px;top:330px;width:280px;color:var(--ai);font-size:13px">✦ Tutor: what happens for a leaf whose children list is empty? (max of nothing)</div>
    <canvas class="ink" data-key="canvas"></canvas></div></div>`;
  setupInk($("#view-canvas canvas.ink"));
  // drag elements in select mode
  $$("#view-canvas .cel").forEach(el => {
    el.onpointerdown = e => {
      if (S.mode !== "select") return; e.preventDefault(); el.setPointerCapture(e.pointerId);
      const sx = e.clientX - el.offsetLeft, sy = e.clientY - el.offsetTop;
      el.onpointermove = m => { el.style.left = (m.clientX - sx) + "px"; el.style.top = (m.clientY - sy) + "px"; };
      el.onpointerup = () => { el.onpointermove = null; };
    };
    el.onclick = () => { if (el.classList.contains("snip")) { const r = findRange(44, "Write a recursive function"); if (r) navigateTo(wrapRange(r, "ai", uid())[0]); } };
  });
}

// ---------- map view ----------
const MAPS = {
  overview: { nodes: [
    { id: "a", x: 80, y: 80, label: "1 · Values & expressions", page: 1 },
    { id: "b", x: 80, y: 220, label: "2 · Functions", page: 18 },
    { id: "c", x: 380, y: 220, label: "3 · Recursion", sub: "ch3" },
    { id: "d", x: 680, y: 220, label: "4 · Data structures", page: 61 },
    { id: "e", x: 380, y: 380, label: "5 · Algorithms", page: 88 },
    { id: "f", x: 680, y: 380, label: "Trees", page: 44 },
    { id: "g", x: 80, y: 380, label: "Exercises I struggled with", note: true },
  ], edges: [["a", "b"], ["b", "c", "builds on"], ["c", "d"], ["c", "e", "used in"], ["d", "f"], ["c", "f", "natural fit"]] },
  ch3: { nodes: [
    { id: "a", x: 300, y: 60, label: "Recursion", page: 41, q: "A function is" },
    { id: "b", x: 80, y: 200, label: "Base case", page: 42, q: "base case" },
    { id: "c", x: 520, y: 200, label: "Leap of faith", page: 42, q: "leap of faith" },
    { id: "d", x: 80, y: 340, label: "vs iteration", page: 43, q: "Recursion and iteration" },
    { id: "e", x: 520, y: 340, label: "Trees", page: 44, q: "A tree is either empty" },
    { id: "f", x: 300, y: 460, label: "Divide & conquer", page: 45, q: "divide and conquer" },
  ], edges: [["a", "b", "needs"], ["a", "c", "read with"], ["a", "d"], ["a", "e", "shines on"], ["e", "f"], ["c", "f"]] },
};
function renderMap() {
  const m = MAPS[S.mapName]; const W = 190, H = 46;
  const byId = Object.fromEntries(m.nodes.map(n => [n.id, n]));
  const crumbs = S.mapName === "ch3" ? `<tspan class="edge-label">Overview › </tspan>Chapter 3` : "Overview";
  $("#view-map").innerHTML = `<div style="position:relative;flex:1;display:flex"><svg id="mapsvg" viewBox="0 0 900 560">
    <text x="20" y="30" font-size="14" font-weight="600" id="crumb" style="cursor:pointer">${crumbs}</text>
    ${m.edges.map(([a, b, l]) => { const A = byId[a], B = byId[b]; const x1 = A.x + W / 2, y1 = A.y + H / 2, x2 = B.x + W / 2, y2 = B.y + H / 2; return `<line class="edge" data-e="${a}-${b}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>${l ? `<text class="edge-label" x="${(x1 + x2) / 2 + 4}" y="${(y1 + y2) / 2 - 4}">${l}</text>` : ""}`; }).join("")}
    ${m.nodes.map(n => `<g class="node ${n.sub ? "sub" : ""}" data-id="${n.id}" transform="translate(${n.x},${n.y})"><rect width="${W}" height="${H}" rx="10"/><text x="14" y="28">${n.label}</text><text x="${W - 22}" y="28" fill="#999" font-size="12">${n.sub ? "⤵" : n.note ? "📝" : "↗"}</text></g>`).join("")}
  </svg><div class="maphint">Tap a node to open its passage · ⤵ opens a submap · drag to rearrange · in the real app you can also sketch here and the tutor can add nodes</div></div>`;
  $("#crumb").onclick = () => { S.mapName = "overview"; renderMap(); renderTabs(); };
  const svg = $("#mapsvg");
  $$(".node", svg).forEach(g => {
    const n = byId[g.dataset.id]; let moved = false;
    g.onpointerdown = e => {
      g.setPointerCapture(e.pointerId); moved = false; const pt = svg.createSVGPoint();
      const toSvg = ev => { pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
      const s = toSvg(e), ox = n.x, oy = n.y;
      g.onpointermove = ev => { const p = toSvg(ev); if (Math.abs(p.x - s.x) + Math.abs(p.y - s.y) > 4) moved = true; n.x = ox + p.x - s.x; n.y = oy + p.y - s.y; g.setAttribute("transform", `translate(${n.x},${n.y})`); m.edges.forEach(([a, b]) => { if (a === n.id || b === n.id) { const l = $(`[data-e="${a}-${b}"]`, svg); const A = byId[a], B = byId[b]; l.setAttribute("x1", A.x + W / 2); l.setAttribute("y1", A.y + H / 2); l.setAttribute("x2", B.x + W / 2); l.setAttribute("y2", B.y + H / 2); } }); };
      g.onpointerup = () => { g.onpointermove = null; if (!moved) tapNode(n); };
    };
  });
}
function tapNode(n) {
  if (n.sub) { S.mapName = n.sub; const t = S.tabs.find(t => t.type === "map"); if (t) t.title = "Map: Ch.3"; renderTabs(); renderMap(); return; }
  if (n.note) { openDrawer("notes"); return; }
  if (n.page >= 41 && n.page <= 45) { const r = n.q && findRange(n.page, n.q); S.active = "t-book"; showActive(); setTimeout(() => navigateTo(r ? wrapRange(r, "ai", uid())[0] : $(`.page[data-page="${n.page}"]`), { flash: !!r }), 50); }
  else toast(`Would open ${BOOK.short}, p.${n.page} (not in this mock)`);
}

// ---------- ink (mock of PencilKit) ----------
function sizeInk(c) { const r = c.getBoundingClientRect(); const dpr = devicePixelRatio || 1; c.width = Math.max(1, r.width * dpr); c.height = Math.max(1, r.height * dpr); redrawInk(c); }
function redrawInk(c) {
  const ctx = c.getContext("2d"); ctx.clearRect(0, 0, c.width, c.height);
  for (const s of S.strokes[c.dataset.key] || []) drawStroke(ctx, c, s);
}
function drawStroke(ctx, c, s) {
  ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#1c3faa";
  for (let i = 1; i < s.length; i++) { ctx.lineWidth = (1.2 + 2.2 * (s[i].p || .5)) * (c.width / c.getBoundingClientRect().width) * S.zoom; ctx.beginPath(); ctx.moveTo(s[i - 1].x * c.width, s[i - 1].y * c.height); ctx.lineTo(s[i].x * c.width, s[i].y * c.height); ctx.stroke(); }
}
function setupInk(c) {
  requestAnimationFrame(() => sizeInk(c));
  c.addEventListener("pointerdown", e => {
    if (S.mode !== "write") return;
    if (e.pointerType === "touch" && S.pencilOnly) return; // fingers scroll
    e.preventDefault(); c.setPointerCapture(e.pointerId);
    const r = c.getBoundingClientRect(); const pt = ev => ({ x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height, p: ev.pressure || .5 });
    const s = [pt(e)]; (S.strokes[c.dataset.key] ||= []).push(s); const ctx = c.getContext("2d");
    c.onpointermove = ev => { for (const ce of ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev]) s.push(pt(ce)); redrawInk(c); };
    c.onpointerup = () => { c.onpointermove = null; };
  });
}
$$("#modeSwitch button").forEach(b => b.onclick = () => {
  S.mode = b.dataset.mode; $$("#modeSwitch button").forEach(x => x.classList.toggle("on", x === b));
  document.body.classList.toggle("mode-write", S.mode === "write"); $("#selMenu").hidden = true;
  if (S.mode === "write") toast("Write mode: draw on the page. On the iPad this is native PencilKit, and fingers still scroll.");
});
addEventListener("resize", () => $$("canvas.ink").forEach(sizeInk));

// ---------- project menu, layout switch, tour ----------
$("#projectBtn").onclick = e => showPopover(e.target.getBoundingClientRect(), `<b>Projects</b>
  <div class="item" data-act="x"><b>Recursion &amp; Algorithms</b><div class="meta">2 sources · last opened now</div></div>
  <div class="item" data-act="x"><b>Spanish A2</b><div class="meta">1 textbook · vocabulary 214 words</div></div>
  <div class="item" data-act="x"><b>System design notes</b><div class="meta">3 maps · 9 notes</div></div>
  <div class="item muted" data-act="x">＋ New project</div>
  <div class="drawer-section">In this project</div>
  <div class="filters">${[["library","📚 Library"],["highlights","🖍 Marks"],["notes","📝 Notes"],["maps","🗺 Maps"],["collections","🗂 Lists"],["memory","🧠 Memory"]].map(([k,l]) => `<button class="chip" data-act="d:${k}">${l}</button>`).join("")}</div>`, act => act.startsWith("d:") ? openDrawer(act.slice(2)) : toast("Only one project in this mock"));
$$("#protoBar [data-layout]").forEach(b => b.onclick = () => {
  document.body.classList.toggle("layout-b", b.dataset.layout === "b"); document.body.classList.toggle("layout-a", b.dataset.layout === "a");
  $$("#protoBar [data-layout]").forEach(x => x.classList.toggle("on", x === b)); closeDrawer();
  if (b.dataset.layout === "b") toast("Layout B: no side rail; Library/Notes/Maps live in the project menu (⌘K in the real app); the tutor floats and can be hidden.", 5000);
  setTimeout(() => $$("canvas.ink").forEach(sizeInk), 50);
});
$("#tourBtn").onclick = e => showPopover(e.target.getBoundingClientRect(), `<b>Things to try</b><ol style="padding-left:18px;margin:6px 0;line-height:1.6">
  <li>Select a sentence in the book → pick a colour, 💬 Comment, or ✦ Ask.</li>
  <li>Ask about the “leap of faith” paragraph: the tutor highlights, moves your view (← Back returns), and offers a note.</li>
  <li>Accept the note: it opens as a tab and gets a 📝 marker in the margin of p.43.</li>
  <li>Open 🖍 Marks in the left rail: your and the tutor's highlights; tap to jump.</li>
  <li>Open the Map tab: tap “3 · Recursion” for the submap, then a node to jump into the book.</li>
  <li>Switch to ✎ Write and draw on a page (mouse or Pencil).</li>
  <li>Notes → “Exercise 3.1 (handwritten)”: a canvas page; drag the boxes, write over them.</li>
  <li>Try layout B at the bottom.</li></ol>`);

// keyboard: ⌘J ask about selection / toggle tutor; Esc closes things
addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { e.preventDefault(); const s = getSelection(); if (s.rangeCount && !s.isCollapsed) askAbout(s.getRangeAt(0).cloneRange()); else { setTutor(true); $("#input").focus(); } }
  if (e.key === "Escape") { $("#popover").hidden = true; $("#selMenu").hidden = true; closeDrawer(); }
});

// ---------- init ----------
renderBook(); renderTabs(); showActive(); greet(); updatePageInfo();
if (matchMedia("(max-width: 1000px)").matches) setTutor(false);
