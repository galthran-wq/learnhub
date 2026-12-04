import { useEffect, useRef, useState } from "react";
import { ArrowUp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SimpleSelect } from "@/components/ui/select";
import { cn, trunc } from "@/lib/utils";
import type { ChatItem } from "@/types";

const MODES = [
  { value: "Guided", label: "Guided", hint: "Explains, checks understanding, suggests what's next" },
  { value: "Low-energy", label: "Low-energy", hint: "Short answers, no quizzes" },
  { value: "Socratic", label: "Socratic", hint: "Answers with questions" },
  { value: "Review", label: "Review", hint: "Quizzes you on what you've read" },
];

type Props = { items: ChatItem[]; quote: { text: string; page: number } | null; onClearQuote: () => void; onSend: (t: string) => void; onClose: () => void; busy: boolean };

export function Tutor({ items, quote, onClearQuote, onSend, onClose, busy }: Props) {
  const [mode, setMode] = useState("Guided");
  const [text, setText] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { list.current?.scrollTo({ top: 1e9, behavior: "smooth" }); }, [items.length, busy]);
  useEffect(() => { if (quote) input.current?.focus(); }, [quote]);
  const submit = () => { const t = text.trim() || (quote ? "Explain this" : ""); if (!t) return; onSend(t); setText(""); };
  return (
    <aside className="flex h-full w-[360px] shrink-0 flex-col border-l border-stone-200 bg-white max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-2xl">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-stone-200 pl-4 pr-2">
        <span className="font-medium">Tutor</span>
        <SimpleSelect value={mode} onChange={setMode} options={MODES} />
        <div className="flex-1" />
        <Button size="icon-sm" onClick={onClose} aria-label="Close tutor"><X /></Button>
      </div>
      <div ref={list} id="chat" className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-4 text-[14px] leading-relaxed">
        {items.map(it => it.role === "action" ? (
          <div key={it.id} className={cn("flex items-baseline gap-2 text-[12.5px] text-stone-500", it.undone && "line-through opacity-60")}>
            <span>{it.content}</span>
            {it.undo && !it.undone && <button className="text-indigo-600 hover:underline" onClick={it.undo}>Undo</button>}
          </div>
        ) : it.role === "user" ? (
          <div key={it.id} className="ml-auto max-w-[88%] rounded-2xl rounded-br-md bg-stone-100 px-3.5 py-2">
            {it.quote && <div className="mb-1.5 border-l-2 border-indigo-400 pl-2 text-[13px] text-stone-600">{trunc(it.quote.text, 140)} <span className="text-stone-400">p. {it.quote.page}</span></div>}
            {it.content}
          </div>
        ) : (
          <div key={it.id} className="tutor-msg [&_p+p]:mt-2 [&_code]:rounded [&_code]:bg-stone-100 [&_code]:px-1 [&_code]:text-[13px]">{it.content}</div>
        ))}
        {busy && <div className="text-[13px] text-stone-400">Thinking…</div>}
      </div>
      {quote && (
        <div className="mx-4 mb-2 flex items-start gap-2 border-l-2 border-indigo-400 pl-2.5 text-[13px] text-stone-600">
          <span className="flex-1">{trunc(quote.text, 180)} <span className="text-stone-400">p. {quote.page}</span></span>
          <button onClick={onClearQuote} aria-label="Remove quote" className="text-stone-400 hover:text-stone-700"><X className="size-3.5" /></button>
        </div>
      )}
      <form className="flex items-end gap-2 border-t border-stone-200 p-3" onSubmit={e => { e.preventDefault(); submit(); }}>
        <textarea ref={input} id="tutor-input" rows={1} value={text} onChange={e => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
          placeholder="Ask about what you're reading" className="max-h-36 min-h-9 flex-1 resize-none rounded-lg border border-stone-200 px-3 py-2 text-[14px] focus:border-indigo-400 focus:outline-none" />
        <Button type="submit" size="icon" variant="default" aria-label="Send" className="rounded-lg"><ArrowUp /></Button>
      </form>
    </aside>
  );
}

export function Suggest({ items, onPick }: { items: string[]; onPick: (s: string) => void }) {
  return <div className="mt-2 flex flex-wrap gap-1.5">{items.map(s => <button key={s} data-say={s} onClick={() => onPick(s)} className="rounded-full border border-stone-200 bg-white px-3 py-1 text-[12.5px] text-stone-700 hover:bg-stone-50">{s}</button>)}</div>;
}
export function Cite({ page, onClick, children }: { page: number; onClick: () => void; children?: React.ReactNode }) {
  return <button onClick={onClick} className="text-indigo-600 underline decoration-indigo-300 underline-offset-2 hover:decoration-indigo-600">{children ?? `p. ${page}`}</button>;
}
