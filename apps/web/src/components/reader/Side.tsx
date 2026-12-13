// Reader side panel (contents, highlights list) and the compact box of a highlight (ui-v4: one 32 px icon row).
// Pronunciations: the box's speaker reads the quote aloud in the book's language and keeps `pronounce` on the
// highlight; then Slow and the book's language show in a second row. Highlights that have one get a speaker in the list.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, GripVertical, MessageSquareText, Search, Sparkles, Square, SquarePen, Trash2, Turtle, Volume2 } from "lucide-react";
import { COLOR_SWATCH, COLORS, type Annotation, type Color } from "@/lib/annotations";
import { coarse } from "@/lib/host";
import { lhSource } from "@/lib/lhlink";
import { LANGS, langName } from "@/lib/pronounce";
import { cn, dateGroup, trunc } from "@/lib/utils";
import { SayButton, usePlayer, type PlayMode } from "../Pronounce";
import { Spinner, Tip } from "../ui";

/** Drag data for a passage (dropped on a map, it becomes a box linked to the passage). */
export const PASSAGE_MIME = "application/x-lh-passage";
export function setPassageDrag(e: React.DragEvent, p: { source: string; page: number; quote: string }) {
  e.dataTransfer.setData(PASSAGE_MIME, JSON.stringify(p));
  e.dataTransfer.setData("text/uri-list", lhSource(p.source, p.page, p.quote));
  e.dataTransfer.setData("text/plain", p.quote);
  e.dataTransfer.effectAllowed = "copyLink";
}

export function Toc({ items, current, onGo, label = String }: { items: { title: string; page: number | null; level: number }[]; current: number; onGo: (n: number) => void; label?: (n: number) => string }) {
  const cur = [...items].reverse().find((it) => it.page != null && it.page <= current);
  const curRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { curRef.current?.scrollIntoView({ block: "center" }); }, []);
  if (!items.length) return <p className="px-2 py-3 text-ui text-stone-500">This PDF has no table of contents.</p>;
  return (
    <div className="pt-1" data-toc>
      {items.map((it, i) => (
        <button key={i} ref={it === cur ? curRef : undefined} disabled={it.page == null} onClick={() => it.page && onGo(it.page)} data-toc-item={it.title}
          className={cn("flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-ui hover:bg-stone-50", it.level >= 2 && "text-stone-600", it.level === 1 && "font-medium", it === cur && "bg-accent-soft text-accent hover:bg-accent-soft")}
          style={{ paddingLeft: 8 + Math.max(0, it.level - 1) * 14 }}>
          <span className="min-w-0 flex-1 truncate">{it.title}</span>
          <span className="text-meta tabular-nums text-stone-500">{it.page != null ? label(it.page) : ""}</span>
        </button>
      ))}
    </div>
  );
}

export function HighlightList({ annotations, chapters, onGo, label = String, source }: { annotations: Annotation[]; chapters: { title: string; page: number }[]; onGo: (a: Annotation) => void; label?: (n: number) => string; source?: string }) {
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
        <label className="flex h-8 items-center gap-2 rounded-md border border-stone-200 px-2 focus-within:border-accent-line">
          <Search className="size-3.5 text-stone-500" />
          <input id="hl-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search highlights and comments" className="min-w-0 flex-1 bg-transparent text-ui outline-none" />
        </label>
        <div className="flex items-center gap-1 text-meta text-stone-500">
          Group by
          {(["date", "chapter"] as const).map((b) => <button key={b} data-group={b} onClick={() => setBy(b)} className={cn("rounded px-1.5 py-0.5", by === b ? "bg-stone-100 font-medium text-stone-900" : "hover:bg-stone-50")}>{b === "date" ? "Date" : "Chapter"}</button>)}
        </div>
      </div>
      {groups.length === 0 && <p className="px-2 py-3 text-ui leading-relaxed text-stone-500">{q ? "Nothing matches." : "No highlights yet. Select text on a page and choose Highlight."}</p>}
      {groups.map(([k, list]) => (
        <div key={k} className="mb-2">
          <div className="px-2 pb-1 pt-2 text-meta font-medium uppercase tracking-wide text-stone-500" data-group-title>{k}</div>
          {list.map((a) => (
            <div key={a.id} className="relative">
              <button onClick={() => onGo(a)} data-hl-item={a.id} className="block w-full rounded-md px-2 py-2 text-left hover:bg-stone-50"
                draggable={!!source} onDragStart={source ? (e) => setPassageDrag(e, { source, page: a.anchor.page, quote: a.anchor.quote }) : undefined}>
                <div className={cn("mb-1 text-meta text-stone-500", a.pronounce && "pr-8")}>p. {label(a.anchor.page)}{a.kind === "ai" ? " · tutor" : ""}{a.note ? " · has a note" : ""}</div>
                <Quote color={a.kind === "ai" ? "var(--color-ai)" : COLOR_SWATCH[a.color] ?? COLOR_SWATCH.yellow}>{trunc(a.anchor.quote, 140)}</Quote>
                {a.comment && <div className="mt-1.5 flex gap-1.5 text-ui text-stone-900"><MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-stone-500" />{a.comment}</div>}
              </button>
              {a.pronounce && (
                <SayButton block={{ text: a.anchor.quote, lang: a.pronounce.lang }} data-hl-item-say={a.id}
                  className={cn("absolute right-1 top-1 grid place-items-center rounded-md text-stone-500 hover:bg-stone-900/5 hover:text-stone-900 data-[state=loading]:text-accent data-[state=playing]:text-accent", coarse ? "size-9" : "size-6")} />
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The one quote style (ui-v4): serif, with a coloured bar. Used in the highlight list, the chat and notes. */
export function Quote({ color, children, className }: { color?: string; children: React.ReactNode; className?: string }) {
  return <div data-quote className={cn("border-l-[3px] pl-2.5 font-serif text-ui leading-snug text-stone-700", className)} style={{ borderColor: color ?? "var(--accent-line)" }}>{children}</div>;
}

/** The book's language for pronunciations (`guessed`: from its text, nothing set) and what to do on a play or a change. */
export type BookLang = { lang?: string; guessed?: boolean; onPlayed: (lang?: string) => void; onLang: (lang: string) => void };

export function NoteBox({ a, focus, source, say, onColor, onClose, onDelete, onAsk, onExpand }: { a: Annotation; focus: boolean; source: string; say: BookLang; onColor: (c: Color) => void; onClose: (comment: string) => void; onDelete: () => void; onAsk: (comment: string) => void; onExpand: (comment: string) => void }) {
  const [text, setText] = useState(a.comment ?? "");
  const player = usePlayer();
  const [sayOn, setSayOn] = useState(false); // Slow and the language show once the speaker was pressed
  const speak = (m: PlayMode) => {
    setSayOn(true);
    if (!player.on(m)) say.onPlayed(say.lang);
    player.run({ text: a.anchor.quote, lang: say.lang }, m);
  };
  const [commentOn, setCommentOn] = useState(focus || !!a.comment);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -999, left: 0 });
  useLayoutEffect(() => {
    const els = [...document.querySelectorAll(`[data-hl="${a.id}"]`)];
    const el = els[els.length - 1];
    if (!el) { setPos({ top: 120, left: Math.max(8, innerWidth / 2 - 160) }); return; }
    const r = el.getBoundingClientRect();
    const bh = box.current?.offsetHeight ?? 80, bw = box.current?.offsetWidth ?? 300;
    setPos({ top: r.bottom + 8 + bh > innerHeight ? Math.max(56, r.top - bh - 8) : r.bottom + 8, left: Math.min(innerWidth - bw - 8, Math.max(8, r.left + r.width / 2 - bw / 2)) });
  }, [a.id]);
  const latest = useRef(text); latest.current = text;
  // the comment box grows with its text (a several-line comment shows whole, scrolling past 40 % of the window)
  const area = useRef<HTMLTextAreaElement>(null);
  const fit = () => { const t = area.current; if (!t) return; t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; };
  useLayoutEffect(fit, [text, commentOn]);
  // again once the web font is in and whenever the box's width changes (the text wraps differently)
  useEffect(() => {
    const t = area.current;
    if (!t) return;
    let w = t.clientWidth;
    const ro = new ResizeObserver(() => { if (t.clientWidth !== w) { w = t.clientWidth; fit(); } });
    ro.observe(t);
    void document.fonts?.ready.then(() => fit());
    return () => ro.disconnect();
  }, [commentOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) closeRef.current(latest.current.trim()); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(latest.current.trim()); };
    const t = setTimeout(() => document.addEventListener("pointerdown", down), 0);
    document.addEventListener("keydown", key);
    return () => { clearTimeout(t); document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, []);
  const tutor = a.kind === "ai";
  const sb = cn("grid shrink-0 place-items-center rounded-[7px] text-stone-600 hover:bg-stone-900/5 hover:text-stone-900", coarse ? "size-10" : "size-7");
  return (
    <div ref={box} id="note-box" role="dialog" aria-label="Highlight" data-note-box={a.id} className="card-in fixed z-40 rounded-[10px] bg-white shadow-[var(--sh-lg)]" style={pos}>
      <div className={cn("flex items-center gap-px p-0.5", coarse ? "h-11" : "h-8")}>
        {tutor ? <Tip label="Highlighted by the tutor"><span className="grid size-7 place-items-center text-accent"><Sparkles className="size-4" /></span></Tip>
          : COLORS.map((c) => (
            <Tip key={c} label={c[0].toUpperCase() + c.slice(1)}>
              <button aria-label={c} data-color={c} onClick={() => onColor(c)} className={cn("grid place-items-center rounded-[7px] hover:bg-stone-900/5", coarse ? "h-10 w-8" : "h-7 w-[22px]")}>
                <span className={cn("block rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,.12)]", coarse ? "size-[18px]" : "size-3.5", a.color === c && "shadow-[0_0_0_2px_#fff,0_0_0_3.5px_#44403c]")} style={{ background: COLOR_SWATCH[c] }} />
              </button>
            </Tip>
          ))}
        <span className="mx-[3px] h-4 w-px bg-stone-200" />
        <Tip label="Comment"><button id="hl-comment" aria-label="Comment" aria-pressed={commentOn} onClick={() => setCommentOn((x) => !x)} className={cn(sb, commentOn && "bg-accent-soft text-accent")}><MessageSquareText className="size-4" /></button></Tip>
        <Tip label={a.note ? "Open note" : "New note"}><button id="expand-note" aria-label={a.note ? "Open note" : "New note"} onClick={() => onExpand(text.trim())} className={sb}><SquarePen className="size-4" /></button></Tip>
        <Tip label="Pronounce"><button id="hl-say" aria-label={player.on("normal") ? "Stop" : "Pronounce"} aria-pressed={sayOn} data-state={player.state} onMouseDown={(e) => e.preventDefault()} onClick={() => speak("normal")}
          className={cn(sb, sayOn && "bg-accent-soft text-accent")}>
          {player.on("normal") && player.state === "loading" ? <Spinner className="size-4" /> : player.on("normal") ? <Square className="size-3 fill-current" /> : <Volume2 className="size-4" />}
        </button></Tip>
        <Tip label="Drag onto a map"><span draggable aria-label="Drag onto a map" data-hl-drag onDragStart={(e) => setPassageDrag(e, { source, page: a.anchor.page, quote: a.anchor.quote })} className={cn(sb, "cursor-grab")}><GripVertical className="size-4" /></span></Tip>
        <Tip label="Delete"><button id="delete-highlight" aria-label="Delete" onClick={onDelete} className={cn(sb, "hover:bg-red-50 hover:text-red-700")}><Trash2 className="size-4" /></button></Tip>
        <span className="mx-[3px] h-4 w-px bg-stone-200" />
        <button id="hl-ask" onClick={() => onAsk(text.trim())} className={cn("flex items-center gap-1.5 rounded-[7px] pl-[7px] pr-[9px] text-ui font-medium text-accent-strong hover:bg-stone-900/5", coarse ? "h-10" : "h-7")}><Sparkles className="size-4" />Ask</button>
      </div>
      {sayOn && (
        <div data-hl-say-row className={cn("mx-1 flex items-center gap-1 border-t border-stone-200", coarse ? "h-11" : "h-8")}>
          <button id="hl-say-slow" aria-label={player.on("slow") ? "Stop" : "Play slowly"} onMouseDown={(e) => e.preventDefault()} onClick={() => speak("slow")}
            className={cn("flex items-center gap-1 rounded-[7px] px-2 text-meta text-stone-600 hover:bg-stone-900/5 hover:text-stone-900", coarse ? "h-10" : "h-7", player.on("slow") && "bg-accent-soft text-accent-strong")}>
            {player.on("slow") && player.state === "loading" ? <Spinner className="size-3.5" /> : player.on("slow") ? <Square className="size-3 fill-current" /> : <Turtle className="size-3.5" />}Slow
          </button>
          {player.error && <Tip label={player.error}><span data-hl-say-error role="img" aria-label={player.error} className="text-red-600"><CircleAlert className="size-4" /></span></Tip>}
          <div className="flex-1" />
          <Tip label={say.guessed ? "Language of this book (guessed from its text)" : "Language of this book"}>
            <select id="hl-lang" aria-label="Language of this book" value={say.guessed ? "" : say.lang ?? ""} onChange={(e) => say.onLang(e.target.value)}
              className={cn("max-w-[170px] cursor-pointer truncate rounded-[7px] bg-transparent px-1.5 text-meta text-stone-600 outline-none hover:bg-stone-900/5 hover:text-stone-900", coarse ? "h-10" : "h-7")}>
              <option value="">{say.guessed && say.lang ? `${langName(say.lang)} (auto)` : "Auto"}</option>
              {[...LANGS, ...(say.lang && !say.guessed && !LANGS.includes(say.lang) ? [say.lang] : [])].map((l) => <option key={l} value={l}>{langName(l)}</option>)}
            </select>
          </Tip>
        </div>
      )}
      {commentOn && (
        <textarea ref={area} id="comment-input" autoFocus={focus || !a.comment} value={text} rows={1} onChange={(e) => setText(e.target.value)} placeholder="Add a comment (Enter saves)"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onClose(text.trim()); } }}
          className="mx-1 mb-1 block max-h-[40vh] w-[calc(100%-8px)] resize-none overflow-y-auto border-0 border-t border-stone-200 bg-transparent px-1.5 pb-1 pt-[7px] text-ui leading-snug outline-none placeholder:text-stone-500" />
      )}
    </div>
  );
}
