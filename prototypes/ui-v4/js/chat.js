// The tutor chat: docked (default), floating, minimised pill, or a bottom sheet in iPad portrait.
import { $, $$, h, esc, icon, kbd, keys, menu, closeMenu, toast, prompt, clamp, sleep, bus } from "./util.js";
import { CHATS, MODELS, REPLIES, WALK_STEPS, WALK_TEXT, NOTES, MAPS, book, label } from "./data.js";

let ctx, el;
const C = {
  open: true, mode: "docked", min: false, view: "thread", chatId: "k1", quotes: [], streaming: null, voice: null,
  rect: null, query: "",
};
const chat = () => CHATS.find(c => c.id === C.chatId);
const model = id => MODELS.find(m => m.id === id) || MODELS[0];

// ---------- text rendering ----------
function chipHtml(tok) {
  const [kind, rest] = [tok.slice(0, tok.indexOf(":")), tok.slice(tok.indexOf(":") + 1)];
  if (kind === "p") return `<a class="chip" data-p="${rest}" title="Open p. ${label("tp", +rest)} in Think Python">${icon("book-open", 13)}p. ${esc(label("tp", +rest))}</a>`;
  if (kind === "s") { const [p, t] = rest.split("|"); return `<a class="chip" data-p="${p}">${icon("book-open", 13)}${esc(t)}</a>`; }
  if (kind === "map") { const m = MAPS.find(x => x.id === rest); return `<a class="chip" data-map="${rest}">${icon("waypoints", 13)}${esc(m?.title || rest)}</a>`; }
  if (kind === "note") { const n = NOTES.find(x => x.id === rest); return `<a class="chip" data-note="${rest}">${icon("square-pen", 13)}${esc(n?.title || rest)}</a>`; }
  return tok;
}
export function md(text) {
  return String(text).split(/\n\n+/).map(p => {
    let s = esc(p);
    s = s.replace(/\{\{([^}]+)\}\}/g, (_, t) => chipHtml(t.replace(/&amp;/g, "&")));
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return `<p>${s.replace(/\n/g, "<br>")}</p>`;
  }).join("");
}

// ---------- shell ----------
export function initChat(c) {
  ctx = c;
  el = h(`<section class="chat docked" aria-label="Tutor"></section>`);
  render();
  place();
  setTimeout(scrollEnd, 50);
  addEventListener("resize", () => { if (C.mode === "floating") clampRect(); });
}
export const chatApi = {
  isOpen: () => C.open && !C.min,
  toggle() { if (C.min) { C.min = false; C.open = true; } else C.open = !C.open; place(); bus.emit("chat"); if (C.open) focusComposer(); },
  open() { C.open = true; C.min = false; place(); bus.emit("chat"); },
  close() { C.open = false; place(); bus.emit("chat"); },
  float() { setMode(C.mode === "floating" ? "docked" : "floating"); },
  dock() { setMode("docked"); },
  minimise() { if (C.mode !== "floating") setMode("floating"); C.min = true; place(); bus.emit("chat"); },
  newChat, showHistory, attachQuote, focus: focusComposer, startVoice, endVoice,
  switchModelMenu: () => { chatApi.open(); setTimeout(() => modelMenu($(".modelchip", el)), 50); },
  setModel: id => { chat().model = id; render(); },
  walk: () => chat()?.walk ? { ...chat().walk, book: "tp" } : null,
  walkStep, walkEnd,
  avoid,
  relayout: place,
  mode: () => C.mode,
};

function setMode(m) {
  C.mode = m; C.min = false; C.open = true;
  if (m === "floating" && !C.rect) { const W = innerWidth, H = innerHeight; C.rect = { w: 380, h: Math.min(600, H - 120), x: W - 380 - 28, y: 72 }; }
  place(); bus.emit("chat");
}
function place() {
  const dock = $("#chatDock"), layer = $("#floatLayer");
  $$(".chat-pill", layer).forEach(p => p.remove());
  const narrow = document.body.classList.contains("narrow");
  el.classList.remove("docked", "floating", "sheet");
  el.style.cssText = "";
  if (!C.open) { el.remove(); return; }
  if (C.min) { el.remove(); layer.appendChild(pill()); return; }
  if (narrow && C.mode === "docked") { el.classList.add("sheet"); if (C.sheetH) el.style.height = C.sheetH + "px"; layer.appendChild(el); }
  else if (C.mode === "floating") { el.classList.add("floating"); clampRect(); layer.appendChild(el); }
  else { el.classList.add("docked"); if (C.w) el.style.width = C.w + "px"; dock.appendChild(el); }
  renderHeader(); requestAnimationFrame(scrollEnd);
}
function clampRect() {
  const r = C.rect; const W = innerWidth, H = innerHeight;
  r.w = clamp(r.w, 300, W - 24); r.h = clamp(r.h, 260, H - 24); r.x = clamp(r.x, 8, W - r.w - 8); r.y = clamp(r.y, 8, H - r.h - 8);
  Object.assign(el.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
}
function pill() {
  const c = chat();
  const p = h(`<button class="chat-pill" title="Restore the tutor">${C.voice ? `<canvas width="60" height="60"></canvas>` : `<span class="pdot">${icon("sparkles", 16)}</span>`}<span>${esc(C.streaming ? "Tutor is answering…" : C.voice ? "Voice call · " + stateText() : c.title)}</span></button>`);
  p.onclick = () => { C.min = false; place(); bus.emit("chat"); };
  if (C.voice) C.voice.pillCanvas = p.querySelector("canvas");
  return p;
}

function render() {
  el.innerHTML = `${'<div class="sheet-grab" aria-hidden="true"><i></i></div>'}<header class="chat-h"></header><div class="chat-b"></div><div class="composer-slot"></div>
    <div class="chat-resize" title="Drag to resize"></div><div class="fl-resize" title="Resize"></div>`;
  renderHeader(); renderBody(); renderComposer(); bindChrome();
}
function renderHeader() {
  const hd = $(".chat-h", el); if (!hd) return;
  const c = chat(); const fl = C.mode === "floating" && !document.body.classList.contains("narrow");
  const title = C.view === "history" ? "Chats" : c.msgs.length ? esc(c.title) : `New chat`;
  hd.innerHTML = C.view === "history"
    ? `<button class="back" data-a="thread">${icon("chevron-left", 18)}Back</button><div class="title">All chats <small>· Think Python</small></div>
       <button class="iconbtn" data-a="new" title="New chat (${keys.alt()}N)">${icon("message-square-plus")}</button>${fl ? floatBtns() : ""}<button class="iconbtn" data-a="close" title="Close (T)">${icon("x")}</button>`
    : `<button class="back" data-a="history" title="Chat history (${keys.alt()}H)">${icon("chevron-left", 18)}Chats</button><div class="title" title="${title}">${title}</div>
       <button class="iconbtn" data-a="new" title="New chat (${keys.alt()}N)">${icon("message-square-plus")}</button>${fl ? floatBtns() : ""}<button class="iconbtn" data-a="close" title="Close (T)">${icon("x")}</button>`;
}
const floatBtns = () => `<button class="iconbtn" data-a="dock" title="Dock (${keys.alt()}D)">${icon("panel-right")}</button><button class="iconbtn" data-a="min" title="Minimise">${icon("minus")}</button>`;

function renderBody() {
  const b = $(".chat-b", el); if (!b) return;
  if (C.view === "history") return renderHistory(b);
  const c = chat();
  if (!c.msgs.length) {
    b.innerHTML = `<div class="chat-empty"><h4>Ask about Think Python</h4><p>Select a passage and choose <b>Ask tutor</b>, or start here.</p>
      ${[["list-checks", "Walk me through §3.1 Function calls, step by step"], ["circle-help", "Quiz me on chapter 3"], ["file-text", "Summarise the page I'm on"], ["audio-lines", "Start a voice call"]].map(([ic, t]) => `<button class="starter" data-s="${esc(t)}">${icon(ic, 16)}${esc(t)}</button>`).join("")}</div>`;
    return;
  }
  let html = "";
  c.msgs.forEach((m, i) => {
    if (m.role === "user") {
      html += `<div class="msg user ${m.voice ? "voice" : ""}">${m.voice ? `<span class="vtag">${icon("audio-lines", 12)}Voice</span>` : ""}${m.quote ? `<div class="quote">${esc(m.quote.text)}</div>` : ""}<div class="bubble">${md(m.text)}</div>
        ${m.steer ? `<div class="steer-st">${m.steer === "queued" ? `<span class="spin"></span>Queued · the tutor reads it at its next step` : `${icon("check", 12)}Read by the tutor`}</div>` : ""}</div>`;
    } else {
      if (m.step) html += `<div class="stepdiv"><span><b>Step ${m.step[0]} of ${m.step[1]}</b> · ${esc(m.step[2])}</span></div>`;
      html += `<div class="msg assistant ${m.voice ? "voice" : ""}" data-i="${i}">${m.voice ? `<span class="vtag">${icon("audio-lines", 12)}Spoken</span>` : ""}
        ${m.tools ? `<div class="tools ${m.toolsOpen ? "open" : ""}">${m.toolsLive ? `<span class="live"><span class="spin"></span>${esc(m.toolsLive)}</span>` : `<button data-tools="${i}">${icon("chevron-right", 14, "chev")}${esc(m.tools.sum)}</button><ul>${m.tools.items.map(t => `<li>${esc(t)}</li>`).join("")}</ul>`}</div>` : ""}
        ${m.streaming && !m.toolsLive ? md(m.text || "").replace(/<\/p>$/, `<span class="caret"></span></p>`) : md(m.text || "")}
        ${m.suggest && i === c.msgs.length - 1 && !C.streaming ? `<div class="suggest">${m.suggest.map(s => `<button data-s="${esc(s)}">${esc(s)}</button>`).join("")}</div>` : ""}</div>`;
    }
  });
  b.innerHTML = html;
}
function scrollEnd() { const b = $(".chat-b", el); if (b) b.scrollTop = b.scrollHeight; }
function renderHistory(b) {
  const q = C.query.toLowerCase();
  const list = CHATS.filter(c => c.msgs.length && (!q || c.title.toLowerCase().includes(q)));
  const groups = [...new Set(list.map(c => c.group))];
  b.innerHTML = `<div class="hist-search"><input class="field" placeholder="Search chats" value="${esc(C.query)}"></div>
    ${groups.map(g => `<div class="hist-g">${g}</div>${list.filter(c => c.group === g).map(c => `<div class="hist-row ${c.id === C.chatId ? "on" : ""}" data-id="${c.id}"><div class="ht">${esc(c.title)}</div><span class="hw">${esc(c.when)}</span><button class="more" data-more="${c.id}" data-menu-anchor title="More">${icon("ellipsis", 16)}</button></div>`).join("")}`).join("")}
    ${list.length ? "" : `<div class="pal-empty">No chats match.</div>`}`;
  const inp = $("input", b); inp.oninput = () => { C.query = inp.value; renderHistory(b); const i2 = $("input", b); i2.focus(); i2.setSelectionRange(99, 99); };
}

function renderComposer() {
  const slot = $(".composer-slot", el); if (!slot) return;
  if (C.voice) { slot.innerHTML = voiceHtml(); bindVoice(slot); return; }
  const c = chat(), m = model(c.model);
  const hadFocus = slot.contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA";
  slot.innerHTML = `<div class="composer"><div class="cbox">
      ${C.quotes.length ? `<div class="cquotes">${C.quotes.map((q, i) => `<div class="cquote"><div class="quote">${esc(q.text)}</div><button class="iconbtn" data-rmq="${i}" title="Remove">${icon("x", 14)}</button></div>`).join("")}</div>` : ""}
      <textarea rows="1" placeholder="${C.streaming ? "Add to your question…" : "Ask the tutor"}" aria-label="Message the tutor"></textarea>
      <div class="crow">
        <button class="modelchip" data-a="model" data-menu-anchor title="Switch model">${esc(m.name)}${icon("chevron-down", 12)}</button>
        <span class="grow"></span>
        <button class="micbtn" data-a="voice" title="Voice call (${keys.alt()}V)">${icon("audio-lines", 18)}</button>
        ${C.streaming ? `<button class="sendbtn stopbtn" data-a="stop" title="Stop">${icon("square", 12)}</button>` : `<button class="sendbtn" data-a="send" title="Send (Enter)" disabled>${icon("arrow-up", 18)}</button>`}
      </div></div></div>`;
  const ta = $("textarea", slot);
  const sync = () => { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; const s = $('[data-a="send"]', slot); if (s) s.disabled = !ta.value.trim() && !C.quotes.length; };
  ta.oninput = () => { sync(); if (C.streaming) { const st = $('[data-a="stop"]', slot); if (st && ta.value.trim()) { st.outerHTML = `<button class="sendbtn" data-a="send" title="Send as a steer (Enter)">${icon("arrow-up", 18)}</button>`; } } };
  ta.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(ta.value); } if (e.key === "Escape") ta.blur(); if (!(e.metaKey || e.ctrlKey || e.altKey)) e.stopPropagation(); };
  ta.value = C.draft || ""; C.draft = ""; requestAnimationFrame(sync);
  if (hadFocus) ta.focus();
}
function focusComposer() { setTimeout(() => $(".composer textarea", el)?.focus(), 30); }

function bindChrome() {
  el.onclick = e => {
    const t = e.target;
    const a = t.closest("[data-a]")?.dataset.a;
    if (a === "history") showHistory();
    if (a === "thread") { C.view = "thread"; renderHeader(); renderBody(); scrollEnd(); }
    if (a === "new") newChat();
    if (a === "close") chatApi.close();
    if (a === "dock") setMode("docked");
    if (a === "min") chatApi.minimise();
    if (a === "model") modelMenu(t.closest("[data-a]"));
    if (a === "voice") startVoice();
    if (a === "send") send($(".composer textarea", el).value);
    if (a === "stop") stop();
    const rm = t.closest("[data-rmq]"); if (rm) { C.quotes.splice(+rm.dataset.rmq, 1); keepDraft(); renderComposer(); }
    const tl = t.closest("[data-tools]"); if (tl) { const m = chat().msgs[+tl.dataset.tools]; m.toolsOpen = !m.toolsOpen; tl.parentElement.classList.toggle("open", m.toolsOpen); }
    const s = t.closest("[data-s]"); if (s) { if (s.dataset.s === "Start a voice call") startVoice(); else send(s.dataset.s); }
    const chip = t.closest(".chip");
    if (chip?.dataset.p) ctx.openPage("tp", +chip.dataset.p);
    if (chip?.dataset.map) ctx.openMap(chip.dataset.map);
    if (chip?.dataset.note) ctx.openNote(chip.dataset.note);
    const more = t.closest("[data-more]");
    if (more) { e.stopPropagation(); const c = CHATS.find(x => x.id === more.dataset.more); menu(more, [
      { label: "Rename", icon: "pencil", onClick: async () => { const v = await prompt({ title: "Rename chat", value: c.title }); if (v) { c.title = v; renderBody(); } } },
      { label: "Open in split", icon: "columns-2", onClick: () => toast("Chats open in the panel; split shows two files") },
      "-",
      { label: "Delete", icon: "trash-2", danger: true, onClick: () => { const i = CHATS.indexOf(c); CHATS.splice(i, 1); if (C.chatId === c.id) C.chatId = CHATS[0].id; renderBody(); toast(`Deleted “${esc(c.title)}”`, { action: "Undo", onAction: () => { CHATS.splice(i, 0, c); renderBody(); } }); } },
    ], { align: "end" }); return; }
    const row = t.closest(".hist-row"); if (row) { C.chatId = row.dataset.id; C.view = "thread"; renderHeader(); renderBody(); renderComposer(); scrollEnd(); bus.emit("walk"); }
  };
  const b = $(".chat-b", el);
  b.addEventListener("scroll", () => el.classList.toggle("scrolled", b.scrollTop > 4), { passive: true });
  // header: drag a floating panel; tear a docked one off by dragging it left
  $(".chat-h", el).addEventListener("pointerdown", e => {
    if (e.target.closest("button")) return;
    const narrow = document.body.classList.contains("narrow");
    if (narrow) return;
    const sx = e.clientX, sy = e.clientY; let started = false;
    const r0 = C.rect ? { ...C.rect } : null;
    const mv = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (C.mode === "docked") {
        if (Math.hypot(dx, dy) > 50) { C.rect = { w: 380, h: Math.min(600, innerHeight - 120), x: ev.clientX - 190, y: ev.clientY - 20 }; setMode("floating"); el.classList.add("dragging"); started = true; Object.assign(r0 ?? {}, {}); C._r0 = { ...C.rect }; C._s = [ev.clientX, ev.clientY]; }
        return;
      }
      if (!started) { started = true; el.classList.add("dragging"); C._r0 = r0; C._s = [sx, sy]; }
      C.rect.x = C._r0.x + ev.clientX - C._s[0]; C.rect.y = C._r0.y + ev.clientY - C._s[1]; clampRect();
    };
    const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); el.classList.remove("dragging"); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
  // floating: resize corner
  $(".fl-resize", el).addEventListener("pointerdown", e => {
    e.preventDefault(); const sx = e.clientX, sy = e.clientY, r0 = { ...C.rect }; el.classList.add("resizing");
    const mv = ev => { C.rect.w = r0.w + ev.clientX - sx; C.rect.h = r0.h + ev.clientY - sy; clampRect(); };
    const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); el.classList.remove("resizing"); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
  // docked: resize by the left edge
  $(".chat-resize", el).addEventListener("pointerdown", e => {
    if (C.mode !== "docked") return; e.preventDefault(); const sx = e.clientX, w0 = el.offsetWidth;
    const mv = ev => { C.w = clamp(w0 - (ev.clientX - sx), 320, 640); el.style.width = C.w + "px"; };
    const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
  // sheet: drag the grabber
  $(".sheet-grab", el).addEventListener("pointerdown", e => {
    e.preventDefault(); const sy = e.clientY, h0 = el.offsetHeight; el.classList.add("dragging");
    const mv = ev => { el.style.height = clamp(h0 - (ev.clientY - sy), 80, innerHeight - 60) + "px"; };
    const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); el.classList.remove("dragging"); const hh = el.offsetHeight; if (hh < 160) { C.sheetH = null; chatApi.close(); } else C.sheetH = hh > innerHeight * .75 ? innerHeight - 70 : hh; place(); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
}
function keepDraft() { const ta = $(".composer textarea", el); if (ta) C.draft = ta.value; }

function modelMenu(anchor) {
  const c = chat();
  menu(anchor, [
    { heading: "Model for this chat" },
    ...MODELS.map(m => ({ label: m.name, sub: `${m.price} per M tokens${m.note ? " · " + m.note : ""}`, checked: c.model === m.id, onClick: () => { c.model = m.id; renderComposer(); toast(`${m.name} · also the default for new chats`); } })),
    "-",
    { html: `<div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);padding:2px 4px"><span>Spent today <b style="color:var(--text-2);font-weight:500">$0.06</b></span><span>This month <b style="color:var(--text-2);font-weight:500">$1.84</b> of $20</span></div>` },
  ], { side: "top", width: 300 });
}

// ---------- actions ----------
function newChat() {
  const c = CHATS.find(x => !x.msgs.length) || (CHATS.unshift({ id: "k" + Date.now(), title: "New chat", when: "Now", group: "Today", model: chat()?.model || "kimi", msgs: [] }), CHATS[0]);
  C.chatId = c.id; C.view = "thread"; chatApi.open(); render(); place(); focusComposer(); bus.emit("walk");
}
function showHistory() { chatApi.open(); C.view = "history"; renderHeader(); renderBody(); setTimeout(() => $(".hist-search input", el)?.focus(), 30); }
function attachQuote(q) { chatApi.open(); keepDraft(); C.quotes.push(q); C.view = "thread"; renderHeader(); renderBody(); renderComposer(); focusComposer(); scrollEnd(); }

async function send(text) {
  text = (text || "").trim(); if (!text && !C.quotes.length) return;
  const c = chat();
  if (C.streaming) { // steering
    const m = { role: "user", text, steer: "queued" }; c.msgs.push(m); C.steer = m;
    renderBody(); renderComposer(); scrollEnd(); return;
  }
  if (!c.msgs.length) c.title = text.split(/\s+/).slice(0, 6).join(" ").replace(/[?.!,]+$/, "");
  const quote = C.quotes[0]; C.quotes = [];
  c.msgs.push({ role: "user", text: text || "Explain this.", quote });
  C.view = "thread"; renderHeader(); renderBody(); renderComposer(); scrollEnd();
  const rep = REPLIES.find(r => r.match.test(text + " " + (quote?.text || "")) && (!r.step || c.walk));
  if (rep.step && c.walk) return walkStep(1, true);
  await stream(rep);
}
async function stream(rep, extra = {}) {
  const c = chat();
  const m = { role: "assistant", text: "", tools: rep.tools, toolsLive: rep.tools ? "Looking at the book…" : null, streaming: true, ...extra };
  c.msgs.push(m); C.streaming = m; renderBody(); renderComposer(); scrollEnd();
  await sleep(650);
  if (rep.hl) { m.toolsLive = `Highlighting on p. ${label("tp", rep.hl.page)}…`; renderBody(); await sleep(400); ctx.tutorMark("tp", rep.hl.page, rep.hl.quote); }
  m.toolsLive = null;
  const words = rep.text.split(/(\s+)/); let target = m;
  for (let i = 0; i < words.length; i++) {
    if (C.streaming !== m && C.streaming !== target) return;
    if (C.steer && i > words.length * .35) { // the running turn reads the steer at its next step
      await sleep(300); C.steer.steer = "read"; const st = C.steer; C.steer = null;
      target.streaming = false;
      const idx = c.msgs.indexOf(st); c.msgs.splice(idx, 1); c.msgs.push(st);
      target = { role: "assistant", text: "Got it, shorter: ", streaming: true }; c.msgs.push(target); C.streaming = target;
      renderBody(); scrollEnd(); await sleep(250);
      target.text += "**chop, don't round.** `round()` rounds. {{p:39}}"; target.streaming = false; break;
    }
    target.text += words[i];
    if (i % 3 === 0) { renderBody(); scrollEnd(); }
    await sleep(22);
  }
  target.streaming = false; m.streaming = false;
  if (!target.suggest && rep.suggest) target.suggest = rep.suggest;
  C.streaming = null; renderBody(); renderComposer(); scrollEnd(); bus.emit("chat");
}
function stop() { if (C.streaming) { C.streaming.streaming = false; C.streaming.text += " …"; C.streaming.stopped = true; } C.streaming = null; renderBody(); renderComposer(); }

// ---------- walkthrough (the reader's step pill is the only control) ----------
async function walkStep(d, fromChat) {
  const c = chat(); if (!c.walk) return;
  const n = clamp(c.walk.step + d, 1, c.walk.total);
  if (n === c.walk.step) return;
  if (d < 0) { c.walk.step = n; c.walk.title = WALK_STEPS[n][0]; bus.emit("walk"); ctx.tutorMark("tp", WALK_STEPS[n][1], WALK_STEPS[n][2]); return; }
  c.walk.step = n; c.walk.title = WALK_STEPS[n][0]; bus.emit("walk");
  if (!chatApi.isOpen()) chatApi.open();
  await stream({ tools: { sum: `Highlighted 1 passage on p. ${label("tp", WALK_STEPS[n][1])}`, items: [`Moved the book to p. ${label("tp", WALK_STEPS[n][1])}`, `Highlighted “${WALK_STEPS[n][2]}”`] }, hl: { page: WALK_STEPS[n][1], quote: WALK_STEPS[n][2] }, text: WALK_TEXT[n] || "…" }, { step: [n, c.walk.total, WALK_STEPS[n][0]] });
}
function walkEnd() { const c = chat(); if (!c.walk) return; c.walk = null; bus.emit("walk"); c.msgs.push({ role: "assistant", text: "Walkthrough ended. Ask me anything about §3.1 whenever you like." }); renderBody(); scrollEnd(); toast("Walkthrough ended"); }

// ---------- floating panel keeps clear of the passage ----------
function avoid(r) {
  if (C.mode !== "floating" || C.min || !C.open || !r) return;
  const R = C.rect; const pad = 16;
  const hit = !(r.right < R.x - pad || r.left > R.x + R.w + pad || r.bottom < R.y - pad || r.top > R.y + R.h + pad);
  if (!hit) return;
  const ws = $("#panes").getBoundingClientRect();
  R.x = (r.left + r.right) / 2 > ws.left + ws.width / 2 ? ws.left + 16 : ws.right - R.w - 16;
  clampRect();
}

// ---------- voice: an orb that reacts to audio, with mute and end beside it ----------
const VSCRIPT = [
  { you: "Why does int chop instead of rounding?", hl: { page: 39, quote: "it chops off the fraction part" },
    say: "Because int is a conversion, not arithmetic. It keeps the whole part and drops the rest, so int of three point nine nine is three. If you want four, use round." },
  { you: "And for negative numbers?", say: "Same idea, toward zero: int of minus two point three is minus two. There's an example right below the one you highlighted, on page seventeen." },
];
function stateText() { const v = C.voice; if (!v) return ""; if (v.muted) return "Muted"; return { connecting: "Connecting…", idle: "Listening", user: "Listening", thinking: "Thinking", tutor: "Speaking" }[v.state]; }
function voiceHtml() {
  const v = C.voice;
  return `<div class="vcall">
    <div class="vstate">${v.state === "thinking" ? `<span class="spin"></span>` : ""}<span data-vs>${stateText()}</span></div>
    <div class="vrow">
      <div><button class="vbtn ${v.muted ? "on" : ""}" data-v="mute" title="${v.muted ? "Unmute" : "Mute"} (M)">${icon(v.muted ? "mic-off" : "mic", 20)}</button><div class="vbtn-l">${v.muted ? "Unmute" : "Mute"}</div></div>
      <canvas class="orb" width="224" height="224" title="Tap to interrupt"></canvas>
      <div><button class="vbtn end" data-v="end" title="End call">${icon("x", 22)}</button><div class="vbtn-l">End</div></div>
    </div>
    <div class="vcap" data-vc>${esc(v.caption || "")}</div></div>`;
}
function bindVoice(slot) {
  C.voice.canvas = $("canvas.orb", slot);
  slot.onclick = e => {
    const a = e.target.closest("[data-v]")?.dataset.v;
    if (a === "mute") { C.voice.muted = !C.voice.muted; renderComposer(); }
    if (a === "end") endVoice();
    if (e.target.matches("canvas.orb") && C.voice.state === "tutor") { C.voice.interrupt = true; }
  };
}
function setV(state, caption) {
  const v = C.voice; if (!v) return; v.state = state; if (caption !== undefined) v.caption = caption;
  const s = $("[data-vs]", el); if (s) { s.textContent = stateText(); s.parentElement.querySelector(".spin")?.remove(); if (state === "thinking") s.insertAdjacentHTML("beforebegin", `<span class="spin"></span>`); }
  const c = $("[data-vc]", el); if (c) c.textContent = v.caption || "";
  if (C.min) place();
}
async function startVoice() {
  if (C.voice) return;
  chatApi.open(); C.view = "thread";
  C.voice = { state: "connecting", muted: false, level: 0, t0: performance.now(), caption: "" };
  renderHeader(); renderComposer(); loopOrb();
  const v = C.voice; const c = chat();
  await sleep(700); if (C.voice !== v) return;
  setV("idle", "Go ahead, I'm listening");
  for (const turn of VSCRIPT) {
    await sleep(1300); if (C.voice !== v) return;
    while (v.muted) { await sleep(300); if (C.voice !== v) return; }
    setV("user", "");
    const words = turn.you.split(" ");
    for (let i = 0; i < words.length; i++) { await sleep(190); if (C.voice !== v) return; setV("user", "“" + words.slice(0, i + 1).join(" ") + "”"); }
    await sleep(450); if (C.voice !== v) return;
    c.msgs.push({ role: "user", text: turn.you, voice: true }); renderBody(); scrollEnd();
    setV("thinking", turn.hl ? `Looking at p. ${label("tp", turn.hl.page)}…` : "");
    if (turn.hl) ctx.tutorMark("tp", turn.hl.page, turn.hl.quote);
    await sleep(1300); if (C.voice !== v) return;
    const m = { role: "assistant", text: "", voice: true, streaming: true }; c.msgs.push(m);
    setV("tutor", "");
    const sw = turn.say.split(" ");
    for (let i = 0; i < sw.length; i++) {
      if (C.voice !== v) return;
      if (v.interrupt) { v.interrupt = false; m.text += " —"; m.stopped = true; break; }
      m.text += (i ? " " : "") + sw[i]; setV("tutor", sw.slice(Math.max(0, i - 7), i + 1).join(" "));
      if (i % 2 === 0) { renderBody(); scrollEnd(); }
      await sleep(170);
    }
    m.streaming = false; renderBody(); scrollEnd();
    setV("idle", "");
  }
}
function endVoice() {
  if (!C.voice) return; C.voice = null; renderHeader(); renderComposer(); renderBody(); place();
  toast("Call ended · 1 min · $0.01");
}
function loopOrb() {
  const v = C.voice; if (!v) return;
  const t = (performance.now() - v.t0) / 1000;
  // simulated audio level: syllable bursts for the user, smoother phrases for the tutor
  let target = 0;
  if (!v.muted) {
    if (v.state === "user") target = (Math.sin(t * 19) * .5 + .5) * (Math.sin(t * 5.3) * .5 + .5) * .9 + Math.random() * .2;
    else if (v.state === "tutor") target = .35 + .4 * (Math.sin(t * 7.1) * .5 + .5) * (Math.sin(t * 2.3 + 1) * .5 + .5) + Math.random() * .08;
    else if (v.state === "idle") target = .03 + Math.random() * .03;
  }
  v.level += (target - v.level) * .22;
  for (const cv of [v.canvas, v.pillCanvas]) if (cv?.isConnected) drawOrb(cv, t, v);
  requestAnimationFrame(loopOrb);
}
function drawOrb(cv, t, v) {
  const g = cv.getContext("2d"), S = cv.width, c = S / 2; g.clearRect(0, 0, S, S);
  const lvl = v.level, st = v.state;
  let R = S * .3 * (1 + lvl * (st === "user" ? .22 : .16));
  if (st === "thinking") R = S * .27 * (1 + .04 * Math.sin(t * 3));
  if (st === "connecting") R = S * .22 * (1 + .06 * Math.sin(t * 6));
  const pal = v.muted ? ["#f5f5f4", "#d6d3d1", "#a8a29e"] : st === "tutor" ? ["#ffffff", "#93c5fd", "#4f46e5"] : st === "thinking" ? ["#ffffff", "#c7d2fe", "#6366f1"] : ["#ffffff", "#a5b4fc", "#4338ca"];
  // soft glow
  const glow = g.createRadialGradient(c, c, R * .6, c, c, R * 1.6);
  glow.addColorStop(0, v.muted ? "rgba(168,162,158,.18)" : `rgba(99,102,241,${.16 + lvl * .25})`); glow.addColorStop(1, "rgba(99,102,241,0)");
  g.fillStyle = glow; g.fillRect(0, 0, S, S);
  // wobbling blob
  g.beginPath();
  const k = st === "thinking" ? .02 : .025 + lvl * .07;
  for (let i = 0; i <= 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    const r = R * (1 + k * Math.sin(3 * a + t * 1.6) + k * .8 * Math.sin(5 * a - t * 2.1) + k * .5 * Math.sin(2 * a + t * .7));
    const x = c + r * Math.cos(a), y = c + r * Math.sin(a); i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  const ox = c + Math.cos(t * (st === "thinking" ? 1.8 : .6)) * R * .35, oy = c - R * .3 + Math.sin(t * .8) * R * .15;
  const grad = g.createRadialGradient(ox, oy, R * .05, c, c, R * 1.05);
  grad.addColorStop(0, pal[0]); grad.addColorStop(.45, pal[1]); grad.addColorStop(1, pal[2]);
  g.fillStyle = grad; g.fill();
  // inner sheen
  g.save(); g.clip();
  const sh = g.createLinearGradient(0, c - R, 0, c + R); sh.addColorStop(0, "rgba(255,255,255,.35)"); sh.addColorStop(.5, "rgba(255,255,255,0)");
  g.fillStyle = sh; g.fillRect(0, 0, S, S);
  for (let j = 0; j < 3; j++) { g.beginPath(); g.ellipse(c + Math.sin(t * .9 + j * 2) * R * .4, c + Math.cos(t * .7 + j) * R * .35, R * .5, R * .22, t * .4 + j, 0, Math.PI * 2); g.fillStyle = `rgba(255,255,255,${.07 + lvl * .06})`; g.fill(); }
  g.restore();
}
export function chatEl() { return el; }
