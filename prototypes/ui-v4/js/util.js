// Small DOM helpers shared by every module.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export function h(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; }
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---- icons (lucide, loaded as UMD in index.html) ----
const cache = new Map();
export function icon(name, size = 18, cls = "") {
  const k = name + size + cls; if (cache.has(k)) return cache.get(k);
  const pascal = name.replace(/(^|-)([a-z0-9])/g, (_, __, c) => c.toUpperCase());
  const node = window.lucide?.icons?.[pascal];
  if (!node) { console.warn("icon?", name); return `<svg width="${size}" height="${size}"></svg>`; }
  const kids = (node[0] === "svg" ? node[2] : node).map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`).join("");
  const s = `<svg class="i ${cls}" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kids}</svg>`;
  cache.set(k, s); return s;
}

// ---- platform + hotkey labels ----
export const params = new URLSearchParams(location.search);
export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform) || params.get("ipad") === "1";
export const keys = {
  ipad: () => document.body.classList.contains("ipad"),
  // modifier used for tab navigation: Alt on the PC, Cmd on the iPad
  tabMod: () => (keys.ipad() ? "⌘" : IS_MAC ? "⌥" : "Alt+"),
  cmd: () => (IS_MAC || keys.ipad() ? "⌘" : "Ctrl+"),
  alt: () => (IS_MAC || keys.ipad() ? "⌥" : "Alt+"),
};
export function kbd(s) { return s ? `<span class="kbd">${s.split(" ").map(p => /^[·\/…]$/.test(p) ? `<span class="ksep">${esc(p)}</span>` : `<kbd>${esc(p)}</kbd>`).join("")}</span>` : ""; }

// ---- toasts (top centre, never collide with the back pill / step pill) ----
export function toast(msg, { action, onAction, ms = 3200 } = {}) {
  const host = $("#toasts");
  const el = h(`<div class="toast"><span>${msg}</span>${action ? `<button class="toast-act">${esc(action)}</button>` : ""}</div>`);
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add("in"));
  const done = () => { el.classList.remove("in"); setTimeout(() => el.remove(), 250); };
  if (action) el.querySelector(".toast-act").onclick = () => { onAction?.(); done(); };
  setTimeout(done, ms);
}

// ---- popover menus ----
let openMenu = null;
export function closeMenu() { if (openMenu) { openMenu.el.remove(); openMenu.onClose?.(); openMenu = null; } }
/** items: [{label, icon, hint, onClick, checked, danger, sub}] | "-" | {heading} | {html, onMount} */
export function menu(anchor, items, { align = "start", side = "bottom", cls = "", onClose, width } = {}) {
  closeMenu();
  const el = h(`<div class="menu ${cls}" role="menu"></div>`);
  if (width) el.style.width = width + "px";
  for (const it of items) {
    if (it === "-") { el.appendChild(h(`<div class="menu-sep"></div>`)); continue; }
    if (it.heading) { el.appendChild(h(`<div class="menu-h">${esc(it.heading)}</div>`)); continue; }
    if (it.html) { const c = h(`<div class="menu-custom">${it.html}</div>`); el.appendChild(c); it.onMount?.(c); continue; }
    const b = h(`<button class="menu-i ${it.danger ? "danger" : ""}" role="menuitem">
      <span class="menu-ic">${it.checked ? icon("check", 16) : it.icon ? icon(it.icon, 16) : ""}</span>
      <span class="menu-l">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</span>
      ${it.hint ? kbd(it.hint) : ""}${it.right ? `<span class="menu-r">${esc(it.right)}</span>` : ""}</button>`);
    b.onclick = e => { e.stopPropagation(); if (!it.keepOpen) closeMenu(); it.onClick?.(); };
    el.appendChild(b);
  }
  document.body.appendChild(el);
  place(el, anchor, { align, side });
  openMenu = { el, onClose };
  setTimeout(() => el.querySelector("button")?.focus({ preventScroll: true }), 0);
  return el;
}
export function place(el, anchor, { align = "start", side = "bottom", gap = 6 } = {}) {
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  const w = el.offsetWidth, hgt = el.offsetHeight;
  let x = align === "end" ? r.right - w : align === "center" ? r.left + r.width / 2 - w / 2 : r.left;
  let y = side === "top" ? r.top - hgt - gap : r.bottom + gap;
  if (y + hgt > innerHeight - 8) y = Math.max(8, r.top - hgt - gap);
  x = clamp(x, 8, innerWidth - w - 8);
  el.style.left = x + "px"; el.style.top = y + "px";
}
document.addEventListener("pointerdown", e => { if (openMenu && !openMenu.el.contains(e.target) && !e.target.closest("[data-menu-anchor]")) closeMenu(); }, true);

// ---- modal (rename / confirm) ----
export function prompt({ title, value = "", ok = "Save", placeholder = "" }) {
  return new Promise(res => {
    const el = h(`<div class="scrim"><form class="dialog"><h3>${esc(title)}</h3>
      <input class="field" value="${esc(value)}" placeholder="${esc(placeholder)}" autofocus>
      <div class="dialog-b"><button type="button" class="btn ghost" data-x>Cancel</button><button class="btn primary">${esc(ok)}</button></div></form></div>`);
    document.body.appendChild(el);
    const inp = el.querySelector("input"); inp.focus(); inp.select();
    const done = v => { el.remove(); res(v); };
    el.querySelector("[data-x]").onclick = () => done(null);
    el.onclick = e => { if (e.target === el) done(null); };
    el.querySelector("form").onsubmit = e => { e.preventDefault(); done(inp.value.trim() || null); };
    inp.onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); done(null); } };
  });
}

// ---- accent colours, for canvases that can't read CSS variables ----
export const ACCENTS = { ink: "Ink", teal: "Teal", terracotta: "Terracotta", forest: "Forest", slate: "Slate blue" };
export function accent() {
  const cs = getComputedStyle(document.body), v = k => cs.getPropertyValue(k).trim();
  return { a: v("--accent"), a2: v("--accent-2"), soft: v("--accent-soft"), line: v("--accent-line") };
}
export function hexA(hex, alpha) { const n = parseInt(hex.replace("#", ""), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`; }

// ---- tiny event bus ----
const subs = {};
export const bus = {
  on(ev, fn) { (subs[ev] ||= []).push(fn); },
  emit(ev, ...a) { (subs[ev] || []).forEach(f => f(...a)); },
};
