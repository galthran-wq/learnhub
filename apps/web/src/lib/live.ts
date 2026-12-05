// The project's live channel (README §Live channel): `{id, type, payload}` messages over one WebSocket.
// - client → server requests get exactly one reply `{id, ok, result | error}`;
// - server → client events have `id: ""` (file_changed, commit, source_status, presence, chat_*);
// - server → client requests (`srv_…`) are the client tools; registered handlers answer them.
// Reconnecting (spec 11 §Reconnecting): with backoff after a drop, and at once when the page comes back
// (`visibilitychange` → visible, `pageshow`, `online`, the iPad shell's `app_active`). A socket that looks open after
// the page was suspended is checked with a ping and replaced if it doesn't answer. `_open` / `_close` / `_resume` are
// dispatched to listeners (the chat resyncs on them); `status` changes go to `onStatus`.
import { device, deviceKind } from "./host";
import { native } from "./nativeBridge";

export interface Msg { id: string; type: string; payload?: any; ok?: boolean; result?: any; error?: { code: string; message: string } }
export type ToolHandler = (payload: any) => Promise<unknown> | unknown;
export class ToolError extends Error { constructor(public code: string, message: string) { super(message); } }

type Listener = (payload: any, type: string) => void;

export class Live {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void; timer: ReturnType<typeof setTimeout> }>();
  private listeners = new Map<string, Set<Listener>>();
  private handlers = new Map<string, ToolHandler>();
  private retry = 0;
  private closed = false;
  private ready: Promise<void> = Promise.resolve();
  private markReady: () => void = () => {};
  private timer: ReturnType<typeof setTimeout> | null = null; // the next reconnect attempt
  private final = false; // closed for good (4401/4403/4404)
  private statusListeners = new Set<(s: Live["status"]) => void>();
  private unhook: () => void = () => {};
  status: "connecting" | "open" | "closed" = "connecting";
  lastViewState: unknown = null;

  constructor(public project: string) {
    this.connect();
    const resume = () => { if (document.visibilityState !== "hidden") this.resume(); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", resume);
    const offNative = native.on("app_active", () => { this.resume(); });
    this.unhook = () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", resume);
      offNative();
    };
  }

  private setStatus(s: Live["status"]) {
    if (this.status === s) return;
    this.status = s;
    this.statusListeners.forEach((l) => l(s));
  }

  /** Status changes (connecting / open / closed); returns the unsubscribe. */
  onStatus(l: (s: Live["status"]) => void) { this.statusListeners.add(l); return () => { this.statusListeners.delete(l); }; }

  private connect() {
    if (this.closed || this.final) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.setStatus("connecting");
    this.ready = new Promise((r) => (this.markReady = r));
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/p/${encodeURIComponent(this.project)}/ws`);
    this.ws = ws;
    // a handshake that hangs (a network that died while the page was suspended) is given up and retried
    const stuck = setTimeout(() => { if (this.ws === ws && ws.readyState === WebSocket.CONNECTING) ws.close(); }, 10_000);
    ws.onopen = async () => {
      clearTimeout(stuck);
      try {
        await this.rawRequest("hello", { device, kind: deviceKind });
        if (this.ws !== ws) return;
        this.retry = 0;
        if (this.lastViewState) void this.rawRequest("view_state", this.lastViewState).catch(() => {});
        this.setStatus("open");
        this.markReady();
        this.dispatch("_open", {});
      } catch { ws.close(); }
    };
    ws.onmessage = (e) => { if (this.ws !== ws) return; try { this.onMessage(JSON.parse(e.data)); } catch { /* bad frame */ } };
    ws.onclose = (e) => {
      clearTimeout(stuck);
      if (this.ws !== ws) return; // a socket we already replaced
      this.ws = null;
      this.setStatus("closed");
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new ToolError("disconnected", "connection lost")); }
      this.pending.clear();
      this.dispatch("_close", { code: e.code });
      if (e.code === 4401 || e.code === 4404 || e.code === 4403) this.final = true;
      if (this.closed || this.final) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  /** The page is visible again (or back online): reconnect now, or check that the open socket still works. */
  resume() {
    if (this.closed || this.final) return;
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      this.retry = 0;
      if (ws) { ws.onclose = null; this.ws = null; this.failPending(); this.setStatus("closed"); this.dispatch("_close", { code: 1006 }); }
      this.connect();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN || this.status !== "open") return; // a connection attempt is under way
    // the socket may have died while the page was suspended without telling us: one ping, else a new socket
    this.rawRequest("ping", {}, 4000).then(() => this.dispatch("_resume", {}), () => {
      if (this.ws !== ws) return;
      this.retry = 0;
      ws.onclose = null;
      try { ws.close(); } catch { /* */ }
      this.ws = null;
      this.failPending();
      this.setStatus("closed");
      this.dispatch("_close", { code: 1006 });
      this.connect();
    });
  }

  private failPending() {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new ToolError("disconnected", "connection lost")); }
    this.pending.clear();
  }

  close() { this.closed = true; if (this.timer) clearTimeout(this.timer); this.unhook(); this.ws?.close(); }

  private async onMessage(m: Msg) {
    if (m.id && this.pending.has(m.id) && (m.ok !== undefined)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result); else p.reject(new ToolError(m.error?.code ?? "error", m.error?.message ?? "request failed"));
      return;
    }
    if (!m.id) { this.dispatch(m.type, m.payload ?? {}); return; }
    // a server -> client request (client tool)
    const h = this.handlers.get(m.type);
    // replies carry no `type`: that is how the server tells them from requests
    let reply: Omit<Msg, "type">;
    if (!h) reply = { id: m.id, ok: false, error: { code: "unknown_type", message: `no handler for ${m.type}` } };
    else {
      try { reply = { id: m.id, ok: true, result: (await h(m.payload ?? {})) ?? {} }; }
      catch (e: any) { reply = { id: m.id, ok: false, error: { code: e?.code || "error", message: String(e?.message || e) } }; }
    }
    this.ws?.readyState === WebSocket.OPEN && this.ws.send(JSON.stringify(reply));
  }

  private dispatch(type: string, payload: any) {
    this.listeners.get(type)?.forEach((l) => l(payload, type));
    this.listeners.get("*")?.forEach((l) => l(payload, type));
  }

  private rawRequest(type: string, payload: unknown, timeout = 30_000): Promise<any> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new ToolError("disconnected", "not connected"));
    const id = `c${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new ToolError("timeout", type)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, type, payload }));
    });
  }

  /** A request after `hello`; waits for the connection (up to the timeout). */
  async request(type: string, payload: unknown = {}, timeout = 30_000): Promise<any> {
    await Promise.race([this.ready, new Promise((_, rej) => setTimeout(() => rej(new ToolError("disconnected", "not connected")), timeout))]);
    return this.rawRequest(type, payload, timeout);
  }

  on(type: string, l: Listener) {
    (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l);
    return () => { this.listeners.get(type)?.delete(l); };
  }

  handle(type: string, h: ToolHandler) {
    this.handlers.set(type, h);
    return () => { if (this.handlers.get(type) === h) this.handlers.delete(type); };
  }

  setViewState(v: unknown) {
    this.lastViewState = v;
    if (this.status === "open") void this.rawRequest("view_state", v).catch(() => {});
  }

  /** Test hook: drop the socket as a suspended page would (no close frame is awaited), then reconnect as usual. */
  drop() { const ws = this.ws; if (!ws) return; ws.onclose?.(new CloseEvent("close", { code: 1006 })); ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch { /* */ } }
}

const conns = new Map<string, Live>();
export function live(project: string): Live {
  let c = conns.get(project);
  if (!c) { c = new Live(project); conns.set(project, c); }
  return c;
}
declare global { interface Window { lhLive?: (p: string) => Live } }
window.lhLive = live; // test hook
