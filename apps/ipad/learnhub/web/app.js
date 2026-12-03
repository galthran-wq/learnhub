// learnhub web panel (S4 spike). Plain JS, no build step.
// Bridge envelope: {id, type, payload}. See ../Shell/Bridge.swift.
"use strict";

const lhBridge = (() => {
  let seq = 0;
  const handlers = {};
  const native = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge;

  /** JS -> native request. Resolves with result, rejects with {code, message}. */
  async function call(type, payload = {}, timeoutMs = 2000) {
    if (!native) throw { code: "no_native", message: "not running in the iPad shell" };
    const id = "w" + (++seq);
    const t0 = performance.now();
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej({ code: "timeout", message: type }), timeoutMs); });
    try {
      const reply = await Promise.race([native.postMessage({ id, type, payload, sentAt: Date.now() }), timeout]);
      const rtt = performance.now() - t0;
      if (reply.id !== id) throw { code: "id_mismatch", message: reply.id + " != " + id };
      stats.add(type, rtt, reply.nativeMs);
      legs.in.push(reply.inMs); legs.back.push(Date.now() - reply.repliedAt);
      if (!reply.ok) throw reply.error;
      return { result: reply.result, rtt, nativeMs: reply.nativeMs };
    } finally { clearTimeout(timer); }
  }

  /** native -> JS (requests and events). Return value is the reply. */
  async function receive(env) {
    const h = handlers[env.type];
    if (!h) return { error: "unknown_type", type: env.type };
    const r = await h(env.payload || {}, env);
    return r === undefined ? null : r;
  }

  const on = (type, fn) => { handlers[type] = fn; };
  return { call, receive, on };
})();
window.lhBridge = lhBridge;

const legs = { in: [], back: [], reset() { this.in = []; this.back = []; } };
const stats = {
  all: {},       // type -> [rtt ms]
  tapped: {},    // calls from button taps only
  events: [],    // native->JS event latency (Date.now based, ~1 ms resolution)
  phase: "tapped",
  add(type, rtt, nativeMs) {
    (this.all[type] ||= []).push(rtt);
    if (this.phase === "tapped") (this.tapped[type] ||= []).push(rtt);
  },
};

function pct(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.round((s.length - 1) * p))];
  const r = (x) => Math.round(x * 100) / 100;
  return s.length ? { n: s.length, p50: r(at(0.5)), p95: r(at(0.95)), max: r(s[s.length - 1]) } : { n: 0 };
}

const $ = (id) => document.getElementById(id);
const log = $("log");
function addMsg(cls, text) {
  const d = document.createElement("div");
  d.className = "msg " + cls;
  d.textContent = text;
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
  return d;
}
function show(obj) { $("result").textContent = typeof obj === "string" ? obj : JSON.stringify(obj); }

const Q = Object.fromEntries(window.FIXTURE.quotes.map((q) => [q.name, q]));
const hlPayload = (q, color = "yellow") => ({ page: q.page, quote: q.exact, prefix: q.prefix || undefined, color });

async function act(a) {
  try {
    let r;
    if (a === "nav3") r = await lhBridge.call("navigate", { page: 3 });
    else if (a === "nav5") r = await lhBridge.call("navigate", { page: 5 });
    else if (a === "nav8") r = await lhBridge.call("navigate", { page: 8 });
    else if (a === "navq") r = await lhBridge.call("navigate", { page: 7, quote: { exact: Q.q3_variant.exact } });
    else if (a === "back") r = await lhBridge.call("back");
    else if (a === "vs") r = await lhBridge.call("view_state");
    else if (a === "clear") r = await lhBridge.call("clear_highlights");
    else if (a === "bench") return bench(60);
    else if (a.startsWith("hl:")) r = await lhBridge.call("highlight", hlPayload(Q[a.slice(3)]));
    show({ act: a, rtt: Math.round(r.rtt * 100) / 100, nativeMs: Math.round(r.nativeMs * 100) / 100, result: r.result });
  } catch (e) {
    show({ act: a, error: e });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One pass of n x (navigate, highlight, view_state). gapMs = idle time before each call.
async function benchPass(n, gapMs) {
  legs.reset();
  await lhBridge.call("stalls_reset");
  const runs = { navigate: [], highlight: [], view_state: [] };
  const native = { navigate: [], highlight: [], view_state: [] };
  const hq = [Q.q1, Q.q2_linebreak, Q.q4_ligature];
  for (let i = 0; i < n; i++) {
    const calls = [
      ["navigate", { page: 1 + (i % 12) }],
      ["highlight", hlPayload(hq[i % hq.length], "green")],
      ["view_state", {}],
    ];
    for (const [type, p] of calls) {
      if (gapMs) await sleep(gapMs);
      const r = await lhBridge.call(type, p);
      runs[type].push(r.rtt); native[type].push(r.nativeMs);
    }
  }
  const all = [].concat(runs.navigate, runs.highlight, runs.view_state);
  const mainThread = (await lhBridge.call("stalls")).result;
  return {
    mainThreadFrameGaps: mainThread,
    gapMs, overall: pct(all), legs: { jsToNativeMs: pct(legs.in), nativeToJsReplyMs: pct(legs.back) },
    navigate: pct(runs.navigate), highlight: pct(runs.highlight), view_state: pct(runs.view_state),
    nativeMs: { navigate: pct(native.navigate), highlight: pct(native.highlight), view_state: pct(native.view_state) },
  };
}

async function bench(n) {
  stats.phase = "bench";
  show("bench running…");
  // paced: calls arrive like agent tool calls (not back-to-back), so each one sees an idle main thread.
  const paced = await benchPass(n, 300);
  // burst: back-to-back stress; each call queues behind the PDF rendering the previous navigate started.
  const burst = await benchPass(n, 0);
  const n2j = (await lhBridge.call("bench_native_to_js", { n: 50 }, 10000)).result;
  const report = {
    n, overall: paced.overall, paced, burst,
    tapped: Object.fromEntries(Object.entries(stats.tapped).map(([k, v]) => [k, pct(v)])),
    nativeToJs: n2j,
    pageChangedEventMs: pct(stats.events),
  };
  report.summary = `paced n=${3 * n}: p50=${paced.overall.p50} p95=${paced.overall.p95} max=${paced.overall.max}ms · burst p50=${burst.overall.p50} p95=${burst.overall.p95} · n2j p50=${n2j.p50.toFixed(1)} p95=${n2j.p95.toFixed(1)}`;
  await lhBridge.call("bench_result", report);
  show(report.summary);
  stats.phase = "tapped";
}

// native -> JS
lhBridge.on("ping", (p) => ({ pong: p.i }));
lhBridge.on("pageChanged", (p) => {
  if (p.sentAt) stats.events.push(Math.max(0, Date.now() - p.sentAt));
  $("conn").textContent = `reader on p.${p.page}/${p.pageCount}`;
});
lhBridge.on("selectionChanged", (p) => {
  $("conn").textContent = p.text ? `selection on p.${p.page}: ${p.text.slice(0, 40)}` : "no selection";
});
lhBridge.on("highlightAdded", (p) => { addMsg("ai", `Highlighted on p.${p.page}: “${p.text}”`); });
lhBridge.on("askAI", (p) => {
  const card = document.createElement("div");
  card.className = "quote";
  card.setAttribute("aria-label", "Quote card");
  card.innerHTML = "<small></small><span></span>";
  card.querySelector("small").textContent = `Quote from p.${p.page}`;
  card.querySelector("span").textContent = p.text;
  log.appendChild(card);
  log.scrollTop = log.scrollHeight;
  setTimeout(() => addMsg("ai", "(fake AI) What would you like to know about this passage?"), 200);
  $("chatInput").placeholder = "Ask about the quote…";
  return { shown: true, cards: document.querySelectorAll(".quote").length };
});
lhBridge.on("blurInput", () => { $("chatInput").blur(); return { active: document.activeElement ? document.activeElement.id : null }; });
lhBridge.on("focusInput", () => {
  const el = $("chatInput");
  el.focus();
  return { active: document.activeElement ? document.activeElement.id : null, hasFocus: document.hasFocus() };
});

// UI wiring
document.querySelectorAll("#tools button").forEach((b) => b.addEventListener("click", () => act(b.dataset.act)));
const input = $("chatInput");
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  addMsg("user", text);
  input.value = "";
  lhBridge.call("chat_sent", { text }).catch(() => {});
  const m = text.match(/^\/goto (\d+)/);
  if (m) lhBridge.call("navigate", { page: +m[1] }).catch(() => {});
  setTimeout(() => addMsg("ai", `(fake AI) You said: ${text}`), 300);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    input.blur();
    lhBridge.call("focus_reader").catch(() => {});
  }
});
input.addEventListener("focus", () => lhBridge.call("focus_changed", { focused: true }).catch(() => {}));
input.addEventListener("blur", () => lhBridge.call("focus_changed", { focused: false }).catch(() => {}));

$("conn").textContent = window.webkit ? "connected to reader" : "no native bridge";
addMsg("ai", "(fake AI) Hi! Select text in the book and press Ask AI (⌘J).");
