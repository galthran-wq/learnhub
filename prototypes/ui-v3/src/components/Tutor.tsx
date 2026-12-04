import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, ChevronLeft, History, SquarePen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { bridge } from "@/lib/bridge";
import { cn, trunc } from "@/lib/utils";
import type { Chat, ChatItem, Quote } from "@/types";

type Props = {
  chats: Chat[];
  activeId: string;
  onSwitch: (id: string) => void;
  onNew: () => void;
  onSend: (t: string) => void;
  onClose: () => void;
  busy: boolean;
  tray: Quote[];
  onRemoveQuote: (i: number) => void;
  renderStep: (i: number, current: boolean) => ReactNode;
  walkChat: string | null;
};

const DAY = 86400000;
export function chatDate(t: number) {
  const d = new Date(t), now = new Date();
  const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

// The conversation with the tutor, one chat at a time, written like a document rather than a messenger.
export function Tutor({ chats, activeId, onSwitch, onNew, onSend, onClose, busy, tray, onRemoveQuote, renderStep, walkChat }: Props) {
  const [text, setText] = useState("");
  const [history, setHistory] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const chat = chats.find(c => c.id === activeId) ?? chats[0];
  const items = chat.items;
  useEffect(() => { list.current?.scrollTo({ top: 1e9, behavior: "smooth" }); }, [items.length, busy, activeId]);
  useEffect(() => { if (tray.length) input.current?.focus(); }, [tray.length]);
  const submit = () => { const t = text.trim() || (tray.length ? "Explain this" : ""); if (!t) return; onSend(t); setText(""); if (input.current) input.current.style.height = "auto"; };
  const lastStep = [...items].reverse().find(i => i.role === "step")?.id;
  const lastId = items[items.length - 1]?.id;

  return (
    <aside id="tutor" className="flex h-full w-[380px] shrink-0 flex-col border-l border-stone-200 bg-white max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:w-[360px] max-lg:shadow-2xl">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 pl-2 pr-2">
        {history ? (
          <>
            <Button size="icon-sm" onClick={() => setHistory(false)} aria-label="Back to the chat"><ChevronLeft /></Button>
            <span className="font-medium">Chats about Think Python</span>
          </>
        ) : (
          <>
            <Tip label="All chats"><Button size="icon-sm" id="chat-history" onClick={() => setHistory(true)} aria-label="All chats"><History /></Button></Tip>
            <span className="min-w-0 truncate pl-1 font-medium" id="chat-title">{chat.title}</span>
          </>
        )}
        <div className="flex-1" />
        <Tip label="New chat"><Button size="sm" id="new-chat" onClick={() => { onNew(); setHistory(false); setTimeout(() => input.current?.focus(), 50); }}><SquarePen />New chat</Button></Tip>
        <Button size="icon-sm" onClick={onClose} aria-label="Close tutor"><X /></Button>
      </div>

      {history ? (
        <div className="min-h-0 flex-1 overflow-auto p-2" id="chat-list">
          {chats.slice().sort((a, b) => b.created - a.created).map(c => (
            <button key={c.id} data-chat={c.title} onClick={() => { onSwitch(c.id); setHistory(false); }}
              className={cn("flex w-full items-baseline gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-stone-50", c.id === activeId && "bg-stone-100 hover:bg-stone-100")}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-stone-800">{c.title}</span>
                <span className="block truncate text-[12.5px] text-stone-500">{preview(c)}</span>
              </span>
              <span className="shrink-0 text-[12px] tabular-nums text-stone-400">{chatDate(c.created)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div ref={list} id="chat" className="min-h-0 flex-1 overflow-auto px-5 py-5 text-[14.5px] leading-[1.65] text-stone-800">
          <div className="mb-5 text-center text-[11.5px] text-stone-400">{chatDate(chat.created)}</div>
          <div className="space-y-5">
            {items.map(it => <Item key={it.id} it={it} last={it.id === lastId} busy={busy} onSend={onSend}
              step={it.role === "step" ? renderStep(it.step!, walkChat === chat.id && it.id === lastStep) : null} />)}
            {busy && <div className="text-[13px] text-stone-400">Thinking…</div>}
          </div>
        </div>
      )}

      <form className="border-t border-stone-200 p-3" onSubmit={e => { e.preventDefault(); submit(); }}>
        {tray.length > 0 && (
          <div className="mb-2 space-y-1.5" id="quote-tray">
            <div className="text-[11.5px] text-stone-400">Asking about {tray.length > 1 ? `${tray.length} passages` : "this passage"}. Select more text and choose “Add to question”.</div>
            {tray.map((q, i) => <QuoteCard key={i} q={q} onRemove={() => onRemoveQuote(i)} />)}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea ref={input} id="tutor-input" rows={1} value={text} onChange={e => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }}
            onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
            placeholder={tray.length ? "What do you want to know?" : "Message the tutor"} className="max-h-36 min-h-9 flex-1 resize-none rounded-lg border border-stone-200 px-3 py-2 text-[14px] focus:border-indigo-400 focus:outline-none" />
          <Button type="submit" size="icon" variant="default" aria-label="Send" className="rounded-lg"><ArrowUp /></Button>
        </div>
      </form>
    </aside>
  );
}

function preview(c: Chat) {
  const it = [...c.items].reverse().find(i => i.role === "user");
  return typeof it?.content === "string" ? it.content : `${c.items.length} messages`;
}

function Item({ it, last, busy, onSend, step }: { it: ChatItem; last: boolean; busy: boolean; onSend: (t: string) => void; step: ReactNode }) {
  if (it.role === "action") return (
    <div className={cn("flex items-baseline gap-2 text-[12.5px] text-stone-500", it.undone && "line-through opacity-60")} data-role="action">
      <span>{it.content}</span>
      {it.undo && !it.undone && <button className="text-indigo-600 hover:underline" onClick={it.undo}>Undo</button>}
    </div>
  );
  if (it.role === "user") return (
    <div className="rounded-lg bg-stone-100/80 px-3.5 py-2.5 text-[14px] text-stone-800" data-role="user">
      {it.quotes && it.quotes.length > 0 && <div className="mb-2 space-y-1.5">{it.quotes.map((q, i) => <QuoteCard key={i} q={q} />)}</div>}
      {it.content}
    </div>
  );
  return (
    <div data-role={it.role} className="tutor-prose">
      {it.role === "step" ? step : it.content}
      {it.quotes && it.quotes.length > 0 && <div className="mt-2 space-y-1.5">{it.quotes.map((q, i) => <QuoteCard key={i} q={q} />)}</div>}
      {last && !busy && it.suggestions && it.suggestions.length > 0 && <Suggest items={it.suggestions} onPick={onSend} />}
    </div>
  );
}

// A passage from the book: a small card with its page; tap to see it in the book.
export function QuoteCard({ q, onRemove }: { q: Quote; onRemove?: () => void }) {
  return (
    <div data-quote-card className="group flex items-start gap-2 rounded-md border border-stone-200 bg-white px-3 py-2 text-[13px] leading-snug">
      <button onClick={() => bridge.cite(q.page, q.text)} className="min-w-0 flex-1 text-left">
        <span className="line-clamp-3 font-serif text-stone-600 [font-family:Charter,Georgia,serif]">{trunc(q.text, 220)}</span>
        <span className="mt-1 block text-[11.5px] font-medium text-indigo-600">p. {q.page}</span>
      </button>
      {onRemove && <button type="button" aria-label="Remove quote" onClick={onRemove} className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"><X className="size-3.5" /></button>}
    </div>
  );
}

export function Suggest({ items, onPick }: { items: string[]; onPick: (s: string) => void }) {
  return <div className="mt-3 flex flex-wrap gap-1.5">{items.map(s => <button key={s} data-say={s} onClick={() => onPick(s)} className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[12.5px] text-stone-700 hover:border-stone-300 hover:bg-stone-50">{s}</button>)}</div>;
}

// The tutor's reference to the book, inline in its prose: scrolls the book to the passage and highlights it.
export function Ref({ page, q, children }: { page: number; q?: string; children?: ReactNode }) {
  return (
    <button data-ref={page} title={q} onClick={() => bridge.cite(page, q ?? "")}
      className="mx-0.5 inline-flex items-center rounded bg-indigo-50 px-1.5 align-[1px] text-[12px] font-medium leading-[1.55] text-indigo-700 hover:bg-indigo-100">
      {children ?? `p. ${page}`}
    </button>
  );
}
