// App chrome state (spec 12): full screen, where the chat sits (docked or floating, per device) and the tutor's
// newest marks in the reader (so a floating chat can move out of their way).
import { chat, setChatOpen } from "./chat";
import { isIpad } from "./host";
import { native } from "./nativeBridge";
import { createStore } from "./store";

// ------------------------------------------------------------------------------------------------ full screen
/** `fsChat`: the tutor shown (floating) while in full screen; entering full screen hides it. */
export const ui = createStore({ fullscreen: false, fsChat: false });
let nativeFs = false; // the document is in the browser's full screen because we asked

export function setFullscreen(on: boolean) {
  if (ui.get().fullscreen === on) return;
  ui.set({ fullscreen: on, fsChat: false });
  if (isIpad) { native.send("fullscreen", { active: on }); return; } // the shell hides the status bar
  const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  if (on && !document.fullscreenElement) {
    try {
      const p = el.requestFullscreen ? el.requestFullscreen({ navigationUI: "hide" }) : (el.webkitRequestFullscreen?.(), undefined);
      p?.then(() => { nativeFs = true; }).catch(() => {}); // refused (no user gesture, headless): chrome hiding only
    } catch { /* not supported */ }
  } else if (!on && (document.fullscreenElement || d.webkitFullscreenElement)) {
    nativeFs = false;
    void (document.exitFullscreen?.() ?? d.webkitExitFullscreen?.())?.catch?.(() => {});
  }
}
export const toggleFullscreen = () => setFullscreen(!ui.get().fullscreen);
export const setFsChat = (on: boolean) => ui.set((s) => ({ ...s, fsChat: on }));

// leaving the browser's full screen (its own Esc) leaves ours too
const onFsChange = () => { if (!document.fullscreenElement && nativeFs) { nativeFs = false; if (ui.get().fullscreen) ui.set({ fullscreen: false, fsChat: false }); } else if (document.fullscreenElement) nativeFs = true; };
document.addEventListener("fullscreenchange", onFsChange);
document.addEventListener("webkitfullscreenchange", onFsChange);

// ------------------------------------------------------------------------------------------------ chat dock
export type DockMode = "docked" | "floating";
export interface ChatDock { mode: DockMode; x: number; y: number; w: number; h: number; min: boolean }
const DOCK_KEY = "lh.chatDock";
export const FLOAT_MIN_W = 300, FLOAT_MIN_H = 260, EDGE = 8;

/** Keep a floating card inside the window (and at least its minimum size). */
export function clampRect(r: { x: number; y: number; w: number; h: number }) {
  const vw = innerWidth, vh = innerHeight;
  const w = Math.round(Math.max(Math.min(FLOAT_MIN_W, vw - 2 * EDGE), Math.min(r.w, vw - 2 * EDGE)));
  const h = Math.round(Math.max(Math.min(FLOAT_MIN_H, vh - 2 * EDGE), Math.min(r.h, vh - 2 * EDGE)));
  return { x: Math.round(Math.max(EDGE, Math.min(r.x, vw - w - EDGE))), y: Math.round(Math.max(EDGE, Math.min(r.y, vh - h - EDGE))), w, h };
}
function defaults(): ChatDock {
  const w = 380, h = Math.min(620, innerHeight - 120);
  return { mode: "docked", min: false, ...clampRect({ x: innerWidth - w - 24, y: 64, w, h }) };
}
function loadDock(): ChatDock {
  try {
    const s = JSON.parse(localStorage.getItem(DOCK_KEY) ?? "null");
    if (s && (s.mode === "docked" || s.mode === "floating")) return { ...defaults(), ...s, min: false, ...clampRect({ ...defaults(), ...s }) };
  } catch { /* fall through */ }
  return defaults();
}
export const chatDock = createStore<ChatDock>(loadDock());
const saveDock = () => { const { mode, x, y, w, h } = chatDock.get(); localStorage.setItem(DOCK_KEY, JSON.stringify({ mode, x, y, w, h })); };

export function setDockMode(mode: DockMode) { chatDock.set((d) => ({ ...d, mode, min: false })); saveDock(); }
export const toggleDock = () => setDockMode(chatDock.get().mode === "docked" ? "floating" : "docked");
/** Move or resize the floating card; `remember`: a user's drag (a move out of the tutor's way is not kept). */
export function setFloatRect(r: { x: number; y: number; w: number; h: number }, remember = true) {
  chatDock.set((d) => ({ ...d, ...clampRect(r) }));
  if (remember) saveDock();
}
export const setChatMin = (min: boolean) => chatDock.set((d) => (d.min === min ? d : { ...d, min }));
addEventListener("resize", () => { const d = chatDock.get(); const c = clampRect(d); if (c.x !== d.x || c.y !== d.y || c.w !== d.w || c.h !== d.h) chatDock.set({ ...d, ...c }); });

// ------------------------------------------------------------------------------------------------ tutor marks
/** Bumped when the tutor (or a page chip) puts a new mark in the reader; `hl`: a new highlight's annotation id. */
export const tutorMarks = createStore<{ seq: number; hl?: string }>({ seq: 0 });
export const bumpMarks = (hl?: string) => tutorMarks.set((m) => ({ seq: m.seq + 1, hl }));

// ------------------------------------------------------------------------------------------------ the tutor's visibility
/** ⌘J: show or hide the tutor. In full screen it comes up floating; a minimised card is restored first. */
export function toggleTutor() {
  if (ui.get().fullscreen) { const on = !ui.get().fsChat; setFsChat(on); if (on) setChatMin(false); return; }
  const c = chat.get();
  if (c.open && chatDock.get().mode === "floating" && chatDock.get().min) { setChatMin(false); return; }
  setChatOpen(!c.open);
}
/** The tutor is on screen (docked, floating or as the minimised pill). */
export const tutorShown = () => (ui.get().fullscreen ? ui.get().fsChat : chat.get().open);
// a passage added to the question brings the tutor up: restored from the pill, and floating in full screen
let trayLen = 0;
chat.subscribe(() => {
  const n = chat.get().tray.length;
  if (n > trayLen) { setChatMin(false); if (ui.get().fullscreen) setFsChat(true); }
  trayLen = n;
});
