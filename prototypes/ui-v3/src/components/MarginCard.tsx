import { useEffect, useRef, useState } from "react";
import { ArrowUp, Sparkles, X } from "lucide-react";
import { cn, trunc } from "@/lib/utils";
import type { Card } from "@/types";

type Props = {
  card: Card;
  narrow: boolean;
  onSend: (text: string) => void;
  onClose: () => void;
  onRemoveQuote: (i: number) => void;
  stepLabel?: string;
};

// The tutor's card in the margin, next to the passage it is about.
export function MarginCard({ card, narrow, onSend, onClose, onRemoveQuote, stepLabel }: Props) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (card.kind === "ask") setTimeout(() => input.current?.focus(), 50); }, [card.id, card.kind]);
  const submit = () => { const t = text.trim() || (card.kind === "ask" && card.quotes?.length ? "Explain this" : ""); if (!t) return; onSend(t); setText(""); };
  const placeholder = card.kind === "ask" ? "What do you want to know?" : "Ask about this";

  return (
    <div id="margin-card" data-kind={card.kind} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
      className={cn("card-in absolute z-[6] w-[min(300px,var(--gutter-card))] rounded-xl border border-stone-200 bg-white text-[13.5px] leading-relaxed shadow-[0_8px_30px_rgba(0,0,0,0.08)]",
        narrow ? "right-3 w-[300px]" : "left-[calc(100%+40px)]")}
      style={{ top: `max(8px, calc(${card.y * 100}% - 10px))` }}>
      <div className="flex items-center gap-2 px-3.5 pt-3">
        <span className="flex size-5 items-center justify-center rounded-full bg-violet-100 text-violet-700"><Sparkles className="size-3" /></span>
        <span className="text-[12px] font-medium text-stone-500">{stepLabel ?? (card.kind === "ask" ? "Ask the tutor" : "Tutor")}</span>
        <div className="flex-1" />
        <button aria-label="Close" onClick={onClose} className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"><X className="size-3.5" /></button>
      </div>
      <div className="px-3.5 pb-3 pt-1.5">
        {card.title && <div className="mb-1 font-semibold text-stone-900">{card.title}</div>}
        {card.quotes && card.quotes.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {card.quotes.map((q, i) => (
              <span key={i} data-chip className="group inline-flex max-w-full items-center gap-1 rounded-md border border-stone-200 bg-stone-50 py-0.5 pl-2 pr-1 text-[12px] text-stone-600">
                <span className="truncate">“{trunc(q.text, 46)}”</span><span className="shrink-0 text-stone-400">p. {q.page}</span>
                {card.kind === "ask" && <button aria-label="Remove quote" onClick={() => onRemoveQuote(i)} className="rounded p-0.5 text-stone-400 hover:text-stone-700"><X className="size-3" /></button>}
              </span>
            ))}
          </div>
        )}
        {card.kind === "ask" && <p className="mb-2 text-[12px] text-stone-400">Select more text and choose “Add to question” to ask about several passages.</p>}
        {card.body && <div className="card-body text-stone-700 [&_code]:rounded [&_code]:bg-stone-100 [&_code]:px-1 [&_code]:text-[12.5px] [&_p+p]:mt-2">{card.body}</div>}
        {card.busy && <div className="mt-2 text-[12.5px] text-stone-400">Thinking…</div>}
        {card.suggestions && card.suggestions.length > 0 && !card.busy && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {card.suggestions.map(s => <button key={s} data-say={s} onClick={() => onSend(s)} className="rounded-full border border-stone-200 px-2.5 py-0.5 text-[12px] text-stone-600 hover:bg-stone-50">{s}</button>)}
          </div>
        )}
        {card.actions && card.actions.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {card.actions.map(a => <button key={a.label} onClick={a.run} className={cn("rounded-md px-2.5 py-1 text-[12.5px] font-medium", a.primary ? "bg-stone-900 text-white hover:bg-stone-800" : "border border-stone-200 text-stone-700 hover:bg-stone-50")}>{a.label}</button>)}
          </div>
        )}
        <form className="mt-3 flex items-end gap-1.5" onSubmit={e => { e.preventDefault(); submit(); }}>
          <textarea ref={input} id="card-input" rows={1} value={text} placeholder={placeholder}
            onChange={e => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }}
            onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
            className="max-h-28 min-h-8 flex-1 resize-none rounded-lg border border-stone-200 px-2.5 py-1.5 text-[13px] focus:border-violet-400 focus:outline-none" />
          <button type="submit" aria-label="Send" className="flex size-8 items-center justify-center rounded-lg bg-stone-900 text-white hover:bg-stone-800"><ArrowUp className="size-4" /></button>
        </form>
      </div>
    </div>
  );
}
