// The conversation with the tutor, written like a document rather than a messenger (ui-v3): no bubbles for the
// tutor, quote cards with page chips, a quote tray, New chat and the chat list. PC: the side panel; iPad: a panel route.
import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown, ChevronLeft, ChevronRight, History, MessageSquare, Mic, MicOff, Minus, PanelRight, Phone, PhoneOff, PictureInPicture2, Square, SquarePen, Volume2, X } from "lucide-react";
import { chat, chatModel, errorText, loadChats, newChat, openChat, removeQuote, send, setChatOpen, setModel, showChat, stop, takeRestore, walkStep, type ChatMsg, type ChatQuote, type ToolLine, type TutorModel } from "@/lib/chat";
import { coarse, device, isIpad } from "@/lib/host";
import { openTarget, openUrl } from "@/lib/open";
import { useProject } from "@/lib/project";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { bumpMarks, chatDock, FLOAT_MIN_H, FLOAT_MIN_W, setChatMin, setFloatRect, setFsChat, toggleDock, tutorMarks, ui } from "@/lib/ui";
import { keyLabel } from "@/lib/commands";
import { cn, shortDate, trunc } from "@/lib/utils";
import { clearCallError, hangUp, loadVoiceConfig, resumeAudio, setMuted, startCall, voice } from "@/lib/voice";
import { Button, Tip } from "../ui";
import { Markdown } from "./Markdown";
import { interleave, ToolGroup } from "./ToolCalls";

// the side panel's width: dragged by its left edge, remembered, double-click resets
const CHAT_W = 380, CHAT_W_MIN = 320, CHAT_W_KEY = "lh.chatWidth";
const clampChatWidth = (w: number) => Math.round(Math.max(CHAT_W_MIN, Math.min(w, Math.max(CHAT_W_MIN, innerWidth * 0.6))));
const storedChatWidth = () => clampChatWidth(Number(localStorage.getItem(CHAT_W_KEY)) || CHAT_W);

/** `floating` (spec 12): a card over the content instead of the docked side panel (always so in full screen). */
export function ChatPanel({ project, variant = "side", floating = false }: { project: string; variant?: "side" | "panel"; floating?: boolean }) {
  const d = useProject();
  const fl = variant === "side" && floating;
  const dock = useStore(chatDock);
  const fullscreen = useStore(ui, (u) => u.fullscreen);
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
  const v = useStore(voice);
  const inCall = v.status !== "idle" && v.status !== "error";

  useEffect(() => { void loadChats(); void loadVoiceConfig(); }, []);
  useEffect(() => { if (v.status === "error") { toast(v.error ?? "Could not start the call."); clearCallError(); } }, [v.status, v.error]);
  // a call continues the open chat; without one the server makes a chat, and the panel opens it
  const call = async () => {
    const from = id;
    const cid = await startCall({ project, chatId: from, device });
    if (cid && cid !== chat.get().activeId && chat.get().activeId === from) void showChat(cid);
  };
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
  const onLink = (href: string) => { openUrl(href); if (href.includes("q=")) bumpMarks(); };
  const openQuote = (q: ChatQuote) => { openTarget({ kind: "source", source: q.source, page: q.page, quote: q.quote }); bumpMarks(); };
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

  // ---------------------------------------------------------------- floating card: drag, resize, out of the way
  const [anim, setAnim] = useState(false); // slide (a move out of the tutor's way), not while dragging
  const gesture = (e: React.PointerEvent, kind: string) => {
    if (e.button !== 0) return;
    if (kind === "move" && (e.target as HTMLElement).closest("button,input,select,textarea,a,[role=combobox],[data-no-drag]")) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, r: { x: dock.x, y: dock.y, w: dock.w, h: dock.h } };
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y, r0 = start.r;
      let { x, y, w, h } = r0;
      if (kind === "move") { x += dx; y += dy; }
      else {
        if (kind.includes("e")) w = r0.w + dx;
        if (kind.includes("s")) h = r0.h + dy;
        if (kind.includes("w")) { w = Math.max(FLOAT_MIN_W, r0.w - dx); x = r0.x + r0.w - w; }
        if (kind.includes("n")) { h = Math.max(FLOAT_MIN_H, r0.h - dy); y = r0.y + r0.h - h; }
      }
      setFloatRect({ x, y, w, h }, false);
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
      document.body.style.userSelect = ""; document.body.style.cursor = "";
      setFloatRect(chatDock.get(), true);
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = kind === "move" ? "grabbing" : getComputedStyle(e.currentTarget).cursor;
    setAnim(false);
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  };
  // the tutor marked a passage (a spot, a highlight, page annotations): if the card covers it, slide to the nearest
  // place that covers nothing, else scroll the reader so the passage clears the card
  const marks = useStore(tutorMarks);
  useEffect(() => {
    if (!fl || dock.min || !marks.seq) return;
    const ts = [450, 1300].map((ms) => setTimeout(() => avoidMarks(marks.hl, () => { setAnim(true); setTimeout(() => setAnim(false), 400); }), ms));
    return () => ts.forEach(clearTimeout);
  }, [marks.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => (fullscreen ? setFsChat(false) : setChatOpen(false));
  const busy = !!turn;
  const resize = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
  const rcls: Record<string, string> = {
    n: "inset-x-3 -top-1 h-2 cursor-ns-resize", s: "inset-x-3 -bottom-1 h-2 cursor-ns-resize", e: "inset-y-3 -right-1 w-2 cursor-ew-resize", w: "inset-y-3 -left-1 w-2 cursor-ew-resize",
    ne: "-right-1 -top-1 size-4 cursor-nesw-resize", sw: "-bottom-1 -left-1 size-4 cursor-nesw-resize", nw: "-left-1 -top-1 size-4 cursor-nwse-resize", se: "-bottom-1 -right-1 size-4 cursor-nwse-resize",
  };

  return (
    <>
    {fl && dock.min && (
      <button id="chat-pill" data-chat-pill onClick={() => setChatMin(false)} aria-label="Restore the tutor"
        className="card-in fixed z-[55] flex items-center gap-2 rounded-full border border-stone-200 bg-white py-2 pl-3 pr-3.5 text-[13px] font-medium text-stone-800 shadow-lg hover:bg-stone-50"
        style={{ left: dock.x + dock.w, top: dock.y, transform: "translateX(-100%)" }}>
        <MessageSquare className="size-4 text-stone-500" />Tutor
        {busy && <span className="size-1.5 animate-pulse rounded-full bg-indigo-500" aria-label="Answering" />}
        {s.walk && <span className="tabular-nums text-stone-400">{s.walk.step}/{s.walk.total}</span>}
      </button>
    )}
    <aside id="tutor" data-chat-panel data-chat-mode={variant === "side" ? (fl ? "floating" : "docked") : undefined}
      style={fl ? { left: dock.x, top: dock.y, width: dock.w, height: dock.h } : variant === "side" ? { "--chat-w": `${width}px` } as React.CSSProperties : undefined}
      className={cn("flex flex-col bg-white",
        fl ? cn("fixed z-[55] rounded-2xl border border-stone-200 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.28)]", dock.min && "hidden", anim && "transition-[left,top] duration-300 ease-out")
          : variant === "side" ? "relative h-full w-[var(--chat-w)] shrink-0 border-l border-stone-200 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[360px] max-lg:shadow-2xl" : "relative h-full w-full")}>
      {fl && resize.map((k) => <div key={k} data-resize={k} onPointerDown={(e) => gesture(e, k)} className={cn("absolute z-40", rcls[k], coarse && (k.length === 2 ? "!size-7" : k === "n" || k === "s" ? "!h-4" : "!w-4"))} style={{ touchAction: "none" }} />)}
      {variant === "side" && !fl && (
        <div role="separator" aria-orientation="vertical" aria-label="Resize the tutor panel" id="chat-resize" onPointerDown={startResize} onDoubleClick={() => setWidth(CHAT_W)}
          title="Drag to resize, double-click to reset"
          className="group absolute inset-y-0 -left-1.5 z-30 w-3 cursor-col-resize max-lg:hidden">
          <span className="absolute inset-y-0 left-[5px] w-[2px] bg-transparent transition-colors group-hover:bg-indigo-300 group-active:bg-indigo-400" />
        </div>
      )}
      <div className={cn("flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 px-2", fl && "cursor-grab rounded-t-2xl active:cursor-grabbing")}
        data-chat-header onPointerDown={fl ? (e) => gesture(e, "move") : undefined} style={fl ? { touchAction: "none" } : undefined}>
        {history ? (
          <><Button size="icon-sm" onClick={() => setHistory(false)} aria-label="Back to the chat"><ChevronLeft /></Button><span className="font-medium">All chats</span></>
        ) : (
          <><Tip label="All chats"><Button size="icon-sm" id="chat-history" onClick={() => { setHistory(true); void loadChats(); }} aria-label="All chats"><History /></Button></Tip>
            <span className="min-w-0 truncate pl-1 font-medium" id="chat-title">{title}</span></>
        )}
        <div className="flex-1" />
        {!history && (s.tutor?.models?.length ?? 0) > 1 && <ModelPicker models={s.tutor!.models!} value={chatModel(s, id)} onChange={(m) => void setModel(m)} />}
        {v.config && !inCall && <Tip label="Voice call with the tutor"><Button size="icon-sm" id="voice-call" onClick={() => void call()} aria-label="Start a voice call"><Phone /></Button></Tip>}
        {fl
          ? <Tip label="New chat"><Button size="icon-sm" id="new-chat" aria-label="New chat" onClick={() => { void newChat(); setHistory(false); setTimeout(() => input.current?.focus(), 50); }}><SquarePen /></Button></Tip>
          : <Button size="sm" id="new-chat" onClick={() => { void newChat(); setHistory(false); setTimeout(() => input.current?.focus(), 50); }}><SquarePen />New chat</Button>}
        {variant === "side" && !fullscreen && (
          <Tip label={`${fl ? "Dock to the side" : "Float over the page"}  ${keyLabel("Alt+J")}`}>
            <Button size="icon-sm" id="chat-dock" aria-label={fl ? "Dock the tutor" : "Float the tutor"} onClick={toggleDock} className="text-stone-400">{fl ? <PanelRight /> : <PictureInPicture2 />}</Button>
          </Tip>
        )}
        {fl && <Tip label="Minimise"><Button size="icon-sm" id="chat-min" aria-label="Minimise the tutor" onClick={() => setChatMin(true)} className="text-stone-400"><Minus /></Button></Tip>}
        {variant === "side" && <Button size="icon-sm" onClick={close} aria-label="Close tutor"><X /></Button>}
      </div>
      {inCall && <CallBar chatTitle={v.chatId && v.chatId !== id ? (s.chats?.find((c) => c.id === v.chatId)?.title || "another chat") : null} onShowChat={() => { if (v.chatId) { void openChat(v.chatId); setHistory(false); } }} />}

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
    </>
  );
}

/** Move the floating card off the tutor's newest marks (the spot, highlight `hl`, page annotations, the walkthrough
 *  pill): to the nearest spot in the window that covers none; failing that, scroll the reader so they clear it. */
function avoidMarks(hl: string | undefined, slide: () => void) {
  const card = chatDock.get();
  const sel = ["[data-viewer] [data-spot]", "[data-viewer] [data-ann]", "[data-viewer] [data-margin-note]", "#walk-pill", hl ? `[data-hl="${CSS.escape(hl)}"]` : ""].filter(Boolean).join(", ");
  const els = [...document.querySelectorAll<HTMLElement>(sel)];
  const rects = els.map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
  const pad = 12, E = 16;
  const hits = (c: { x: number; y: number; w: number; h: number }) => rects.filter((r) => r.right + pad > c.x && r.left - pad < c.x + c.w && r.bottom + pad > c.y && r.top - pad < c.y + c.h);
  const covered = hits(card);
  if (!covered.length) return;
  const xs = [card.x, E, innerWidth - card.w - E, ...rects.flatMap((r) => [r.left - pad - card.w, r.right + pad])];
  const ys = [card.y, 56, innerHeight - card.h - E, ...rects.flatMap((r) => [r.top - pad - card.h, r.bottom + pad])];
  let best: { x: number; y: number; d: number } | null = null;
  for (const x0 of xs) for (const y0 of ys) {
    const x = Math.max(E / 2, Math.min(x0, innerWidth - card.w - E / 2)), y = Math.max(E / 2, Math.min(y0, innerHeight - card.h - E / 2));
    if (hits({ ...card, x, y }).length) continue;
    const dd = Math.hypot(x - card.x, y - card.y);
    if (!best || dd < best.d) best = { x, y, d: dd };
  }
  if (best) { slide(); setFloatRect({ ...card, x: best.x, y: best.y }, false); return; }
  // nowhere free: scroll the passage above the card (card low on screen) or below it
  const r = covered[0];
  const viewer = els.find((e) => e.getBoundingClientRect().top === r.top)?.closest<HTMLElement>("[data-viewer]");
  if (!viewer) return;
  const low = card.y + card.h / 2 > innerHeight / 2;
  viewer.scrollBy({ top: low ? r.bottom + pad - card.y : r.top - pad - (card.y + card.h), behavior: "smooth" });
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
  if (m.role === "user" && m.control) return <ControlDivider c={m.control} />;
  if (m.role === "user") return (
    <div className={cn("rounded-lg bg-stone-100/80 px-3.5 py-2.5 text-[14px] text-stone-800", m.steer === "queued" && "opacity-70")} data-role="user" data-steer={m.steer}>
      {m.quotes?.length ? <div className="mb-2 space-y-1.5">{m.quotes.map((q, i) => <QuoteCard key={i} q={q} onOpen={onQuote} />)}</div> : null}
      {m.voice && <Mic className="mr-1.5 inline size-3.5 -translate-y-px text-stone-400" data-voice aria-label="Said in a voice call" />}
      <span className="whitespace-pre-wrap">{m.text}</span>
      {m.steer === "queued" && <div className="mt-1 text-[11.5px] text-stone-400">Queued: the tutor reads it at its next step</div>}
    </div>
  );
  const w = m.walkthrough;
  const stepHead = w && w.active !== false; // every step message; not the one that ends the walkthrough
  return (
    <div data-role="assistant" className="chat-prose">
      {stepHead && (
        <div className="mb-1 flex items-center gap-2 text-[11.5px] text-stone-400" data-step={w.step}>
          <span className="font-medium uppercase tracking-wide">Step {w.step} of {w.total}</span>
          <span className="flex gap-1" aria-hidden>{Array.from({ length: Math.min(w.total, 20) }, (_, k) => <span key={k} className={cn("size-1.5 rounded-full", k + 1 === w.step ? "bg-violet-500" : k + 1 < w.step ? "bg-violet-200" : "bg-stone-200")} />)}</span>
        </div>
      )}
      {stepHead && w.title && <div className="font-semibold text-stone-900">{w.title}</div>}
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
          <button onClick={() => walkStep("exit")} className="text-[12.5px] text-stone-500 hover:text-stone-800">End walkthrough</button>
        </div>
      )}
    </div>
  );
}

/** A walkthrough step control press (contract 11): a thin divider, not a user bubble. */
function ControlDivider({ c }: { c: NonNullable<ChatMsg["control"]> }) {
  const to = c.to;
  const label = c.action === "exit" || to?.active === false ? "Walkthrough ended"
    : to ? `${c.action === "prev" ? "←" : "→"} Step ${to.step}${to.title ? ` · ${to.title}` : ""}`
    : c.action === "prev" ? "← Previous step" : "→ Next step";
  return (
    <div data-role="control" data-action={c.action} className="flex items-center gap-2 py-0.5 text-[12px] text-stone-500">
      <span className="h-px flex-1 bg-stone-200" />
      <span className="min-w-0 truncate">{label}</span>
      <span className="h-px flex-1 bg-stone-200" />
    </div>
  );
}

const CALL_TEXT ={ connecting: "Connecting…", listening: "Listening", thinking: "Thinking…", speaking: "Speaking" } as const;

/** While in a call: its state, the elapsed time, mute and hang up. `chatTitle` is set when the panel shows another chat. */
function CallBar({ chatTitle, onShowChat }: { chatTitle: string | null; onShowChat: () => void }) {
  const v = useStore(voice);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const secs = v.startedAt ? Math.max(0, Math.floor((now - v.startedAt) / 1000)) : 0;
  const elapsed = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const status = v.status in CALL_TEXT ? (v.status as keyof typeof CALL_TEXT) : "connecting";
  return (
    <div id="call-bar" data-call-status={status} className="flex shrink-0 items-center gap-2 border-b border-stone-200 bg-stone-50 px-3 py-1.5 text-[13px]">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full",
        status === "connecting" ? "animate-pulse bg-stone-400" : status === "speaking" ? "animate-pulse bg-indigo-500" : status === "thinking" ? "animate-pulse bg-violet-400" : "bg-emerald-500")} />
      <span className="min-w-0 truncate text-stone-700">
        <span id="call-status" className="font-medium">{CALL_TEXT[status]}</span>
        {chatTitle && <> · <button type="button" onClick={onShowChat} className="text-indigo-600 hover:underline" title="This call belongs to that chat: show it">in {trunc(chatTitle, 40)}</button></>}
      </span>
      {v.audioBlocked && <Button size="sm" variant="outline" onClick={resumeAudio}><Volume2 />Enable audio</Button>}
      <div className="flex-1" />
      {v.startedAt && <span className="shrink-0 tabular-nums text-stone-500" id="call-time">{elapsed}</span>}
      <Tip label={v.muted ? "Unmute" : "Mute"}>
        <Button size="icon-sm" id="call-mute" aria-pressed={v.muted} aria-label={v.muted ? "Unmute the microphone" : "Mute the microphone"} disabled={status === "connecting"}
          onClick={() => void setMuted(!v.muted)} className={cn(v.muted && "bg-amber-100 text-amber-800 hover:bg-amber-200 hover:text-amber-900")}>
          {v.muted ? <MicOff /> : <Mic />}
        </Button>
      </Tip>
      <Tip label="Hang up">
        <Button size="icon-sm" id="call-hangup" aria-label="Hang up" onClick={() => void hangUp()} className="bg-red-600 text-white hover:bg-red-700 hover:text-white"><PhoneOff /></Button>
      </Tip>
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
