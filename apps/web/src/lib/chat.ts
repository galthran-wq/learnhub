// The client side of the chat contract (11 §Chat over the project WebSocket).
//   chat_send {chat_id?, text, quotes, source?, device, walkthrough?: "prev"|"next"|"exit"} → {chat_id, turn_id}
//   events chat_delta {text} · chat_tool {name, args, status, summary?, offset?} · chat_done {message} · chat_error {code, message}
//   chat_stop {chat_id, turn_id}; chat_done follows every started turn (stopped: true after chat_stop).
// REST: GET/POST /api/p/{p}/chats, GET /api/p/{p}/chats/{id}, GET /api/tutor.
import { api, type ChatSummary } from "./api";
import { device, isIpad } from "./host";
import { live } from "./live";
import { native } from "./nativeBridge";
import { createStore } from "./store";

export interface ChatQuote { source: string; page: number; quote: string; prefix?: string; suffix?: string; anchor?: unknown }
/** A tool call; `offset` is where it happened in the (left-trimmed) assistant text (contract 11). */
export interface ToolLine { name: string; status: "started" | "done" | "error"; summary?: string; args?: unknown; offset?: number }
export interface Walkthrough { step: number; total: number; title?: string; active?: boolean }
export interface ChatMsg {
  id: string; role: "user" | "assistant" | "tool" | "system"; text: string; quotes?: ChatQuote[]; tools?: ToolLine[];
  walkthrough?: Walkthrough; suggestions?: string[]; stopped?: boolean; error?: { code: string; message: string }; at?: string; turnId?: string;
}
interface Turn { turnId: string; text: string; tools: ToolLine[]; error?: { code: string; message: string } }
export interface TutorStatus { configured: boolean; model?: string; message?: string; costs?: { today?: number; month?: number; daily_cap?: number; monthly_cap?: number } }

interface ChatState {
  project: string | null;
  open: boolean;
  chats: ChatSummary[] | null;
  activeId: string | null; // null = a new chat that has no id yet
  messages: Record<string, ChatMsg[]>;
  turns: Record<string, Turn | undefined>; // in-flight assistant turn per chat
  pendingNew: ChatMsg[]; // messages of the new chat before the server gave it an id
  tray: ChatQuote[];
  walk: (Walkthrough & { chatId: string }) | null;
  tutor: TutorStatus | null; // null = unknown (or a server without the tutor)
}

export const chat = createStore<ChatState>({
  project: null, open: !isIpad && innerWidth >= 1280, chats: null, activeId: null, messages: {}, turns: {}, pendingNew: [], tray: [], walk: null, tutor: null,
});
const set = (f: (s: ChatState) => Partial<ChatState>) => chat.set((s) => ({ ...s, ...f(s) }));

let msgSeq = 0;
const doneTurns = new Set<string>(); // chat_done can arrive before the chat_send reply
const mid = () => `m${Date.now().toString(36)}${msgSeq++}`;

export const ERRORS: Record<string, string> = {
  not_configured: "The tutor is not configured on the server yet (OPENROUTER_API_KEY is missing).",
  cost_cap: "The tutor's spending cap is reached for now.",
  busy: "The tutor is still answering. Wait for it, or press Stop.",
  no_reader: "No reader was open for the tutor to show the passage in.",
};
export const errorText = (e: { code?: string; message?: string }) => ERRORS[e.code ?? ""] ?? (e.code === "model_error" ? `The model returned an error: ${e.message ?? ""}` : e.message || "Something went wrong.");

/** Messages as stored by the server (contract §Chat message shapes); lenient about older shapes. */
export function normalizeMessage(m: any): ChatMsg {
  const role = m?.role === "user" ? "user" : m?.role === "tool" ? "tool" : m?.role === "system" ? "system" : "assistant";
  let text = "";
  if (typeof m?.text === "string") text = m.text;
  else if (typeof m?.content === "string") text = m.content;
  else if (Array.isArray(m?.content)) text = m.content.map((b: any) => (typeof b === "string" ? b : b?.type === "text" ? b.text : "")).join("");
  const tools: ToolLine[] | undefined = Array.isArray(m?.tools) ? m.tools.map((t: any) => ({ name: t.name ?? "tool", status: t.status ?? "done", summary: t.summary, args: t.args, ...(typeof t.offset === "number" ? { offset: t.offset } : {}) })) : undefined;
  const w = m?.walkthrough && typeof m.walkthrough === "object" ? m.walkthrough : undefined;
  return {
    id: m?.id ?? mid(), role, text, tools,
    quotes: Array.isArray(m?.quotes) ? m.quotes : undefined,
    walkthrough: w, suggestions: Array.isArray(m?.suggestions) ? m.suggestions.filter((x: unknown) => typeof x === "string") : undefined,
    stopped: !!m?.stopped, error: m?.error && typeof m.error === "object" ? m.error : undefined, at: m?.at, turnId: m?.turn_id,
  };
}

export function setChatProject(project: string) {
  if (chat.get().project === project) return;
  set(() => ({ project, chats: null, activeId: null, messages: {}, turns: {}, pendingNew: [], walk: null }));
  void loadChats();
  void loadTutor();
  const l = live(project);
  l.on("chat_delta", (p) => onTurn(p, (t) => ({ ...t, text: t.text + (p.text ?? "") })));
  l.on("chat_tool", (p) => onTurn(p, (t) => {
    const tools = [...t.tools];
    const i = tools.findIndex((x) => x.name === p.name && x.status === "started");
    const offset = typeof p.offset === "number" ? p.offset : t.text.replace(/^\s+/, "").length;
    const line: ToolLine = { name: p.name, status: p.status, summary: p.summary, args: p.args, offset };
    if (i >= 0 && p.status !== "started") tools[i] = { ...tools[i], ...line, offset: tools[i].offset ?? offset }; else tools.push(line);
    return { ...t, tools };
  }));
  // an error ends the turn at once (a turn that never started gets no chat_done); a later chat_done replaces it
  l.on("chat_error", (p) => {
    const id = p.chat_id as string;
    if (!id) return;
    if (p.code === "not_configured") set((s) => ({ tutor: { ...(s.tutor ?? {}), configured: false, message: p.message } }));
    const turn = chat.get().turns[id];
    const msg: ChatMsg = { id: mid(), role: "assistant", text: turn?.text ?? "", tools: turn?.tools.length ? turn.tools : undefined, error: { code: p.code, message: p.message }, turnId: p.turn_id };
    if (p.turn_id) doneTurns.add(p.turn_id);
    set((s) => ({ messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), msg] }, turns: { ...s.turns, [id]: undefined } }));
  });
  l.on("chat_done", (p) => {
    const id = p.chat_id as string;
    const turn = doneTurns.has(p.turn_id) ? undefined : chat.get().turns[id];
    if (p.turn_id) doneTurns.add(p.turn_id);
    const msg = normalizeMessage(p.message ?? {});
    if (!msg.text && turn?.text) msg.text = turn.text;
    if (!msg.tools?.length && turn?.tools.length) msg.tools = turn.tools;
    if (!msg.error && turn?.error) msg.error = turn.error;
    msg.turnId = msg.turnId ?? p.turn_id;
    set((s) => {
      const list = s.messages[id] ?? [];
      const i = p.turn_id ? list.findIndex((m) => m.role === "assistant" && m.turnId === p.turn_id) : -1;
      if (i >= 0) { const prev = list[i]; const merged = { ...msg, text: msg.text || prev.text, error: msg.error ?? prev.error }; return { messages: { ...s.messages, [id]: list.map((m, k) => (k === i ? merged : m)) }, turns: { ...s.turns, [id]: undefined } }; }
      return { messages: { ...s.messages, [id]: [...list, msg] }, turns: { ...s.turns, [id]: undefined } };
    });
    updateWalk(id, msg);
    void loadChats();
  });
}

function onTurn(p: any, f: (t: Turn) => Turn) {
  const id = p.chat_id as string;
  if (!id || doneTurns.has(p.turn_id)) return;
  set((s) => {
    const cur = s.turns[id] ?? { turnId: p.turn_id, text: "", tools: [] };
    return { turns: { ...s.turns, [id]: f(cur) } };
  });
}

/** The walkthrough state comes from the latest assistant message's `walkthrough` ({active, step, total, title?}). */
function updateWalk(chatId: string, msg: ChatMsg) {
  if (msg.role !== "assistant") return;
  const prev = chat.get().walk;
  const w = msg.walkthrough;
  if (w && w.active !== false && w.step >= 1) set(() => ({ walk: { ...w, chatId } }));
  else if (!prev || prev.chatId === chatId) set(() => ({ walk: null }));
  const cur = chat.get().walk;
  if (isIpad && JSON.stringify(cur) !== JSON.stringify(prev)) native.send("walkthrough", cur ? { active: true, step: cur.step, total: cur.total, title: cur.title } : { active: false });
}

export async function loadTutor() {
  try {
    const r = await fetch("/api/tutor", { credentials: "same-origin" });
    if (r.ok) { const t = (await r.json()) as TutorStatus; set(() => ({ tutor: t })); }
  } catch { /* older server */ }
}

export async function loadChats() {
  const p = chat.get().project;
  if (!p) return;
  try { const list = await api.chats(p); set(() => ({ chats: list })); }
  catch { set(() => ({ chats: [] })); }
}

export async function openChat(id: string | null) {
  set(() => ({ activeId: id }));
  const p = chat.get().project;
  if (!p || !id) return;
  try {
    const c = await api.chat(p, id);
    const msgs = (c.messages ?? []).map(normalizeMessage);
    set((s) => ({ messages: { ...s.messages, [id]: msgs } }));
    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
    if (lastAssistant) updateWalk(id, lastAssistant);
    else if (chat.get().walk?.chatId === id) set(() => ({ walk: null }));
  } catch { /* keep what we have */ }
}

export async function newChat(source?: string) {
  const p = chat.get().project;
  set(() => ({ activeId: null, pendingNew: [] }));
  if (!p) return;
  try {
    const c = await api.newChat(p, source ?? currentSource());
    set((s) => ({ activeId: c.id, chats: [c, ...(s.chats ?? []).filter((x) => x.id !== c.id)], messages: { ...s.messages, [c.id]: [] } }));
  } catch { /* the first chat_send creates it */ }
}

export function addQuote(q: ChatQuote) {
  set((s) => ({ tray: [...s.tray, q], open: true }));
  setTimeout(() => document.getElementById("tutor-input")?.focus(), 60);
}
export const removeQuote = (i: number) => set((s) => ({ tray: s.tray.filter((_, k) => k !== i) }));
export const toggleChat = () => set((s) => ({ open: !s.open }));
export const setChatOpen = (open: boolean) => set(() => ({ open }));

/** Source the user is reading now (sent with chat_send). Set by the workspace (PC) or the shell's view_changed (iPad). */
let currentSource: () => string | undefined = () => undefined;
export function setCurrentSourceGetter(f: () => string | undefined) { currentSource = f; }

export async function send(text: string, extra: { walkthrough?: "prev" | "next" | "exit" } = {}) {
  const s = chat.get();
  const p = s.project;
  if (!p || !text.trim()) return;
  const quotes = s.tray;
  const user: ChatMsg = { id: mid(), role: "user", text, quotes: quotes.length ? quotes : undefined, at: new Date().toISOString() };
  const id = s.activeId;
  if (id) set((st) => ({ tray: [], messages: { ...st.messages, [id]: [...(st.messages[id] ?? []), user] }, turns: { ...st.turns, [id]: { turnId: "", text: "", tools: [] } } }));
  else set((st) => ({ tray: [], pendingNew: [...st.pendingNew, user] }));
  try {
    const r = await live(p).request("chat_send", { ...(id ? { chat_id: id } : {}), text, quotes, source: currentSource(), device, ...extra });
    const cid = r.chat_id as string;
    if (!id) set((st) => ({ activeId: cid, pendingNew: [], messages: { ...st.messages, [cid]: [...st.pendingNew, ...(st.messages[cid] ?? [])] } }));
    set((st) => {
      if (doneTurns.has(r.turn_id)) return { turns: { ...st.turns, [cid]: undefined } };
      const t = st.turns[cid];
      return { turns: { ...st.turns, [cid]: { turnId: r.turn_id, text: t?.text ?? "", tools: t?.tools ?? [], error: t?.error } } };
    });
  } catch (e: any) {
    const err: ChatMsg = { id: mid(), role: "system", text: e?.code === "unknown_type" ? "The tutor isn't available on this server yet." : errorText(e ?? {}), error: { code: e?.code ?? "error", message: String(e?.message ?? e) } };
    if (id) set((st) => ({ messages: { ...st.messages, [id]: [...(st.messages[id] ?? []), err] }, turns: { ...st.turns, [id]: undefined } }));
    else set((st) => ({ pendingNew: [...st.pendingNew, err] }));
  }
}

export async function stop() {
  const s = chat.get();
  if (!s.project || !s.activeId) return;
  const t = s.turns[s.activeId];
  if (!t) return;
  try { await live(s.project).request("chat_stop", { chat_id: s.activeId, turn_id: t.turnId }); } catch { /* */ }
}

/** Walkthrough controls (chat, the step pill, arrow keys, the iPad shell): chat_send with `walkthrough`. */
export function walkStep(action: "next" | "prev" | "exit") {
  const w = chat.get().walk;
  if (!w) return;
  if (chat.get().activeId !== w.chatId) set(() => ({ activeId: w.chatId }));
  if (action === "exit") {
    set(() => ({ walk: null }));
    if (isIpad) native.send("walkthrough", { active: false });
  }
  void send(action === "next" ? "Next" : action === "prev" ? "Back" : "Stop", { walkthrough: action });
}
