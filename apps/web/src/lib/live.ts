// The project's live channel (README §Live channel): `{id, type, payload}` messages over one WebSocket.
// - client → server requests get exactly one reply `{id, ok, result | error}`;
// - server → client events have `id: ""` (file_changed, commit, source_status, presence, chat_*);
// - server → client requests (`srv_…`) are the client tools; registered handlers answer them.
import { device, deviceKind } from "./host";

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
  status: "connecting" | "open" | "closed" = "connecting";
  lastViewState: unknown = null;

  constructor(public project: string) { this.connect(); }

  private connect() {
    if (this.closed) return;
    this.status = "connecting";
    this.ready = new Promise((r) => (this.markReady = r));
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/p/${encodeURIComponent(this.project)}/ws`);
    this.ws = ws;
    ws.onopen = async () => {
      this.retry = 0;
      try {
        await this.rawRequest("hello", { device, kind: deviceKind });
        if (this.lastViewState) void this.rawRequest("view_state", this.lastViewState).catch(() => {});
        this.status = "open";
        this.markReady();
        this.dispatch("_open", {});
      } catch { ws.close(); }
    };
    ws.onmessage = (e) => { try { this.onMessage(JSON.parse(e.data)); } catch { /* bad frame */ } };
    ws.onclose = (e) => {
      this.status = "closed";
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new ToolError("disconnected", "connection lost")); }
      this.pending.clear();
      this.dispatch("_close", { code: e.code });
      if (this.closed || e.code === 4401 || e.code === 4404 || e.code === 4403) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  close() { this.closed = true; this.ws?.close(); }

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
}

const conns = new Map<string, Live>();
export function live(project: string): Live {
  let c = conns.get(project);
  if (!c) { c = new Live(project); conns.set(project, c); }
  return c;
}
declare global { interface Window { lhLive?: (p: string) => Live } }
window.lhLive = live; // test hook
