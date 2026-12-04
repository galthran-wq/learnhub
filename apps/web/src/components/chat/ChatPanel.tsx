// The conversation with the tutor, written like a document rather than a messenger (ui-v3): no bubbles for the
// tutor, quote cards with page chips, a quote tray, New chat and the chat list. PC: the side panel; iPad: a panel route.
import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown, ChevronLeft, ChevronRight, History, Square, SquarePen, X } from "lucide-react";
import { chat, chatModel, errorText, loadChats, newChat, openChat, removeQuote, send, setChatOpen, setModel, stop, takeRestore, walkStep, type ChatMsg, type ChatQuote, type ToolLine, type TutorModel } from "@/lib/chat";
import { isIpad } from "@/lib/host";
import { openTarget, openUrl } from "@/lib/open";
import { useProject } from "@/lib/project";
import { useStore } from "@/lib/store";
import { cn, shortDate, trunc } from "@/lib/utils";
import { Button, Tip } from "../ui";
import { Markdown } from "./Markdown";
import { interleave, ToolGroup } from "./ToolCalls";

// the side panel's width: dragged by its left edge, remembered, double-click resets
const CHAT_W = 380, CHAT_W_MIN = 320, CHAT_W_KEY = "lh.chatWidth";
const clampChatWidth = (w: number) => Math.round(Math.max(CHAT_W_MIN, Math.min(w, Math.max(CHAT_W_MIN, innerWidth * 0.6))));
const storedChatWidth = () => clampChatWidth(Number(localStorage.getItem(CHAT_W_KEY)) || CHAT_W);

export function ChatPanel({ project, variant = "side" }: { project: string; variant?: "side" | "panel" }) {
  const d = useProject();
  const s = useStore(chat);
  const [text, setText] = useState("");
  const [history, setHistory] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const id = s.activeId;
  const all = id ? s.messages[id] ?? [] : s.pendingNew;
  // messages sent while the tutor answers wait under the answer until the turn reads them (lib/chat.ts, steering)
  const msgs = all.filter((m) => m.steer !== "queued");
  const queued = all.filter((m) => m.steer === "queued");
  const turn = id ? s.turns[id] : undefined;
  const title = (id && s.chats?.find((c) => c.id === id)?.title) || "New chat";
  void project;

  useEffect(() => { void loadChats(); }, []);
  // open the most recent chat the first time
  useEffect(() => { if (s.chats && s.chats.length && s.activeId === null && !s.pendingNew.length) void openChat(s.chats[0].id); }, [s.chats]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { list.current?.scrollTo({ top: 1e9, behavior: "smooth" }); }, [msgs.length, queued.length, turn?.text, turn?.tools.length, id]);
  useEffect(() => { if (s.tray.length) input.current?.focus(); }, [s.tray.length]);
  // unread steers of a stopped turn come back into the composer
  useEffect(() => { const r = takeRestore(); if (r) setText((t) => [r, t].filter(Boolean).join("\n\n")); }, [s.restore]);

  const submit = () => {
    const t = text.trim() || (s.tray.length ? "Explain this." : "");
    if (!t) return;
    void send(t);
    setText("");
    if (input.current) input.current.style.height = "auto";
  };
  const onLink = (href: string) => openUrl(href);
  const openQuote = (q: ChatQuote) => openTarget({ kind: "source", source: q.source, page: q.page, quote: q.quote });
  const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
  const srcTitle = (sid: string) => d.sources?.find((x) => x.id === sid)?.title;
  const [width, setWidthState] = useState(storedChatWidth);
  const setWidth = (w: number) => { const c = clampChatWidth(w); setWidthState(c); localStorage.setItem(CHAT_W_KEY, String(Math.round(c))); };
  useEffect(() => { const r = () => setWidthState((w) => clampChatWidth(w)); addEventListener("resize", r); return () => removeEventListener("resize", r); }, []);
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => setWidth(innerWidth - ev.clientX);
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); document.body.style.cursor = ""; document.body.style.userSelect = ""; };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  return (
    <aside id="tutor" data-chat-panel style={variant === "side" ? { "--chat-w": `${width}px` } as React.CSSProperties : undefined}
      className={cn("relative flex h-full flex-col bg-white", variant === "side" ? "w-[var(--chat-w)] shrink-0 border-l border-stone-200 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[360px] max-lg:shadow-2xl" : "w-full")}>
      {variant === "side" && (
        <div role="separator" aria-orientation="vertical" aria-label="Resize the tutor panel" id="chat-resize" onPointerDown={startResize} onDoubleClick={() => setWidth(CHAT_W)}
          title="Drag to resize, double-click to reset"
          className="group absolute inset-y-0 -left-1.5 z-30 w-3 cursor-col-resize max-lg:hidden">
          <span className="absolute inset-y-0 left-[5px] w-[2px] bg-transparent transition-colors group-hover:bg-indigo-300 group-active:bg-indigo-400" />
        </div>
      )}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 px-2">
        {history ? (
          <><Button size="icon-sm" onClick={() => setHistory(false)} aria-label="Back to the chat"><ChevronLeft /></Button><span className="font-medium">All chats</span></>
        ) : (
          <><Tip label="All chats"><Button size="icon-sm" id="chat-history" onClick={() => { setHistory(true); void loadChats(); }} aria-label="All chats"><History /></Button></Tip>
            <span className="min-w-0 truncate pl-1 font-medium" id="chat-title">{title}</span></>
        )}
        <div className="flex-1" />
        {!history && (s.tutor?.models?.length ?? 0) > 1 && <ModelPicker models={s.tutor!.models!} value={chatModel(s, id)} onChange={(m) => void setModel(m)} />}
        <Button size="sm" id="new-chat" onClick={() => { void newChat(); setHistory(false); setTimeout(() => input.current?.focus(), 50); }}><SquarePen />New chat</Button>
        {variant === "side" && <Button size="icon-sm" onClick={() => setChatOpen(false)} aria-label="Close tutor"><X /></Button>}
      </div>

      {history ? (
        <div className="min-h-0 flex-1 overflow-auto p-2" id="chat-list">
          {(s.chats ?? []).map((c) => (
            <button key={c.id} data-chat={c.id} onClick={() => { void openChat(c.id); setHistory(false); }}
              className={cn("flex w-full items-baseline gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-stone-50", c.id === id && "bg-stone-100 hover:bg-stone-100")}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-stone-800">{c.title || "Untitled chat"}</span>
                {c.source && <span className="block truncate text-[12.5px] text-stone-500">{srcTitle(c.source) ?? c.source}</span>}
              </span>
              {c.updated && <span className="shrink-0 text-[12px] tabular-nums text-stone-400">{shortDate(Date.parse(c.updated))}</span>}
            </button>
          ))}
          {s.chats?.length === 0 && <div className="px-3 py-4 text-[13px] text-stone-500">No chats yet.</div>}
        </div>
      ) : (
        <div ref={list} id="chat" className="min-h-0 flex-1 overflow-auto px-5 py-5 text-[14.5px] leading-[1.65] text-stone-800">
          {s.tutor && !s.tutor.configured && <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-[13px] leading-snug text-amber-900" id="tutor-not-configured">The tutor is not configured yet. Add <code className="rounded bg-amber-100 px-1">OPENROUTER_API_KEY</code> to the server's environment and restart it.</p>}
          {msgs.length === 0 && !turn && (
            <div className="text-[13.5px] text-stone-500">
              Ask about what you're reading. Select a passage in the book and choose <b>Ask tutor</b> to attach it, or ask the tutor to walk you through a section.
            </div>
          )}
          <div className="space-y-5">
            {msgs.map((m) => <Item key={m.id} m={m} title={srcTitle} onLink={onLink} onQuote={openQuote} current={m === lastAssistant && s.walk?.chatId === id} last={m === msgs[msgs.length - 1]} busy={!!turn} />)}
            {turn && (
              <div data-role="assistant" data-streaming className="chat-prose">
                <Flow text={turn.text} tools={turn.tools} onLink={onLink} title={srcTitle} />
                {!turn.text.trim() && !turn.tools.some((t) => t.status === "started") && <div className="text-[13px] text-stone-400">Thinking…</div>}
              </div>
            )}
            {queued.map((m) => <Item key={m.id} m={m} title={srcTitle} onLink={onLink} onQuote={openQuote} current={false} last={false} busy />)}
          </div>
        </div>
      )}

      <form className="border-t border-stone-200 p-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {s.tray.length > 0 && (
          <div className="mb-2 space-y-1.5" id="quote-tray">
            <div className="text-[11.5px] text-stone-400">Asking about {s.tray.length > 1 ? `${s.tray.length} passages` : "this passage"}. Select more text and choose "Add to question".</div>
            {s.tray.map((q, i) => <QuoteCard key={i} q={q} onOpen={openQuote} onRemove={() => removeQuote(i)} />)}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea ref={input} id="tutor-input" rows={1} value={text}
            onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
            placeholder={turn ? "Add to your question…" : s.tray.length ? "What do you want to know?" : "Message the tutor"}
            className={cn("max-h-36 min-h-9 flex-1 resize-none rounded-lg border border-stone-200 px-3 py-2 text-[14px] focus:border-indigo-400 focus:outline-none", isIpad && "min-h-11 text-[16px]")} />
          {turn && <Button type="button" size="icon" variant="outline" aria-label="Stop" id="chat-stop" onClick={() => void stop()} className="rounded-lg"><Square className="!size-3.5 fill-current" /></Button>}
          {/* while the tutor answers, sending adds to the question: the turn reads it at its next step */}
          {(!turn || text.trim()) && <Button type="submit" size="icon" variant="default" aria-label={turn ? "Add to your question" : "Send"} id="chat-send" className="rounded-lg"><ArrowUp /></Button>}
        </div>
      </form>
    </aside>
  );
}

/** The assistant's text with its tool-call groups where they happened. */
function Flow({ text, tools, onLink, title }: { text: string; tools?: ToolLine[]; onLink: (h: string) => void; title: (source: string) => string | undefined }) {
  return <>{interleave(text, tools).map((seg, i) => seg.kind === "text"
    ? <Markdown key={i} text={seg.text} onLink={onLink} />
    : <ToolGroup key={i} calls={seg.calls} title={title} />)}</>;
}

function Item({ m, title, onLink, onQuote, current, last, busy }: { m: ChatMsg; title: (source: string) => string | undefined; onLink: (h: string) => void; onQuote: (q: ChatQuote) => void; current: boolean; last: boolean; busy: boolean }) {
  if (m.role === "system") return <div data-role="system" className={cn("text-[12.5px]", m.error ? "text-red-600" : "text-stone-500")}>{m.text}</div>;
  if (m.role === "tool") return <div data-role="action" className="text-[12.5px] text-stone-500">{m.text}</div>;
  if (m.role === "user") return (
    <div className={cn("rounded-lg bg-stone-100/80 px-3.5 py-2.5 text-[14px] text-stone-800", m.steer === "queued" && "opacity-70")} data-role="user" data-steer={m.steer}>
      {m.quotes?.length ? <div className="mb-2 space-y-1.5">{m.quotes.map((q, i) => <QuoteCard key={i} q={q} onOpen={onQuote} />)}</div> : null}
      <span className="whitespace-pre-wrap">{m.text}</span>
      {m.steer === "queued" && <div className="mt-1 text-[11.5px] text-stone-400">Queued: the tutor reads it at its next step</div>}
    </div>
  );
  const w = m.walkthrough;
  return (
    <div data-role="assistant" className="chat-prose">
      {w && (
        <div className="mb-1 flex items-center gap-2 text-[11.5px] text-stone-400" data-step={w.step}>
          <span className="font-medium uppercase tracking-wide">Step {w.step} of {w.total}</span>
          <span className="flex gap-1" aria-hidden>{Array.from({ length: Math.min(w.total, 20) }, (_, k) => <span key={k} className={cn("size-1.5 rounded-full", k + 1 === w.step ? "bg-violet-500" : k + 1 < w.step ? "bg-violet-200" : "bg-stone-200")} />)}</span>
        </div>
      )}
      {w?.title && <div className="font-semibold text-stone-900">{w.title}</div>}
      {(m.text || m.tools?.length) ? <Flow text={m.text} tools={m.tools} onLink={onLink} title={title} /> : null}
      {m.stopped && <div className="mt-1 text-[12px] text-stone-400">Stopped.</div>}
      {m.error && <div className="mt-1 text-[12.5px] text-red-600" data-chat-error={m.error.code}>{errorText(m.error)}</div>}
      {m.quotes?.length ? <div className="mt-2 space-y-1.5">{m.quotes.map((q, i) => <QuoteCard key={i} q={q} onOpen={onQuote} />)}</div> : null}
      {last && !busy && m.suggestions?.length ? (
        <div className="mt-3 flex flex-wrap gap-1.5" data-suggestions>
          {m.suggestions.map((t) => <button key={t} data-say={t} onClick={() => void send(t)} className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[12.5px] text-stone-700 hover:border-stone-300 hover:bg-stone-50">{t}</button>)}
        </div>
      ) : null}
      {current && w && w.active !== false && (
        <div className="mt-3 flex items-center gap-2" id="step-controls">
          <button disabled={w.step <= 1 || busy} onClick={() => walkStep("prev")} className="flex h-8 items-center gap-1 rounded-md border border-stone-200 px-2.5 text-[13px] text-stone-700 hover:bg-stone-50 disabled:opacity-40"><ChevronLeft className="size-4" />Back</button>
          <button disabled={busy} onClick={() => walkStep("next")} className="flex h-8 items-center gap-1 rounded-md bg-stone-900 px-3 text-[13px] font-medium text-white hover:bg-stone-800 disabled:opacity-40">{w.step >= w.total ? "Finish" : "Next"}<ChevronRight className="size-4" /></button>
          <div className="flex-1" />
          <button onClick={() => walkStep("exit")} className="text-[12.5px] text-stone-500 hover:text-stone-800">Stop</button>
        </div>
      )}
    </div>
  );
}

/** The tutor model of this chat (contract 11 §Models). */
function ModelPicker({ models, value, onChange }: { models: TutorModel[]; value?: string; onChange: (id: string) => void }) {
  const price = (m: TutorModel) => (m.price_in != null && m.price_out != null ? ` · $${fmtPrice(m.price_in)} / $${fmtPrice(m.price_out)} per M tokens` : "");
  const cur = models.find((m) => m.id === value);
  // a compact label over an invisible native select: the system picker (also on the iPad) lists names and prices
  return (
    <label title={cur ? `Tutor model for this chat: ${cur.id}${price(cur)}` : "Tutor model for this chat"}
      className={cn("relative flex h-7 min-w-0 max-w-[8.5rem] shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 text-[12.5px] text-stone-600 hover:bg-stone-100 focus-within:ring-2 focus-within:ring-indigo-300", isIpad && "h-9 text-[14px]")}>
      <span className="truncate" id="chat-model-name">{cur?.name ?? value ?? "Model"}</span>
      <ChevronDown className="size-3.5 shrink-0 text-stone-400" />
      <select id="chat-model" aria-label="Tutor model" value={cur ? value : ""} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
        {!cur && <option value="" disabled>{value ?? "Model"}</option>}
        {models.map((m) => <option key={m.id} value={m.id}>{m.name}{price(m)}</option>)}
      </select>
    </label>
  );
}
const fmtPrice = (n: number) => (n >= 1 ? n.toFixed(2) : n.toFixed(n >= 0.1 ? 2 : 3)).replace(/0+$/, "").replace(/\.$/, "");

/** A passage from the book: a small card with its page; tap to see it in the book. */
export function QuoteCard({ q, onOpen, onRemove }: { q: ChatQuote; onOpen: (q: ChatQuote) => void; onRemove?: () => void }) {
  return (
    <div data-quote-card className="group flex items-start gap-2 rounded-md border border-stone-200 bg-white px-3 py-2 text-[13px] leading-snug">
      <button type="button" onClick={() => onOpen(q)} className="min-w-0 flex-1 text-left">
        <span className="line-clamp-3 font-serif text-stone-600">{trunc(q.quote, 220)}</span>
        <span className="mt-1 block text-[11.5px] font-medium text-indigo-600">p. {q.page}</span>
      </button>
      {onRemove && <button type="button" aria-label="Remove quote" onClick={onRemove} className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"><X className="size-3.5" /></button>}
    </div>
  );
}
