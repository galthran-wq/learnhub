// Message function simulating the server WebSocket / native bridge (0003):
// requests are {id, type, payload}; replies are {id, ok, result} or {id, ok:false, error:{code, message}}.
// Events go out with an empty id.
export interface Msg { id: string; type: string; payload?: any }
export type Reply = { id: string; ok: true; result: any } | { id: string; ok: false; error: { code: string; message: string } };
type Handler = (payload: any) => Promise<any> | any;

const handlers = new Map<string, Handler>();
const listeners = new Set<(m: Msg) => void>();
export const eventLog: Msg[] = [];

export function on(type: string, h: Handler) {
  handlers.set(type, h);
  return () => { if (handlers.get(type) === h) handlers.delete(type); };
}

export async function send(msg: Msg, timeoutMs = 15000): Promise<Reply> {
  const h = handlers.get(msg.type);
  if (!h) return { id: msg.id, ok: false, error: { code: "unknown_type", message: `no handler for ${msg.type}` } };
  try {
    const result = await Promise.race([
      Promise.resolve(h(msg.payload ?? {})),
      new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "timeout" })), timeoutMs)),
    ]);
    return { id: msg.id, ok: true, result: result ?? null };
  } catch (e: any) {
    return { id: msg.id, ok: false, error: { code: e?.code || "error", message: String(e?.message || e) } };
  }
}

export function emit(type: string, payload: any) {
  const m = { id: "", type, payload };
  eventLog.push(m);
  if (eventLog.length > 500) eventLog.shift();
  listeners.forEach((l) => l(m));
}
export function subscribe(l: (m: Msg) => void) { listeners.add(l); return () => listeners.delete(l); }

declare global { interface Window { lh: any } }
window.lh = Object.assign(window.lh || {}, { send, events: eventLog });
