// The iPad bridge (contract 11 §iPad bridge, decisions 0003 and 0023): web app ↔ native shell, `{id, type,
// payload}` envelopes.
//   web → native:  await window.webkit.messageHandlers.lh.postMessage(env) → reply envelope
//   native → web:  window.lhBridge.receive(env) → value (requests) or nothing (events, id "")
import { shell } from "./host";

export interface Reply<T = unknown> { id: string; ok: boolean; result?: T; error?: { code: string; message: string } }

/** An ink layer that isn't a book page (a note). */
export interface InkSurface {
  /** Base path of the layer's files: `notes/…/<slug>` (+ .pkdrawing|.ink.png|.ink.json). */
  layer: string;
  kind: "note";
  /** In the scroller's content coordinates (px). Layer pt × `scale` = px. */
  rect: [number, number, number, number];
}
/** Where the ink layers of one scroll container are (one per pane showing a book or a note). CSS px. */
export interface InkScroller {
  id: string;
  project: string;
  /** The scroller's scrollport in viewport px. */
  rect: [number, number, number, number];
  /** scrollWidth, scrollHeight */
  content: [number, number];
  /** scrollLeft, scrollTop when the report was made */
  scroll: [number, number];
  /** CSS px per layer pt (the reader's zoom, the note column's zoom). */
  scale: number;
  /** A reader: the shell's pinch zooms it. */
  zoomable: boolean;
  /** Book pages laid out in this scroller: page `first + i` (1-based) is at `rects[4i…4i+3]` (content px, x y w h);
   *  its layer is `prefix` + the page number in 4 digits (`ink/<source>/0012`). */
  pages: { prefix: string; first: number; rects: number[] } | null;
  surfaces: InkSurface[];
  /** sha of each layer's .pkdrawing on the server (layers without one have no entry). null: the list isn't loaded
   *  yet, so don't sync. */
  shas: Record<string, string> | null;
}
export type InkToolName = "pen" | "highlighter" | "eraser" | "lasso" | "select";
export interface InkToolState { tool: InkToolName; color: string; width: number; eraser: "stroke" | "pixel" }

/** Web → native message types. */
export interface ToNative {
  /** Voice call (S9): before the mic opens, the shell sets AVAudioSession to .playAndRecord / .voiceChat (hardware
   *  echo cancellation); after hang-up it deactivates it. */
  voice_audio_session: { active: boolean };
  /** Every ink scroller on screen, sent whenever any of them moves, resizes, zooms or relays out (not on scroll). */
  ink_layout: { seq: number; scrollers: InkScroller[]; occluders: [number, number, number, number][] };
  ink_tool: InkToolState;
  ink_undo: { action: "undo" | "redo" };
  /** The web app's session ended (401) or the user logged out: the shell shows its login screen. */
  auth_required: { logout?: boolean };
  /** Full screen on or off (spec 12): the shell hides the status bar and its own chrome while on. */
  fullscreen: { active: boolean };
}
/** Native → web message types. */
export interface FromNative {
  /** Pencil double-tap or squeeze changed the tool. */
  ink_tool_changed: Partial<InkToolState>;
  /** Pencil double-tap or squeeze asks for the tool's options (colours). */
  ink_palette: Record<string, never>;
  /** The Pencil is in use (a touch, hover, double-tap or squeeze) or has been idle for a while: the strip shows or hides. */
  pencil_active: { active: boolean };
  ink_state: { canUndo: boolean; canRedo: boolean };
  /** Bottom of a note's ink in note px (0 = no ink): the note keeps writing room below it. */
  ink_extent: { layer: string; h: number };
  /** A finger pinch over a reader (the shell owns the gesture; WebKit's page zoom is off). */
  ink_pinch: { scroller: string; phase: "begin" | "change" | "end"; scale: number; x: number; y: number };
  /** Pencil with the "Select text" tool: select from the drag's start to (x, y), viewport px. */
  ink_select: { phase: "begin" | "change" | "end"; x: number; y: number };
  /** A Pencil tap where nothing is drawn: click at (x, y), viewport px (WebKit's own recognizers ignore the Pencil). */
  ink_tap: { x: number; y: number };
  /** Hardware-keyboard tab shortcuts the shell catches (spec 12): ⌘1–9 (9 = last), Ctrl+Tab / ⌘⇧] (1) and
   *  Ctrl+Shift+Tab / ⌘⇧[ (-1), ⌘W. */
  tab_select: { index: number };
  tab_step: { dir: 1 | -1 };
  tab_close: Record<string, never>;
  /** px of the web view's bottom the keyboard covers: the full keyboard or the compact shortcut bar (0 = none). */
  keyboard: { bottom: number };
  /** The app became active again (back from the background): reconnect the live channel and resync the chat, in
   *  case WebKit didn't fire visibilitychange after a long suspension. */
  app_active: Record<string, never>;
}

type WK = { postMessage: (env: unknown) => Promise<Reply> };
const handler = (): WK | undefined => (window as unknown as { webkit?: { messageHandlers?: { lh?: WK } } }).webkit?.messageHandlers?.lh;

let seq = 0;
export class BridgeError extends Error { constructor(public code: string, message: string) { super(message); } }

export const native = {
  get available() { return shell && !!handler(); },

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
    if (!shell || !handler()) return;
    void native.call(type, payload, 5000).catch(() => {});
  },

  on<K extends keyof FromNative>(type: K, fn: (payload: FromNative[K]) => unknown) {
    (handlers.get(type) ?? handlers.set(type, new Set()).get(type)!).add(fn as (p: unknown) => unknown);
    return () => { handlers.get(type)?.delete(fn as (p: unknown) => unknown); };
  },
};

const handlers = new Map<string, Set<(p: unknown) => unknown>>();

declare global { interface Window { lhBridge?: { receive: (env: { id?: string; type: string; payload?: unknown }) => Promise<unknown> } } }
window.lhBridge = {
  async receive(env) {
    const hs = [...(handlers.get(env.type) ?? [])];
    if (!hs.length) return env.id ? { error: "unknown_type", type: env.type } : null;
    let out: unknown = null;
    for (const h of hs) { const r = await h(env.payload ?? null); if (r !== undefined) out = r; }
    return out ?? { ok: true };
  },
};
