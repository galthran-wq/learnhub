// The conversation with the tutor, written like a document rather than a messenger: no bubbles for the tutor, quote
// cards with page chips, a quote tray. ui-v4 header: ‹ Chats, the title, new chat, close (floating adds dock and
// minimise). The model chip and the voice button sit by the composer. In iPad portrait (or any
// window under 900 px) the docked tutor is a bottom sheet over the book. PC: the side panel; iPad shell: a panel route.
import { Fragment, useEffect, useRef, useState } from "react";
import { Quote as QuoteIcon, ArrowUp, AudioLines, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, History, MessageSquare, MessageSquarePlus, Mic, Minus, PanelRight, Pencil, PictureInPicture2, Square, SquarePen, Trash2, X } from "lucide-react";
import { addNote, addQuote, chat, chatModel, compact, contextSize, errorText, fmtTokens, isPageQuote, loadChats, newChat, openChat, removeQuote, send, setChatOpen, setModel, showChat, stop, takeRestore, viaProvider, walkStep, type ChatMsg, type ChatQuote, type Compaction, type ToolLine, type TutorModel } from "@/lib/chat";
import { coarse, device, shell } from "@/lib/host";
import { openTarget, openUrl } from "@/lib/open";
import { useProject } from "@/lib/project";
import { keyboard } from "@/lib/keyboard";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { bumpMarks, chatDock, FLOAT_MIN_H, FLOAT_MIN_W, setChatMin, setFloatRect, setFsChat, toggleDock, tutorMarks, ui } from "@/lib/ui";
import { commands, keyLabel, registerCommands, slashCommands } from "@/lib/commands";
import { cn, shortDate, trunc } from "@/lib/utils";
import { clearCallError, loadVoiceConfig, startCall, voice } from "@/lib/voice";
import { deleteWithUndo, renameChat } from "@/lib/manage";
import { shownTabs, useLayout } from "@/lib/workspace";
import { pageLabel } from "@/lib/labels";
import { blockMarkdown, installCopy, parseBlock } from "@/lib/pronounce";
import { PronounceCard } from "../Pronounce";
import { Button, Menu, prompt, Tip } from "../ui";
import { Quote } from "../reader/Side";
import { Markdown } from "./Markdown";
import { interleave, ToolGroup } from "./ToolCalls";
import { NbCardView } from "./NotebookCards";
import { CallDock } from "./VoiceOrb";
import { runSlash, SlashMenu, useSlashMenu } from "./SlashMenu";

// the side panel's width: dragged by its left edge, remembered, double-click resets
const CHAT_W = 380, CHAT_W_MIN = 320, CHAT_W_KEY = "lh.chatWidth";
const clampChatWidth = (w: number) => Math.round(Math.max(CHAT_W_MIN, Math.min(w, Math.max(CHAT_W_MIN, innerWidth * 0.6))));
const storedChatWidth = () => clampChatWidth(Number(localStorage.getItem(CHAT_W_KEY)) || CHAT_W);

/** A slim line while the live channel is down (spec 11 §Reconnecting): the tutor's turn runs on on the server, and
 *  the chat catches up when the socket is back. Shown only after a moment, so a quick reconnect doesn't flicker. */
function Reconnecting({ link }: { link: "open" | "connecting" | "closed" }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (link === "open") { setShown(false); return; }
    const t = setTimeout(() => setShown(true), 1200);
    return () => clearTimeout(t);
  }, [link]);
  if (!shown) return null;
  return (
    <div id="chat-reconnecting" role="status" className="flex shrink-0 items-center gap-2 border-b border-stone-200/70 bg-stone-50 px-5 py-1 text-meta text-stone-500">
      <span className="size-1.5 animate-pulse rounded-full bg-stone-400" />Reconnecting…
    </div>
  );
}

/** `floating` (spec 12): a card over the content instead of the docked side panel (always so in full screen). */
export function ChatPanel({ project, variant = "side", floating = false }: { project: string; variant?: "side" | "panel"; floating?: boolean }) {
  const d = useProject();
  const fl = variant === "side" && floating;
  const dock = useStore(chatDock);
  // the floating card stays above the iPad's keyboard or shortcut bar (shrinks, then moves up; not remembered)
  const kb = useStore(keyboard, (k) => k);
  const room = innerHeight - kb - 8;
  const fh = kb ? Math.max(160, Math.min(dock.h, room - 8)) : dock.h;
  const fy = kb ? Math.max(8, Math.min(dock.y, room - fh)) : dock.y;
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
  const comps = (id && s.compactions[id]) || [];
  const title = (id && s.chats?.find((c) => c.id === id)?.title) || "New chat";
  const v = useStore(voice);
  const layout = useLayout();
  const readerShown = variant === "side" && shownTabs(layout).some((t) => t.view.kind === "source"); // the step pill is there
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
  // follow new text only while the reader is at the bottom; scrolling up stops it, "Latest" or sending resumes it
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const toBottom = (smooth = false) => { const el = list.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" }); };
  const onListScroll = () => {
    const el = list.current; if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    stick.current = atBottom; setAway(!atBottom);
  };
  const lastRole = msgs[msgs.length - 1]?.role;
  useEffect(() => { stick.current = true; setAway(false); toBottom(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (lastRole === "user") { stick.current = true; setAway(false); toBottom(true); } }, [msgs.length, queued.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stick.current) toBottom(); }, [msgs.length, queued.length, turn?.text, turn?.tools.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (s.tray.length) input.current?.focus(); }, [s.tray.length]);
  // unread steers of a stopped turn come back into the composer
  useEffect(() => { const r = takeRestore(); if (r) setText((t) => [r, t].filter(Boolean).join("\n\n")); }, [s.restore]);

  // the composer text, set from code (slash commands): the textarea follows its height
  const setComposer = (t: string) => {
    setText(t);
    requestAnimationFrame(() => { const el = input.current; if (el) { el.style.height = "auto"; if (t) el.style.height = el.scrollHeight + "px"; el.focus(); } });
  };
  // where the caret goes once a command's text is in the composer (/pronunciation: the block's text line)
  const caretAt = useRef<number | null>(null);
  useEffect(() => {
    const at = caretAt.current, el = input.current;
    if (at === null || !el || el.value !== text) return;
    caretAt.current = null;
    el.setSelectionRange(at, at);
  }, [text]);
  const slash = useSlashMenu(text, setComposer);
  const submit = async () => {
    if (text.trimStart().startsWith("/") && (await runSlash(text, setComposer))) return;
    const t = text.trim() || (s.tray.length ? "Explain this." : "");
    if (!t) return;
    void send(t);
    setText("");
    if (input.current) input.current.style.height = "auto";
  };
  // the tutor's own commands: in the composer's slash menu and the ⌘K palette (lib/commands.ts)
  const callRef = useRef(call); callRef.current = call;
  useEffect(() => registerCommands([
    { id: "tutor.compact", group: "Tutor", title: "Compact the chat's context", keywords: "summarize summary context tokens shorten",
      slash: { name: "compact", args: "[instructions]", run: (a) => compact(a) }, when: () => !!chat.get().activeId, run: () => compact() },
    { id: "tutor.voice", group: "Tutor", title: "Start a voice call", keywords: "talk speak call", keys: "Alt+V", slash: { name: "voice" },
      when: () => !!voice.get().config && (voice.get().status === "idle" || voice.get().status === "error"), run: () => { void callRef.current(); } },
    { id: "tutor.pronunciation", group: "Tutor", title: "Insert a pronunciation player", keywords: "pronounce say speak audio listen", palette: false,
      slash: { name: "pronunciation", args: "[text]", run: (a) => {
        // the block goes into the message; the caret waits on its first line for the text
        caretAt.current = "```pronounce\n".length + a.length;
        setComposer(blockMarkdown(`${a}\nlang: `));
      } } },
    { id: "tutor.help", group: "Tutor", title: "List the commands", palette: false, slash: { name: "help" },
      run: () => addNote("Commands: type them at the start of a message.\n" + slashCommands(commands.get()).map((c) => `/${c.slash!.name}${c.slash!.args ? ` ${c.slash!.args}` : ""}: ${c.title}`).join("\n")) },
  ]), []);
  const onLink = (href: string) => { openUrl(href); if (href.includes("q=")) bumpMarks(); };
  const openQuote = (q: ChatQuote) => {
    if (q.from === "tutor") { document.querySelector(`[data-msg-id="${q.message_id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }); return; }
    if (isPageQuote(q)) { openTarget({ kind: "source", source: q.source, page: q.page }); return; }
    openTarget({ kind: "source", source: q.source, page: q.page, quote: q.quote }); bumpMarks();
  };
  // selecting text in a tutor answer offers "Quote": it goes to the tray like a book passage
  const [pick, setPick] = useState<{ x: number; y: number; quote: string; message_id?: string } | null>(null);
  useEffect(() => {
    const onSel = () => {
      const sel = document.getSelection();
      const el = list.current;
      if (!sel || sel.isCollapsed || !el || !sel.rangeCount) { setPick(null); return; }
      const r = sel.getRangeAt(0);
      const node = r.commonAncestorContainer instanceof Element ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
      const msg = node?.closest<HTMLElement>('[data-role="assistant"]');
      const quote = sel.toString().trim();
      if (!msg || !el.contains(msg) || !quote) { setPick(null); return; }
      const box = r.getBoundingClientRect(), host = el.getBoundingClientRect();
      setPick({ x: Math.min(Math.max(box.left + box.width / 2 - host.left, 40), host.width - 40), y: box.top - host.top + el.scrollTop, quote, message_id: msg.dataset.msgId });
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);
  const quotePick = () => {
    if (!pick) return;
    addQuote({ source: "", page: 0, quote: pick.quote.slice(0, 4000), from: "tutor", message_id: pick.message_id });
    document.getSelection()?.removeAllRanges(); setPick(null); input.current?.focus();
  };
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
  // narrow windows (iPad portrait): a bottom sheet with a grabber; drag it to resize, down to close
  const [sheet, setSheet] = useState(() => innerWidth < 900);
  useEffect(() => { const r = () => setSheet(innerWidth < 900); addEventListener("resize", r); return () => removeEventListener("resize", r); }, []);
  const asSheet = variant === "side" && !fl && sheet;
  const [sheetH, setSheetH] = useState(() => Math.round(innerHeight * 0.48));
  const dragSheet = (e: React.PointerEvent) => {
    e.preventDefault();
    const y0 = e.clientY, h0 = sheetH;
    const move = (ev: PointerEvent) => setSheetH(Math.max(160, Math.min(innerHeight - 80, h0 - (ev.clientY - y0))));
    const up = (ev: PointerEvent) => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); if (h0 - (ev.clientY - y0) < 140) close(); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const chatMenu = (c: { id: string; title: string }) => [
    { label: "Rename", icon: <Pencil />, id: "rename-chat", onSelect: async () => { const t = await prompt({ title: "Rename chat", value: c.title }); if (t && t !== c.title) { try { await renameChat(project, c.id, t); await loadChats(); } catch (e) { toast(`Could not rename: ${(e as Error).message}`); } } } },
    "-" as const,
    { label: "Delete", icon: <Trash2 />, danger: true, id: "delete-chat", onSelect: () => void deleteWithUndo(project, [`chats/${c.id}.jsonl`], c.title || "Untitled chat", () => { if (chat.get().activeId === c.id) void newChat(); void loadChats(); }) },
  ];
  const startNew = () => { void newChat(); setHistory(false); setTimeout(() => input.current?.focus(), 50); };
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
        className="card-in fixed z-[55] flex items-center gap-2 rounded-full border border-stone-200 bg-white py-2 pl-3 pr-3.5 text-ui font-medium text-stone-800 shadow-lg hover:bg-stone-50"
        style={{ left: dock.x + dock.w, top: dock.y, transform: "translateX(-100%)" }}>
        <MessageSquare className="size-4 text-stone-500" />Tutor
        {busy && <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-label="Answering" />}
        {s.walk && <span className="tabular-nums text-stone-500">{s.walk.step}/{s.walk.total}</span>}
      </button>
    )}
    <aside id="tutor" data-chat-panel data-chat-mode={variant === "side" ? (fl ? "floating" : "docked") : undefined}
      data-sheet={asSheet ? "" : undefined}
      style={fl ? { left: dock.x, top: fy, width: dock.w, height: fh } : asSheet ? { height: Math.min(sheetH, innerHeight - kb - 40), bottom: kb } : variant === "side" ? { "--chat-w": `${width}px` } as React.CSSProperties : undefined}
      className={cn("flex flex-col bg-white",
        fl ? cn("fixed z-[55] rounded-2xl shadow-[var(--sh-lg)]", dock.min && "hidden", anim && "transition-[left,top] duration-300 ease-out")
          : asSheet ? "card-in absolute inset-x-0 bottom-0 z-40 rounded-t-[18px] shadow-[0_-12px_40px_-8px_rgba(28,25,23,.25)]"
          : variant === "side" ? "relative h-full w-[var(--chat-w)] shrink-0 border-l border-stone-200" : "relative h-full w-full")}>
      {asSheet && <div role="separator" aria-label="Resize the tutor" data-sheet-grabber onPointerDown={dragSheet} className="flex h-5 shrink-0 cursor-ns-resize items-center justify-center" style={{ touchAction: "none" }}><span className="h-1 w-10 rounded-full bg-stone-300" /></div>}
      {fl && resize.map((k) => <div key={k} data-resize={k} onPointerDown={(e) => gesture(e, k)} className={cn("absolute z-40", rcls[k], coarse && (k.length === 2 ? "!size-7" : k === "n" || k === "s" ? "!h-4" : "!w-4"))} style={{ touchAction: "none" }} />)}
      {variant === "side" && !fl && !asSheet && (
        <div role="separator" aria-orientation="vertical" aria-label="Resize the tutor panel" id="chat-resize" onPointerDown={startResize} onDoubleClick={() => setWidth(CHAT_W)}
          title="Drag to resize, double-click to reset"
          className="group absolute inset-y-0 -left-1.5 z-30 w-3 cursor-col-resize max-lg:hidden">
          <span className="absolute inset-y-0 left-[5px] w-[2px] bg-transparent transition-colors group-hover:bg-accent-line group-active:bg-accent-line" />
        </div>
      )}
      <div className={cn("flex shrink-0 items-center gap-0.5 border-b border-stone-200 px-2", coarse ? "h-14" : "h-12", fl && "cursor-grab rounded-t-2xl active:cursor-grabbing")}
        data-chat-header onPointerDown={fl ? (e) => gesture(e, "move") : undefined} style={fl ? { touchAction: "none" } : undefined}>
        {history ? (
          <><Button size="sm" onClick={() => setHistory(false)} aria-label="Back to the chat" className="px-1.5 text-stone-700"><ChevronLeft />Chat</Button><span className="pl-1 font-semibold text-stone-900">All chats</span></>
        ) : (
          <><Tip label="All chats"><Button size="sm" id="chat-history" onClick={() => { setHistory(true); void loadChats(); }} aria-label="All chats" className="shrink-0 px-1.5 font-normal text-stone-700"><ChevronLeft />Chats</Button></Tip>
            <span className="min-w-0 truncate pl-1.5 font-semibold text-stone-900" id="chat-title">{title}</span></>
        )}
        <div className="flex-1" />
        <Tip label="New chat"><Button size="icon-sm" id="new-chat" aria-label="New chat" onClick={startNew} className="shrink-0"><MessageSquarePlus /></Button></Tip>
        {variant === "side" && !fullscreen && !asSheet && fl && (
          <Tip label="Dock to the side" keys="Alt+J">
            <Button size="icon-sm" id="chat-dock" aria-label="Dock the tutor" onClick={toggleDock} className="shrink-0 text-stone-500"><PanelRight /></Button>
          </Tip>
        )}
        {variant === "side" && !fullscreen && !asSheet && !fl && (
          <Tip label="Float over the page" keys="Alt+J">
            <Button size="icon-sm" id="chat-dock" aria-label="Float the tutor" onClick={toggleDock} className="shrink-0 text-stone-500 max-xl:hidden"><PictureInPicture2 /></Button>
          </Tip>
        )}
        {fl && <Tip label="Minimise"><Button size="icon-sm" id="chat-min" aria-label="Minimise the tutor" onClick={() => setChatMin(true)} className="shrink-0 text-stone-500"><Minus /></Button></Tip>}
        {variant === "side" && <Tip label="Close" keys="T"><Button size="icon-sm" onClick={close} aria-label="Close tutor" className="shrink-0"><X /></Button></Tip>}
      </div>
      <Reconnecting link={s.link} />

      {history ? (
        <div className="min-h-0 flex-1 overflow-auto p-2" id="chat-list">
          {(s.chats ?? []).map((c) => (
            <div key={c.id} className={cn("group flex items-center rounded-lg hover:bg-stone-50", c.id === id && "bg-stone-100 hover:bg-stone-100")}>
              <button data-chat={c.id} onClick={() => { void openChat(c.id); setHistory(false); }} className="flex min-w-0 flex-1 items-baseline gap-3 py-2.5 pl-3 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium text-stone-900">{c.title || "Untitled chat"}</span>
                  {c.source && <span className="block truncate text-meta text-stone-500">{srcTitle(c.source) ?? c.source}</span>}
                </span>
                {c.updated && <span className="shrink-0 text-meta tabular-nums text-stone-500">{shortDate(Date.parse(c.updated))}</span>}
              </button>
              <Menu align="end" width={200} label={`${c.title}: more`} items={chatMenu(c)} trigger={
                <button aria-label="More" data-chat-more={c.id} className={cn("mx-1 grid shrink-0 place-items-center rounded-md text-stone-500 hover:bg-stone-900/5 hover:text-stone-900 data-[state=open]:opacity-100", coarse ? "size-11" : "size-7 opacity-0 focus-visible:opacity-100 group-hover:opacity-100")}><Ellipsis className="size-4" /></button>
              } />
            </div>
          ))}
          {s.chats?.length === 0 && <div className="px-3 py-4 text-ui text-stone-500">No chats yet.</div>}
        </div>
      ) : (
        <div ref={list} id="chat" onScroll={onListScroll} className="relative min-h-0 flex-1 overflow-auto px-5 py-5 text-body leading-[1.65] text-stone-800">
          {s.tutor && !s.tutor.configured && <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-ui leading-snug text-amber-900" id="tutor-not-configured">The tutor is not configured yet. Add <code className="rounded bg-amber-100 px-1">OPENROUTER_API_KEY</code> to the server's environment and restart it.</p>}
          {msgs.length === 0 && !turn && (
            <div className="text-ui text-stone-500">
              Ask about what you're reading. Select a passage in the book and choose <b>Ask tutor</b> to attach it, or ask the tutor to walk you through a section.
            </div>
          )}
          <div className="space-y-5">
            {msgs.map((m) => <Fragment key={m.id}>
              <Item m={m} title={srcTitle} onLink={onLink} onQuote={openQuote} current={m === lastAssistant && s.walk?.chatId === id && !readerShown} last={m === msgs[msgs.length - 1]} busy={!!turn} />
              {comps.filter((c) => c.upto === m.id).map((c) => <CompactDivider key={c.upto + c.at} c={c} />)}
            </Fragment>)}
            {comps.filter((c) => !msgs.some((m) => m.id === c.upto)).map((c) => <CompactDivider key={c.upto + c.at} c={c} />)}
            {id && s.compacting[id] && (
              <div data-compacting={s.compacting[id]} className="flex items-center gap-2 py-0.5 text-meta text-stone-500">
                <span className="h-px flex-1 bg-stone-200" /><span className="animate-pulse">{s.compacting[id] === "queued" ? "Compacting after this answer…" : "Compacting context…"}</span><span className="h-px flex-1 bg-stone-200" />
              </div>
            )}
            {turn && (
              <div data-role="assistant" data-streaming className="chat-prose">
                <Flow text={turn.text} tools={turn.tools} onLink={onLink} title={srcTitle} />
                {!turn.text.trim() && !turn.tools.some((t) => t.status === "started") && <div className="text-ui text-stone-500">Thinking…</div>}
              </div>
            )}
            {inCall && v.pending && (v.chatId === id || !v.chatId) && (
              <div data-role="user" data-pending className="rounded-lg bg-stone-100/60 px-3.5 py-2.5 text-ui text-stone-500"><Mic className="mr-1.5 inline size-3.5 -translate-y-px text-stone-500" data-voice aria-label="Said in a voice call" />{v.pending}</div>
            )}
            {queued.map((m) => <Item key={m.id} m={m} title={srcTitle} onLink={onLink} onQuote={openQuote} current={false} last={false} busy />)}
          </div>
          {pick && (
            <button type="button" id="chat-quote" onMouseDown={(e) => e.preventDefault()} onClick={quotePick}
              style={{ left: pick.x, top: Math.max(pick.y - 38, 4) }}
              className="absolute z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border border-stone-200 bg-white px-3 py-1 text-meta font-medium text-stone-800 shadow-[var(--sh-sm)] hover:bg-stone-50 [@media(pointer:coarse)]:py-2">
              <QuoteIcon className="size-3.5 text-accent" aria-hidden /> Quote
            </button>
          )}
          {away && (
            <button type="button" id="chat-latest" onClick={() => { stick.current = true; setAway(false); toBottom(true); }}
              className="sticky bottom-1 left-full z-10 mt-2 flex items-center gap-1 rounded-full border border-stone-200 bg-white/95 px-3 py-1.5 text-meta text-stone-700 shadow-sm hover:bg-stone-50 [@media(pointer:coarse)]:py-2.5">
              <ChevronDown className="size-3.5" aria-hidden /> Latest
            </button>
          )}
        </div>
      )}

      {inCall ? <CallDock otherChat={v.chatId && v.chatId !== id ? (s.chats?.find((c) => c.id === v.chatId)?.title || "another chat") : null} onShowChat={() => { if (v.chatId) { void openChat(v.chatId); setHistory(false); } }} /> : (
      <form className="relative p-2.5 pt-1" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <SlashMenu menu={slash} />
        {s.tray.length > 0 && (
          <div className="mb-2 space-y-1.5" id="quote-tray">
            <div className="text-meta text-stone-500">Asking about {s.tray.length > 1 ? `${s.tray.length} passages` : isPageQuote(s.tray[0]) ? "this page" : "this passage"}. Select more text and choose "Add to question".</div>
            {s.tray.map((q, i) => <QuoteCard key={i} q={q} onOpen={openQuote} onRemove={() => removeQuote(i)} />)}
          </div>
        )}
        <div className="rounded-[14px] border border-stone-300 bg-white focus-within:border-stone-400 focus-within:shadow-[0_0_0_3px_var(--accent-soft)]">
          <textarea ref={input} id="tutor-input" rows={1} value={text} aria-label="Message the tutor"
            onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }}
            onKeyDown={(e) => { e.stopPropagation(); if (slash.onKey(e)) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); } }}
            aria-autocomplete="list" aria-expanded={slash.open} aria-controls={slash.open ? "chat-slash-menu" : undefined}
            placeholder={turn ? "Add to your question…" : s.tray.length ? "What do you want to know?" : "Ask the tutor"}
            className={cn("block max-h-36 min-h-10 w-full resize-none rounded-[14px] bg-transparent px-3 pb-1 pt-2.5 text-body leading-6 outline-none placeholder:text-stone-500")} />
          <div className="flex items-center gap-1 px-1.5 pb-1.5" data-composer-footer>
            {(s.tutor?.models?.length ?? 0) > 1 && <ModelPicker models={s.tutor!.models!} value={chatModel(s, id)} onChange={(m) => void setModel(m)} context={contextSize(s, id)} />}
            <div className="flex-1" />
            {/* the voice slot (voice v2 puts its mic here) */}
            {turn && <Tip label="Stop"><Button type="button" size="icon-sm" variant="outline" aria-label="Stop" id="chat-stop" onClick={() => void stop()} className="rounded-full"><Square className="!size-3 fill-current" /></Button></Tip>}
            {/* the voice slot: an empty composer shows the voice button where send would be (typing brings send back);
                while the tutor answers, sending adds to the question: the turn reads it at its next step */}
            {v.config && !inCall && !text.trim() && !s.tray.length
              ? <div data-voice-slot className="contents"><Tip label="Talk with the tutor" keys="Alt+V"><Button type="button" size="icon-sm" variant="outline" id="voice-call" onClick={() => void call()} aria-label="Start a voice call" className="rounded-full"><AudioLines /></Button></Tip></div>
              : (!turn || text.trim()) && <Button type="submit" size="icon-sm" variant={text.trim() || s.tray.length ? "default" : "subtle"} aria-label={turn ? "Add to your question" : "Send"} id="chat-send" className="rounded-full"><ArrowUp /></Button>}
          </div>
        </div>
      </form>)}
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
  const d = useProject();
  const nbTitle = (path: string) => d.notebooks?.find((n) => n.path === path)?.title;
  return <>{interleave(text, tools).map((seg, i) => seg.kind === "text"
    ? <Markdown key={i} text={seg.text} onLink={onLink} />
    : seg.kind === "card" ? <NbCardView key={i} card={seg.card} title={nbTitle} />
      : <ToolGroup key={i} calls={seg.calls} title={title} />)}</>;
}

function Item({ m, title, onLink, onQuote, current, last, busy }: { m: ChatMsg; title: (source: string) => string | undefined; onLink: (h: string) => void; onQuote: (q: ChatQuote) => void; current: boolean; last: boolean; busy: boolean }) {
  if (m.role === "system") return <div data-role="system" className={cn("whitespace-pre-line text-meta", m.error ? "text-red-600" : "text-stone-500")}>{m.text}</div>;
  if (m.role === "tool") return <div data-role="action" className="text-meta text-stone-500">{m.text}</div>;
  if (m.role === "user" && m.control) return <ControlDivider c={m.control} />;
  if (m.role === "user") return (
    <div className={cn("rounded-lg bg-stone-100/80 px-3.5 py-2.5 text-ui text-stone-800", m.steer === "queued" && "opacity-70")} data-role="user" data-steer={m.steer}>
      {m.quotes?.length ? <div className="mb-2 space-y-1.5">{m.quotes.map((q, i) => <QuoteCard key={i} q={q} onOpen={onQuote} />)}</div> : null}
      {m.voice && <Mic className="mr-1.5 inline size-3.5 -translate-y-px text-stone-500" data-voice aria-label="Said in a voice call" />}
      <UserText text={m.text} />
      {m.steer === "queued" && <div className="mt-1 text-meta text-stone-500">Queued: the tutor reads it at its next step</div>}
    </div>
  );
  const w = m.walkthrough;
  const stepHead = w && w.active !== false; // every step message; not the one that ends the walkthrough
  return (
    <div data-role="assistant" data-msg-id={m.id} className="chat-prose">
      {stepHead && (
        <div className="mb-1 flex items-center gap-2 text-meta text-stone-500" data-step={w.step}>
          <span className="font-medium uppercase tracking-wide">Step {w.step} of {w.total}</span>
          <span className="flex gap-1" aria-hidden>{Array.from({ length: Math.min(w.total, 20) }, (_, k) => <span key={k} className={cn("size-1.5 rounded-full", k + 1 === w.step ? "bg-accent" : k + 1 < w.step ? "bg-accent-line" : "bg-stone-200")} />)}</span>
        </div>
      )}
      {stepHead && w.title && <div className="font-semibold text-stone-900">{w.title}</div>}
      {(m.text || m.tools?.length) ? <Flow text={m.text} tools={m.tools} onLink={onLink} title={title} /> : null}
      {m.stopped && <div className="mt-1 text-meta text-stone-500">Stopped.</div>}
      {m.error && <div className="mt-1 text-meta text-red-600" data-chat-error={m.error.code}>{errorText(m.error)}</div>}
      {m.quotes?.length ? <div className="mt-2 space-y-1.5">{m.quotes.map((q, i) => <QuoteCard key={i} q={q} onOpen={onQuote} />)}</div> : null}
      {last && !busy && m.suggestions?.length ? (
        <div className="mt-3 flex flex-wrap gap-1.5" data-suggestions>
          {m.suggestions.map((t) => <button key={t} data-say={t} onClick={() => void send(t)} className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-meta text-stone-700 hover:border-stone-300 hover:bg-stone-50">{t}</button>)}
        </div>
      ) : null}
      {current && w && w.active !== false && (
        <div className="mt-3 flex items-center gap-2" id="step-controls">
          <button disabled={w.step <= 1 || busy} onClick={() => walkStep("prev")} className="flex h-8 items-center gap-1 rounded-md border border-stone-200 px-2.5 text-ui text-stone-700 hover:bg-stone-50 disabled:opacity-40"><ChevronLeft className="size-4" />Back</button>
          <button disabled={busy} onClick={() => walkStep("next")} className="flex h-8 items-center gap-1 rounded-md bg-stone-900 px-3 text-ui font-medium text-white hover:bg-stone-800 disabled:opacity-40">{w.step >= w.total ? "Finish" : "Next"}<ChevronRight className="size-4" /></button>
          <div className="flex-1" />
          <button onClick={() => walkStep("exit")} className="text-meta text-stone-500 hover:text-stone-800">End walkthrough</button>
        </div>
      )}
    </div>
  );
}

/** The learner's text as typed; a ```pronounce block in it (the composer's /pronunciation) is a player. */
function UserText({ text }: { text: string }) {
  const parts = text.split(/(```pronounce\n[\s\S]*?\n```)/);
  if (parts.length === 1) return <span className="whitespace-pre-wrap">{text}</span>;
  installCopy();
  return <>{parts.map((p, i) => {
    const m = /^```pronounce\n([\s\S]*?)\n```$/.exec(p);
    if (m) return <div key={i} data-pronounce-src={m[1]}><PronounceCard block={parseBlock(m[1])} /></div>;
    return p.trim() ? <span key={i} className="whitespace-pre-wrap">{p.replace(/^\n+|\n+$/g, "")}</span> : null;
  })}</>;
}

/** A walkthrough step control press (contract 11): a thin divider, not a user bubble. */
function ControlDivider({ c }: { c: NonNullable<ChatMsg["control"]> }) {
  const to = c.to;
  const label = c.action === "exit" || to?.active === false ? "Walkthrough ended"
    : to ? `${c.action === "prev" ? "←" : "→"} Step ${to.step}${to.title ? ` · ${to.title}` : ""}`
    : c.action === "prev" ? "← Previous step" : "→ Next step";
  return (
    <div data-role="control" data-action={c.action} className="flex items-center gap-2 py-0.5 text-meta text-stone-500">
      <span className="h-px flex-1 bg-stone-200" />
      <span className="min-w-0 truncate">{label}</span>
      <span className="h-px flex-1 bg-stone-200" />
    </div>
  );
}

/** Where the chat's context was compacted (contract 11 §Compaction): a thin divider; tap to read the summary. */
function CompactDivider({ c }: { c: Compaction }) {
  const [open, setOpen] = useState(false);
  const sizes = c.tokens_before != null && c.tokens_after != null ? ` · ~${fmtTokens(c.tokens_before)} tokens → ${fmtTokens(c.tokens_after)}` : "";
  return (
    <div data-role="compaction" data-kind={c.kind}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={cn("flex w-full items-center gap-2 text-meta text-stone-500 hover:text-stone-700", coarse ? "min-h-11" : "py-0.5")}>
        <span className="h-px flex-1 bg-stone-200" />
        <span className="min-w-0 truncate">{c.kind === "auto" ? "Context compacted automatically" : "Context compacted"}{sizes}</span>
        <ChevronDown className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")} />
        <span className="h-px flex-1 bg-stone-200" />
      </button>
      {open && (
        <div data-compaction-summary className="mt-1.5 rounded-lg border border-stone-200 bg-stone-50/60 px-3 py-2 text-ui leading-snug text-stone-700">
          {c.instructions && <div className="mb-1 text-meta text-stone-500">Asked to: {c.instructions}</div>}
          <Markdown text={c.text} onLink={openUrl} />
        </div>
      )}
    </div>
  );
}

/** The tutor model of this chat (contract 11 §Models). */
function ModelPicker({ models, value, onChange, context }: { models: TutorModel[]; value?: string; onChange: (id: string) => void; context?: { tokens: number; compacted: boolean } | null }) {
  const price = (m: TutorModel) => (viaProvider(m) ? ` · ${viaProvider(m)}` : "") + (m.price_in != null && m.price_out != null ? ` · $${fmtPrice(m.price_in)} / $${fmtPrice(m.price_out)} per M tokens` : "");
  const cur = models.find((m) => m.id === value);
  // a compact label over an invisible native select: the system picker (also on the iPad) lists names and prices
  return (
    <label title={cur ? `Tutor model for this chat: ${cur.id}${price(cur)}` : "Tutor model for this chat"}
      className={cn("relative flex h-7 min-w-0 max-w-[12rem] shrink cursor-pointer items-center gap-0.5 rounded-md px-1.5 text-meta text-stone-600 hover:bg-stone-100 focus-within:ring-2 focus-within:ring-accent-line", coarse && "h-10 text-ui")}>
      <span className="truncate" id="chat-model-name">{cur?.name ?? value ?? "Model"}</span>
      <ChevronDown className="size-3.5 shrink-0 text-stone-500" />
      <select id="chat-model" aria-label="Tutor model" value={cur ? value : ""} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
        {!cur && <option value="" disabled>{value ?? "Model"}</option>}
        {context && <option value="__context" disabled data-context={context.tokens}>{`Context: ${context.compacted ? "~" : ""}${fmtTokens(context.tokens)} tokens${context.compacted ? " after compacting" : ""} · /compact to shrink`}</option>}
        {models.map((m) => <option key={m.id} value={m.id}>{m.name}{price(m)}</option>)}
      </select>
    </label>
  );
}
const fmtPrice = (n: number) => (n >= 1 ? n.toFixed(2) : n.toFixed(n >= 0.1 ? 2 : 3)).replace(/0+$/, "").replace(/\.$/, "");

/** A passage from the book: a small card with its page; tap to see it in the book. */
export function QuoteCard({ q, onOpen, onRemove }: { q: ChatQuote; onOpen: (q: ChatQuote) => void; onRemove?: () => void }) {
  return (
    <div data-quote-card className="group flex items-start gap-2 rounded-lg bg-white px-2 py-2 text-ui leading-snug shadow-[var(--sh-sm)]">
      <button type="button" onClick={() => onOpen(q)} className="min-w-0 flex-1 text-left">
        <Quote className="line-clamp-3">{trunc(q.quote, 220)}</Quote>
        <span className="mt-1 block pl-3 text-meta font-medium text-accent-strong">{q.from === "tutor" ? "From the tutor's answer" : isPageQuote(q) ? `The whole page: p. ${pageLabel(q.source, q.page)}` : `p. ${pageLabel(q.source, q.page)}`}</span>
      </button>
      {onRemove && <button type="button" aria-label="Remove quote" onClick={onRemove} className="rounded p-0.5 text-stone-500 hover:bg-stone-100 hover:text-stone-700"><X className="size-3.5" /></button>}
    </div>
  );
}
