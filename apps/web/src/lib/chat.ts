// The client side of the chat contract (11 §Chat over the project WebSocket).
//   chat_send {chat_id?, text, quotes, source?, device, walkthrough?: "prev"|"next"|"exit", model?, msg_id?} → {chat_id, turn_id, steer?}
//   events chat_delta {text} · chat_tool {name, args, status, summary?, offset?} · chat_steer {message} · chat_done {message, steers_unused?} · chat_error {code, message}
//   · chat_title {chat_id, title} (the memory model named the chat after its first exchange)
// Walkthrough Next / Back / End presses are control events: chat_send with `walkthrough`, stored as a user message with
// `walkthrough` (and `to`, the step it moved to) and shown as a thin divider ("→ Step 2 · Title"), not a bubble.
//   chat_stop {chat_id, turn_id}; chat_done follows every started turn (stopped: true after chat_stop).
// Steering: a message sent while the tutor answers goes to the running turn. It shows as "queued" under the answer
// until the turn reads it (chat_steer); then the answer so far is frozen above it and the rest streams below. One the
// turn never read (steers_unused) is sent as a turn of its own, or put back in the composer after a stop or an error.
// Compaction (/compact [instructions]): chat_compact {chat_id, instructions?} → {chat_id, status: started|queued}; the
// event chat_compact {chat_id, status: queued|running|done|error, compaction?, message?} follows (also for automatic
// ones). The chat shows a divider after the message `upto`; GET chats/{id} lists them in `compactions`.
// REST: GET/POST /api/p/{p}/chats, GET/PATCH /api/p/{p}/chats/{id} ({model}), GET /api/tutor.
import { api, type ChatSummary } from "./api";
import { device } from "./host";
import { live } from "./live";
import { native } from "./nativeBridge";
import { createStore } from "./store";
import { clearPending, voice } from "./voice";

const voiceChatId = () => voice.get().chatId;

/** A passage the learner attaches: from a book (source, page), or from one of the tutor's answers (`from: "tutor"`). */
export interface ChatQuote { source: string; page: number; quote: string; prefix?: string; suffix?: string; anchor?: unknown; from?: "tutor"; message_id?: string }
/** A tool call; `offset` is where it happened in the (left-trimmed) assistant text (contract 11). */
export interface ToolLine { name: string; status: "started" | "done" | "error"; summary?: string; args?: unknown; offset?: number }
export interface Walkthrough { step: number; total: number; title?: string; active?: boolean }
export interface ChatMsg {
  id: string; role: "user" | "assistant" | "tool" | "system"; text: string; quotes?: ChatQuote[]; tools?: ToolLine[];
  walkthrough?: Walkthrough; suggestions?: string[]; stopped?: boolean; error?: { code: string; message: string }; at?: string; turnId?: string;
  /** Sent while the tutor answered: "queued" until the running turn reads it, then "taken". */
  steer?: "queued" | "taken";
  /** Said in a voice call (the user's message is the transcript). */
  voice?: boolean;
  /** A walkthrough step control press (Next / Back / End), shown as a divider; `to` is the step it moved to. */
  control?: { action: WalkAction; to?: Walkthrough };
  /** Assistant: input tokens of the turn's first model request (how full the context was). */
  context?: number;
}
/** A summary that replaced the messages up to `upto` in the model's context (contract 11 §Compaction). */
export interface Compaction { kind: "manual" | "auto"; upto: string; text: string; tokens_before?: number; tokens_after?: number; instructions?: string; at?: string }
export type WalkAction = "next" | "prev" | "exit";
interface Turn { turnId: string; text: string; tools: ToolLine[]; error?: { code: string; message: string } }
export interface TutorModel { id: string; name: string; provider?: string; price_in: number | null; price_out: number | null; vision: boolean | null; tools: boolean | null }
export interface TutorStatus { configured: boolean; model?: string; default_model?: string | null; models?: TutorModel[]; message?: string; costs?: { today?: number; month?: number; daily_cap?: number; monthly_cap?: number }; balances?: { provider: string; usd: number | null }[] }
/** "Venice" for a model served by another provider than OpenRouter (the default one, not named). */
export const viaProvider = (m: TutorModel) => (m.provider && m.provider !== "OpenRouter" ? m.provider : "");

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
  models: Record<string, string>; // chat id → its tutor model (from the chat header)
  newModel: string | null; // the model picked for the new chat that has no id yet
  restore: string | null; // text of unread steers to put back in the composer (after a stop or an error)
  compactions: Record<string, Compaction[]>; // chat id → its compactions, oldest first
  compacting: Record<string, "queued" | "running" | undefined>; // a /compact on its way
}

export const chat = createStore<ChatState>({
  project: null, open: innerWidth >= 1280, chats: null, activeId: null, messages: {}, turns: {}, pendingNew: [], tray: [], walk: null, tutor: null,
  models: {}, newModel: null, restore: null, compactions: {}, compacting: {},
});
const set = (f: (s: ChatState) => Partial<ChatState>) => chat.set((s) => ({ ...s, ...f(s) }));

let msgSeq = 0;
const doneTurns = new Set<string>(); // chat_done can arrive before the chat_send reply
// Turns this tab started. Others (a voice call, another device) stream in the same way; when one ends the chat is
// reloaded, since its user message (e.g. the voice transcript) comes with no event of its own.
const ownTurns = new Set<string>();
let sending = 0; // chat_send requests on their way (their turn ids are not known yet)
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
    steer: m?.steer ? "taken" : undefined,
    ...(m?.voice ? { voice: true } : {}),
    ...(typeof m?.context === "number" ? { context: m.context } : {}),
    // older chats stored presses the same way (a user message with `walkthrough`), just without `to`
    ...(role === "user" && ["next", "prev", "exit"].includes(m?.walkthrough) ? { control: { action: m.walkthrough, ...(m.to && typeof m.to === "object" ? { to: m.to } : {}) } } : {}),
  };
}

export function setChatProject(project: string) {
  if (chat.get().project === project) return;
  set(() => ({ project, chats: null, activeId: null, messages: {}, turns: {}, pendingNew: [], walk: null, models: {}, newModel: null, compactions: {}, compacting: {} }));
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
  l.on("chat_title", (p) => {
    if (!p.chat_id || typeof p.title !== "string") return;
    if (!chat.get().chats?.some((c) => c.id === p.chat_id)) { void loadChats(); return; }
    set((s) => ({ chats: s.chats!.map((c) => (c.id === p.chat_id ? { ...c, title: p.title } : c)) }));
  });
  l.on("chat_compact", (p) => {
    const id = p.chat_id as string;
    if (!id) return;
    const st = p.status as string;
    set((s) => ({ compacting: { ...s.compacting, [id]: st === "queued" || st === "running" ? st : undefined } }));
    if (st === "done" && p.compaction) {
      const c = normalizeCompaction(p.compaction);
      if (c) set((s) => ({ compactions: { ...s.compactions, [id]: [...(s.compactions[id] ?? []).filter((x) => x.upto !== c.upto || x.at !== c.at), c] } }));
    } else if (st === "error" && compactOwn.delete(id)) {
      set((s) => ({ messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), { id: mid(), role: "system", text: p.message || "Could not compact the chat.", error: { code: "compact", message: p.message ?? "" } }] } }));
    }
    if (st === "done") compactOwn.delete(id);
  });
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
    // steers this device sent that the turn never read
    const unusedIds = new Set<string>(Array.isArray(p.steers_unused) ? p.steers_unused.map((u: { id: string }) => u.id) : []);
    // (a voice steer the turn never read is the worker's to send again: here it just goes, the reload brings it back)
    const unread = (chat.get().messages[id] ?? []).filter((m) => m.steer === "queued" && (m.voice || unusedIds.has(m.id)));
    const unreadVoice = unread.filter((m) => m.voice);
    unread.splice(0, unread.length, ...unread.filter((m) => !m.voice));
    if (unreadVoice.length) set((s) => ({ messages: { ...s.messages, [id]: (s.messages[id] ?? []).filter((m) => !unreadVoice.includes(m)) } }));
    set((s) => {
      const all = (s.messages[id] ?? []).filter((m) => !unread.includes(m));
      // still-queued messages (their chat_send is still on its way) stay under the answer
      const list = all.filter((m) => m.steer !== "queued");
      const queued = all.filter((m) => m.steer === "queued");
      withControlStep(list, msg);
      const i = p.turn_id ? list.findIndex((m) => m.role === "assistant" && m.turnId === p.turn_id) : -1;
      if (i >= 0) { const prev = list[i]; const merged = { ...msg, text: msg.text || prev.text, error: msg.error ?? prev.error }; return { messages: { ...s.messages, [id]: [...list.map((m, k) => (k === i ? merged : m)), ...queued] }, turns: { ...s.turns, [id]: undefined } }; }
      return { messages: { ...s.messages, [id]: [...list, msg, ...queued] }, turns: { ...s.turns, [id]: undefined } };
    });
    updateWalk(id, msg);
    void loadChats();
    if (p.turn_id && !ownTurns.has(p.turn_id) && !sending) void reloadChat(id, p.turn_id);
    if (unread.length) {
      const text = unread.map((m) => m.text).join("\n\n");
      const quotes = unread.flatMap((m) => m.quotes ?? []);
      // after a stop or an error nothing is sent on its own: it goes back to the composer
      if (msg.stopped || msg.error) set((s) => ({ restore: [s.restore, text].filter(Boolean).join("\n\n"), tray: [...quotes, ...s.tray] }));
      else void send(text, { chatId: id, quotes });
    }
  });
  // the voice worker's message was accepted (contract: chat_user): the transcript shows now, not when the turn ends.
  // A steer waits under the answer like a typed one until the turn reads it (chat_steer moves it).
  l.on("chat_user", (p) => {
    const id = p.chat_id as string;
    if (!id || !p.message) return;
    if (voiceChatId() === id) clearPending();
    const m: ChatMsg = { ...normalizeMessage(p.message), turnId: p.turn_id ?? p.message.turn_id, ...(p.message.steer ? { steer: "queued" as const } : {}) };
    set((s) => (s.messages[id] ?? []).some((x) => x.id === m.id) || !(s.messages[id] || s.activeId === id) ? {} : { messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), m] } });
  });
  // the running turn read a steer: freeze the answer so far above it; the rest of the answer streams below it
  l.on("chat_steer", (p) => {
    const id = p.chat_id as string;
    if (!id || !p.message || doneTurns.has(p.turn_id)) return;
    const steer: ChatMsg = { ...normalizeMessage(p.message), steer: "taken" };
    set((s) => {
      const turn = s.turns[id];
      const all = (s.messages[id] ?? []).filter((m) => m.id !== steer.id);
      const frozen: ChatMsg[] = turn && (turn.text.trim() || turn.tools.length) ? [{ id: mid(), role: "assistant", text: turn.text.trim(), tools: turn.tools.length ? turn.tools : undefined }] : [];
      const list = all.filter((m) => m.steer !== "queued");
      const queued = all.filter((m) => m.steer === "queued");
      return {
        messages: { ...s.messages, [id]: [...list, ...frozen, steer, ...queued] },
        turns: turn ? { ...s.turns, [id]: { ...turn, text: "", tools: [] } } : s.turns,
      };
    });
  });
}

/** The step the answer is on goes on the control press just before it ("→ Step 2 · Title"). */
function withControlStep(list: ChatMsg[], msg: ChatMsg) {
  const k = list.length - 1 - [...list].reverse().findIndex((m) => m.role === "user");
  const u = k < list.length ? list[k] : undefined;
  if (!u?.control || (msg.turnId && u.turnId && u.turnId !== msg.turnId)) return;
  if (msg.walkthrough) list[k] = { ...u, control: { ...u.control, to: msg.walkthrough } };
}

function onTurn(p: any, f: (t: Turn) => Turn) {
  const id = p.chat_id as string;
  if (!id || doneTurns.has(p.turn_id)) return;
  set((s) => {
    const cur = s.turns[id] ?? { turnId: p.turn_id, text: "", tools: [] };
    return { turns: { ...s.turns, [id]: f(cur) } };
  });
}

/** A turn this tab did not start has ended: take the chat as stored, once it holds that turn (keeps messages still
 *  queued here). */
async function reloadChat(id: string, turnId: string) {
  const p = chat.get().project;
  if (!p || (chat.get().activeId !== id && !chat.get().messages[id])) return;
  try {
    const c = await api.chat(p, id);
    const msgs = (c.messages ?? []).map(normalizeMessage);
    if (!msgs.some((m) => m.turnId === turnId)) return;
    set((s) => ({ compactions: { ...s.compactions, [id]: compactionsOf(c) }, messages: { ...s.messages, [id]: [...msgs, ...(s.messages[id] ?? []).filter((m) => m.steer === "queued")] } }));
  } catch { /* keep what we have */ }
}

/** Show a chat the server just made (a voice call started without one): like opening it from the list. */
export async function showChat(id: string) {
  set((s) => ({ activeId: id, pendingNew: [], messages: s.messages[id] ? s.messages : { ...s.messages, [id]: [] } }));
  void loadChats();
  await openChat(id);
}

/** The walkthrough state comes from the latest assistant message's `walkthrough` ({active, step, total, title?}). */
function updateWalk(chatId: string, msg: ChatMsg) {
  if (msg.role !== "assistant") return;
  const prev = chat.get().walk;
  const w = msg.walkthrough;
  if (w && w.active !== false && w.step >= 1) set(() => ({ walk: { ...w, chatId } }));
  else if (!prev || prev.chatId === chatId) set(() => ({ walk: null }));
  const cur = chat.get().walk;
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
  try {
    const list = await api.chats(p);
    set((s) => ({ chats: list, models: { ...Object.fromEntries(list.filter((c) => c.model).map((c) => [c.id, c.model!])), ...s.models } }));
  } catch { set(() => ({ chats: [] })); }
}

export async function openChat(id: string | null) {
  set(() => ({ activeId: id }));
  const p = chat.get().project;
  if (!p || !id) return;
  try {
    const c = await api.chat(p, id);
    const msgs = (c.messages ?? []).map(normalizeMessage);
    set((s) => ({ messages: { ...s.messages, [id]: msgs }, compactions: { ...s.compactions, [id]: compactionsOf(c) }, models: c.model ? { ...s.models, [id]: c.model } : s.models }));
    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
    if (lastAssistant) updateWalk(id, lastAssistant);
    else if (chat.get().walk?.chatId === id) set(() => ({ walk: null }));
  } catch { /* keep what we have */ }
}

export async function newChat(source?: string) {
  const p = chat.get().project;
  set(() => ({ activeId: null, pendingNew: [], newModel: null }));
  if (!p) return;
  try {
    const c = await api.newChat(p, source ?? currentSource()); // on the default model: the last one picked
    const picked = chat.get().newModel; // picked while the chat was being created
    set((s) => ({
      activeId: c.id, chats: [c, ...(s.chats ?? []).filter((x) => x.id !== c.id)], messages: { ...s.messages, [c.id]: [] },
      models: picked || c.model ? { ...s.models, [c.id]: (picked ?? c.model)! } : s.models, newModel: null,
    }));
    if (picked && picked !== c.model) void setModel(picked);
  } catch { /* the first chat_send creates it */ }
}

/** The tutor model of a chat (null = the new chat without an id): its own, else the default for new chats. */
export function chatModel(s: ChatState, id: string | null): string | undefined {
  return (id ? s.models[id] : s.newModel) ?? s.tutor?.model;
}

/** The model picker: the active chat runs on `model` from its next turn, and new chats default to it. */
export async function setModel(model: string) {
  const s = chat.get();
  const id = s.activeId;
  // the pick becomes the default for new chats, unless one is set in Settings → Tutor
  set((st) => ({ tutor: st.tutor && !st.tutor.default_model ? { ...st.tutor, model } : st.tutor, ...(id ? { models: { ...st.models, [id]: model } } : { newModel: model }) }));
  if (!s.project || !id) return;
  try { await api.setChatModel(s.project, id, model); }
  catch { /* a chat the server doesn't have yet: its first chat_send carries the model */ }
}

function normalizeCompaction(c: any): Compaction | null {
  if (!c || typeof c.upto !== "string" || typeof c.text !== "string") return null;
  return { kind: c.kind === "auto" ? "auto" : "manual", upto: c.upto, text: c.text, tokens_before: c.tokens_before, tokens_after: c.tokens_after, instructions: c.instructions, at: c.at };
}
const compactionsOf = (c: { compactions?: unknown[] }) => (Array.isArray(c.compactions) ? c.compactions.map(normalizeCompaction).filter((x): x is Compaction => !!x) : []);

const compactOwn = new Set<string>(); // chats this tab asked to compact (their errors show in the chat)

/** `/compact [instructions]`: summarize the chat so far for the model (contract 11 §Compaction). While the tutor
 *  answers, the server queues it until the turn ends. */
export async function compact(instructions = "") {
  const s = chat.get();
  const id = s.activeId;
  const note = (text: string, error = false) => {
    const m: ChatMsg = { id: mid(), role: "system", text, ...(error ? { error: { code: "compact", message: text } } : {}) };
    if (id) set((st) => ({ messages: { ...st.messages, [id]: [...(st.messages[id] ?? []), m] } }));
    else set((st) => ({ pendingNew: [...st.pendingNew, m] }));
  };
  if (!s.project || !id || !(s.messages[id] ?? []).some((m) => m.role === "assistant")) return note("Nothing to compact yet: this chat has no answers.");
  if (s.compacting[id]) return;
  compactOwn.add(id);
  set((st) => ({ compacting: { ...st.compacting, [id]: "running" } }));
  try {
    const r = await live(s.project).request("chat_compact", { chat_id: id, ...(instructions.trim() ? { instructions: instructions.trim() } : {}) });
    if (r.status === "queued") set((st) => ({ compacting: { ...st.compacting, [id]: st.compacting[id] && "queued" } }));
  } catch (e: any) {
    compactOwn.delete(id);
    set((st) => ({ compacting: { ...st.compacting, [id]: undefined } }));
    note(e?.code === "unknown_type" ? "This server can't compact chats yet." : errorText(e ?? {}), true);
  }
}

/** How full the chat's context is: the last turn's input tokens, or the estimate after a later compaction. */
export function contextSize(s: ChatState, id: string | null): { tokens: number; compacted: boolean } | null {
  if (!id) return null;
  const msgs = s.messages[id] ?? [];
  const k = msgs.map((m) => m.role === "assistant" && typeof m.context === "number").lastIndexOf(true);
  const comps = s.compactions[id] ?? [];
  const last = comps[comps.length - 1];
  if (last && last.tokens_after != null) {
    const at = msgs.findIndex((m) => m.id === last.upto);
    // written after the last answer: by position (a manual one), or by time (an automatic one after that turn)
    if (k < 0 || at >= k || (!!last.at && !!msgs[k].at && last.at > msgs[k].at!)) return { tokens: last.tokens_after, compacted: true };
  }
  return k >= 0 ? { tokens: msgs[k].context!, compacted: false } : null;
}

/** "34k", "1.2k", "800". */
export const fmtTokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));

/** A note in the chat from the app itself (not sent to the tutor), e.g. the /help list. */
export function addNote(text: string) {
  const id = chat.get().activeId;
  const m: ChatMsg = { id: mid(), role: "system", text };
  if (id) set((st) => ({ messages: { ...st.messages, [id]: [...(st.messages[id] ?? []), m] } }));
  else set((st) => ({ pendingNew: [...st.pendingNew, m] }));
}

export function addQuote(q: ChatQuote) {
  set((s) => ({ tray: [...s.tray, q], open: true }));
  setTimeout(() => document.getElementById("tutor-input")?.focus(), 60);
}
export const removeQuote = (i: number) => set((s) => ({ tray: s.tray.filter((_, k) => k !== i) }));
export const toggleChat = () => set((s) => ({ open: !s.open }));
export const setChatOpen = (open: boolean) => set(() => ({ open }));
export const takeRestore = () => { const r = chat.get().restore; if (r !== null) set(() => ({ restore: null })); return r; };

/** Source the user is reading now (sent with chat_send). Set by the workspace (PC) or the shell's view_changed (iPad). */
let currentSource: () => string | undefined = () => undefined;
export function setCurrentSourceGetter(f: () => string | undefined) { currentSource = f; }

const newMsgId = () => "u_" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Send a message. While the chat's turn is running it steers that turn instead of starting one. */
export async function send(text: string, extra: { walkthrough?: WalkAction; to?: Walkthrough; chatId?: string; quotes?: ChatQuote[] } = {}) {
  const s = chat.get();
  const p = s.project;
  if (!p || !text.trim()) return;
  const { chatId, quotes: given, to, ...wire } = extra;
  const quotes = given ?? s.tray;
  const clearTray = given ? {} : { tray: [] };
  const id = chatId ?? s.activeId;
  if (id && s.turns[id]) return steer(p, id, text, quotes, clearTray);
  const user: ChatMsg = { id: mid(), role: "user", text, quotes: quotes.length ? quotes : undefined, at: new Date().toISOString(), ...(wire.walkthrough ? { control: { action: wire.walkthrough, to } } : {}) };
  // a chat the server may not have yet takes the picked model
  const model = !id || !(s.messages[id] ?? []).some((m) => m.role === "user") ? chatModel(s, id) : undefined;
  if (id) set((st) => ({ ...clearTray, messages: { ...st.messages, [id]: [...(st.messages[id] ?? []), user] }, turns: { ...st.turns, [id]: { turnId: "", text: "", tools: [] } } }));
  else set((st) => ({ ...clearTray, pendingNew: [...st.pendingNew, user] }));
  sending++;
  try {
    const r = await live(p).request("chat_send", { ...(id ? { chat_id: id } : {}), text, quotes, source: currentSource(), device, ...(model ? { model } : {}), ...wire }).finally(() => sending--);
    if (r.turn_id) ownTurns.add(r.turn_id);
    const cid = r.chat_id as string;
    if (r.turn_id) user.turnId = r.turn_id;
    if (!id) set((st) => ({ activeId: cid, pendingNew: [], newModel: null, messages: { ...st.messages, [cid]: [...st.pendingNew, ...(st.messages[cid] ?? [])] } }));
    if (model) set((st) => ({ models: { [cid]: model, ...st.models } }));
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

/** A message for the running turn: on screen at once as "queued" under the answer, read at the turn's next step. */
async function steer(p: string, id: string, text: string, quotes: ChatQuote[], clearTray: Partial<ChatState>) {
  const user: ChatMsg = { id: newMsgId(), role: "user", text, quotes: quotes.length ? quotes : undefined, at: new Date().toISOString(), steer: "queued" };
  set((st) => ({ ...clearTray, messages: { ...st.messages, [id]: [...(st.messages[id] ?? []), user] } }));
  sending++;
  try {
    const r = await live(p).request("chat_send", { chat_id: id, text, quotes, source: currentSource(), device, msg_id: user.id }).finally(() => sending--);
    if (r.steer) return;
    if (r.turn_id) ownTurns.add(r.turn_id);
    // the turn had already made its last request: the server waited for it, and this is a turn of its own
    set((st) => {
      const list = (st.messages[id] ?? []).filter((m) => m.id !== user.id);
      return {
        messages: { ...st.messages, [id]: [...list, { ...user, steer: undefined }] },
        turns: { ...st.turns, [id]: doneTurns.has(r.turn_id) ? undefined : { turnId: r.turn_id, text: "", tools: [] } },
      };
    });
  } catch (e: any) {
    const err: ChatMsg = { id: mid(), role: "system", text: errorText(e ?? {}), error: { code: e?.code ?? "error", message: String(e?.message ?? e) } };
    set((st) => ({ messages: { ...st.messages, [id]: [...(st.messages[id] ?? []).map((m) => (m.id === user.id ? { ...m, steer: undefined } : m)), err] } }));
  }
}

export async function stop() {
  const s = chat.get();
  if (!s.project || !s.activeId) return;
  const t = s.turns[s.activeId];
  if (!t) return;
  try { await live(s.project).request("chat_stop", { chat_id: s.activeId, turn_id: t.turnId }); } catch { /* */ }
}

/** Walkthrough controls (chat, the step pill, arrow keys, the iPad shell): a control event, chat_send with
 *  `walkthrough`. The server moves the step itself, so the divider can show the step it moves to at once. */
export function walkStep(action: WalkAction) {
  const w = chat.get().walk;
  if (!w) return;
  if (chat.get().activeId !== w.chatId) set(() => ({ activeId: w.chatId }));
  if (action === "exit") {
    set(() => ({ walk: null }));
  }
  const last = action === "exit" || (action === "next" && w.step >= w.total);
  const to: Walkthrough = last ? { active: false, step: w.step, total: w.total } : { active: true, step: action === "next" ? w.step + 1 : Math.max(1, w.step - 1), total: w.total };
  void send(action === "next" ? "Next" : action === "prev" ? "Back" : "End walkthrough", { walkthrough: action, to });
}
