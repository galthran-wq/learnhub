// Reader side panel (contents, highlights list) and the inline comment box of a highlight.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, Sparkles, SquarePen } from "lucide-react";
import { COLOR_SWATCH, COLORS, type Annotation, type Color } from "@/lib/annotations";
import { cn, dateGroup, trunc } from "@/lib/utils";

export function Toc({ items, current, onGo }: { items: { title: string; page: number | null; level: number }[]; current: number; onGo: (n: number) => void }) {
  const cur = [...items].reverse().find((it) => it.page != null && it.page <= current);
  const curRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { curRef.current?.scrollIntoView({ block: "center" }); }, []);
  if (!items.length) return <p className="px-2 py-3 text-[13px] text-stone-500">This PDF has no table of contents.</p>;
  return (
    <div className="pt-1" data-toc>
      {items.map((it, i) => (
        <button key={i} ref={it === cur ? curRef : undefined} disabled={it.page == null} onClick={() => it.page && onGo(it.page)} data-toc-item={it.title}
          className={cn("flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-stone-50", it.level >= 2 && "text-stone-600", it.level === 1 && "font-medium", it === cur && "bg-indigo-50 text-indigo-700 hover:bg-indigo-50")}
          style={{ paddingLeft: 8 + Math.max(0, it.level - 1) * 14 }}>
          <span className="min-w-0 flex-1 truncate">{it.title}</span>
          <span className="text-[11.5px] tabular-nums text-stone-400">{it.page}</span>
        </button>
      ))}
    </div>
  );
}

export function HighlightList({ annotations, chapters, onGo }: { annotations: Annotation[]; chapters: { title: string; page: number }[]; onGo: (a: Annotation) => void }) {
  const [q, setQ] = useState("");
  const [by, setBy] = useState<"date" | "chapter">("date");
  const groups = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const list = annotations.filter((a) => a.anchor && (!ql || a.anchor.quote.toLowerCase().includes(ql) || (a.comment ?? "").toLowerCase().includes(ql)));
    const t = (a: Annotation) => Date.parse(a.created) || 0;
    const key = (a: Annotation) => {
      if (by === "chapter") { const c = [...chapters].reverse().find((c) => c.page <= a.anchor.page); return c ? c.title : "Front matter"; }
      return dateGroup(t(a));
    };
    const order: string[] = [];
    const m = new Map<string, Annotation[]>();
    const sorted = [...list].sort((a, b) => (by === "date" ? t(b) - t(a) : a.anchor.page - b.anchor.page || (a.anchor.rects?.[0]?.[1] ?? 0) - (b.anchor.rects?.[0]?.[1] ?? 0)));
    for (const a of sorted) { const k = key(a); if (!m.has(k)) { m.set(k, []); order.push(k); } m.get(k)!.push(a); }
    return order.map((k) => [k, m.get(k)!] as const);
  }, [annotations, chapters, q, by]);
  return (
    <div className="pt-1" data-highlight-list>
      <div className="sticky top-0 z-10 space-y-2 bg-white px-1 pb-2 pt-1">
        <label className="flex h-8 items-center gap-2 rounded-md border border-stone-200 px-2 focus-within:border-indigo-400">
          <Search className="size-3.5 text-stone-400" />
          <input id="hl-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search highlights and comments" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" />
        </label>
        <div className="flex items-center gap-1 text-[12px] text-stone-500">
          Group by
          {(["date", "chapter"] as const).map((b) => <button key={b} data-group={b} onClick={() => setBy(b)} className={cn("rounded px-1.5 py-0.5", by === b ? "bg-stone-100 font-medium text-stone-900" : "hover:bg-stone-50")}>{b === "date" ? "Date" : "Chapter"}</button>)}
        </div>
      </div>
      {groups.length === 0 && <p className="px-2 py-3 text-[13px] leading-relaxed text-stone-500">{q ? "Nothing matches." : "No highlights yet. Select text on a page and choose Highlight."}</p>}
      {groups.map(([k, list]) => (
        <div key={k} className="mb-2">
          <div className="px-2 pb-1 pt-2 text-[11.5px] font-medium uppercase tracking-wide text-stone-400" data-group-title>{k}</div>
          {list.map((a) => (
            <button key={a.id} onClick={() => onGo(a)} data-hl-item={a.id} className="block w-full rounded-md px-2 py-2 text-left hover:bg-stone-50">
              <div className="border-l-[3px] pl-2 text-[13px] leading-snug text-stone-700" style={{ borderColor: a.kind === "ai" ? "var(--color-ai)" : COLOR_SWATCH[a.color] ?? COLOR_SWATCH.yellow }}>{trunc(a.anchor.quote, 140)}</div>
              {a.comment && <div className="mt-1 pl-3 text-[13px] text-stone-900">{a.comment}</div>}
              <div className="mt-1 pl-3 text-[11.5px] text-stone-400">p. {a.anchor.page}{a.kind === "ai" ? " · tutor" : ""}{a.note ? " · has a note" : ""}</div>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function NoteBox({ a, focus, onColor, onClose, onDelete, onAsk, onExpand }: { a: Annotation; focus: boolean; onColor: (c: Color) => void; onClose: (comment: string) => void; onDelete: () => void; onAsk: (comment: string) => void; onExpand: (comment: string) => void }) {
  const [text, setText] = useState(a.comment ?? "");
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -999, left: 0 });
  useLayoutEffect(() => {
    const els = [...document.querySelectorAll(`[data-hl="${a.id}"]`)];
    const el = els[els.length - 1];
    if (!el) { setPos({ top: 120, left: Math.max(8, innerWidth / 2 - 160) }); return; }
    const r = el.getBoundingClientRect();
    const bh = box.current?.offsetHeight ?? 170;
    setPos({ top: r.bottom + 8 + bh > innerHeight ? Math.max(56, r.top - bh - 8) : r.bottom + 8, left: Math.min(innerWidth - 332, Math.max(8, r.left)) });
  }, [a.id]);
  const latest = useRef(text); latest.current = text;
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) closeRef.current(latest.current.trim()); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(latest.current.trim()); };
    const t = setTimeout(() => document.addEventListener("pointerdown", down), 0);
    document.addEventListener("keydown", key);
    return () => { clearTimeout(t); document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, []);
  const tutor = a.kind === "ai";
  return (
    <div ref={box} id="note-box" data-note-box={a.id} className="card-in fixed z-40 w-[320px] rounded-xl border border-stone-200 bg-white shadow-[0_8px_30px_rgba(0,0,0,0.10)]" style={pos}>
      <div className="flex items-center gap-2 px-3.5 pt-3">
        {tutor ? (
          <><span className="flex size-5 items-center justify-center rounded-full bg-violet-100 text-violet-700"><Sparkles className="size-3" /></span><span className="text-[12px] font-medium text-stone-500">Highlighted by the tutor</span></>
        ) : COLORS.map((c) => (
          <button key={c} aria-label={c} data-color={c} onClick={() => onColor(c)} className={cn("size-[18px] rounded-full ring-offset-2 transition", a.color === c && "ring-2 ring-stone-800")} style={{ background: COLOR_SWATCH[c] }} />
        ))}
      </div>
      <div className="px-3.5 pb-3 pt-2">
        <div className="mb-2 line-clamp-2 border-l-2 pl-2 text-[12.5px] text-stone-500" style={{ borderColor: tutor ? "var(--color-ai)" : COLOR_SWATCH[a.color] ?? COLOR_SWATCH.yellow }}>{a.anchor.quote}</div>
        <textarea id="comment-input" autoFocus={focus} value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a short comment"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onClose(text.trim()); } }}
          className="min-h-[56px] w-full resize-none rounded-lg border border-stone-200 px-2.5 py-2 text-[13.5px] leading-snug focus:border-indigo-400 focus:outline-none" />
        <div className="mt-1 text-[11.5px] text-stone-400">Enter saves the comment</div>
        <div className="mt-2 flex items-center gap-3 text-[12.5px]">
          <button id="expand-note" className="flex items-center gap-1 font-medium text-stone-800 hover:underline" onClick={() => onExpand(text.trim())}><SquarePen className="size-3.5" />{a.note ? "Open note" : "Expand into note"}</button>
          <button className="font-medium text-violet-700 hover:underline" onClick={() => onAsk(text.trim())}>Ask tutor</button>
          <div className="flex-1" />
          <button id="delete-highlight" className="text-stone-500 hover:text-red-600" onClick={onDelete}>Delete</button>
        </div>
      </div>
    </div>
  );
}
