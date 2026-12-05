// The iPad bridge (contract §iPad bridge, 0003): web panel ↔ native shell, `{id, type, payload}` envelopes.
//   web → native:  await window.webkit.messageHandlers.lh.postMessage(env) → reply envelope
//   native → web:  window.lhBridge.receive(env) → value (requests) or nothing (events, id "")
import { isIpad } from "./host";

export interface Reply<T = unknown> { id: string; ok: boolean; result?: T; error?: { code: string; message: string } }

/** Web → native message types. */
export interface ToNative {
  get_view_state: Record<string, never>;
  navigate: { source: string; page: number; quote?: string };
  highlight: { source: string; quote: string; page?: number; color?: string; note?: string };
  annotate: { source: string; items: unknown[] };
  clear_annotations: { source: string };
  open: { url: string };
  walkthrough: { active: boolean; step?: number; total?: number; title?: string };
  focus_changed: { focused: boolean };
  focus_reader: Record<string, never>;
  /** A note is on screen in ink mode (`lhHost.noteInk`), or none (`path: null`). */
  note_view: { path: string | null; column?: number };
  /** Voice call (S9): before the mic opens, the shell sets AVAudioSession to .playAndRecord / .voiceChat (hardware
   *  echo cancellation); after hang-up it deactivates it. */
  voice_audio_session: { active: boolean };
  /** Full screen on or off (spec 12): the shell hides the status bar and its own chrome while on. */
  fullscreen: { active: boolean };
}
export type QuoteIn = { source: string; page: number; quote: string; prefix?: string; suffix?: string };
/** Native → web message types. */
export interface FromNative {
  ask_tutor: { quotes: QuoteIn[] };
  insert_quote: QuoteIn;
  walkthrough_step: { action: "next" | "prev" | "exit" };
  focus_input: Record<string, never>;
  blur_input: Record<string, never>;
  view_changed: { source: string; page: number; visible_pages?: number[] };
  selection_changed: (QuoteIn & { prefix?: string; suffix?: string }) | null;
  /** Bottom of the note's ink in note px (0 = no ink): the note keeps writing room below it. */
  ink_extent: { h: number };
  /** Hardware-keyboard tab shortcuts the shell catches (spec 12): ⌘1–9 (9 = last), Ctrl+Tab / ⌘⇧] (1) and
   *  Ctrl+Shift+Tab / ⌘⇧[ (-1), ⌘W. */
  tab_select: { index: number };
  tab_step: { dir: 1 | -1 };
  tab_close: Record<string, never>;
}

type WK = { postMessage: (env: unknown) => Promise<Reply> };
const handler = (): WK | undefined => (window as unknown as { webkit?: { messageHandlers?: { lh?: WK } } }).webkit?.messageHandlers?.lh;

let seq = 0;
export class BridgeError extends Error { constructor(public code: string, message: string) { super(message); } }

export const native = {
  get available() { return isIpad && !!handler(); },

  /** Request to the shell; resolves with `result`, rejects with BridgeError. */
  async call<K extends keyof ToNative>(type: K, payload: ToNative[K], timeoutMs = 15_000): Promise<any> {
    const h = handler();
    if (!h) throw new BridgeError("no_native", "not running in the iPad shell");
    const id = `w${++seq}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = await Promise.race([
        h.postMessage({ id, type, payload }),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new BridgeError("timeout", type)), timeoutMs); }),
      ]);
      if (!reply || typeof reply !== "object") return reply;
      if (reply.ok === false) throw new BridgeError(reply.error?.code ?? "native_error", reply.error?.message ?? type);
      return "result" in reply ? reply.result : reply;
    } finally { clearTimeout(timer); }
  },

  /** Fire and forget (still a request on the native side; errors are ignored). */
  send<K extends keyof ToNative>(type: K, payload: ToNative[K]) {
    if (!handler()) return;
    void native.call(type, payload, 5000).catch(() => {});
  },

  on<K extends keyof FromNative>(type: K, fn: (payload: FromNative[K]) => unknown) {
    (handlers.get(type) ?? handlers.set(type, new Set()).get(type)!).add(fn as (p: unknown) => unknown);
    return () => { handlers.get(type)?.delete(fn as (p: unknown) => unknown); };
  },
};

const handlers = new Map<string, Set<(p: unknown) => unknown>>();
const lastEvents = new Map<string, unknown>();
export const lastNative = <K extends keyof FromNative>(type: K) => lastEvents.get(type) as FromNative[K] | undefined;

declare global { interface Window { lhBridge?: { receive: (env: { id?: string; type: string; payload?: unknown }) => Promise<unknown> } } }
window.lhBridge = {
  async receive(env) {
    if (!env.id) lastEvents.set(env.type, env.payload ?? null);
    const hs = [...(handlers.get(env.type) ?? [])];
    if (!hs.length) return env.id ? { error: "unknown_type", type: env.type } : null;
    let out: unknown = null;
    for (const h of hs) { const r = await h(env.payload ?? null); if (r !== undefined) out = r; }
    return out ?? { ok: true };
  },
};

// keyboard plumbing: tell the shell when a text input has focus (so its shortcuts stand back)
if (isIpad) {
  const isText = (el: Element | null) => !!el && (el.matches("input, textarea") || (el as HTMLElement).isContentEditable);
  addEventListener("focusin", (e) => { if (isText(e.target as Element)) native.send("focus_changed", { focused: true }); });
  addEventListener("focusout", (e) => { if (isText(e.target as Element)) native.send("focus_changed", { focused: false }); });
  addEventListener("keydown", (e) => { if (e.key === "Escape") native.send("focus_reader", {}); });
}
