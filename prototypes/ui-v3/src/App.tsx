import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Bookmark, ChevronLeft, ChevronRight, Folder as FolderIcon, Home as HomeIcon, Maximize2, MessageSquare, Minimize2, Sparkles, StickyNote, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip, TooltipProvider } from "@/components/ui/tooltip";
import { Home } from "@/components/Home";
import { Reader, type Chapter, type NewNoteAt, type ReaderHandle, type Spot } from "@/components/Reader";
import { NoteView } from "@/components/NoteView";
import { Help } from "@/components/Help";
import { flatFolders, folderLabel, MoveMenu } from "@/components/Folders";
import { bridge, samplePlot, STACK_SVG } from "@/lib/bridge";
import { flatMaps, mapTitle } from "@/lib/maps";
import { Switcher, type SwitchItem } from "@/components/Switcher";
import { Ref, Tutor } from "@/components/Tutor";
import { loadBook, type Book } from "@/lib/pdf";
import { cn, trunc, uid } from "@/lib/utils";
import { STEPS } from "@/walkthrough";
import type { Ann, AnnSpec, Chat, ChatItem, Folder, Highlight, Note, Place, Quote } from "@/types";

const MapView = lazy(() => import("@/components/MapView"));
const BOOK_URL = new URL("../../books/thinkpython2.pdf", document.baseURI).href;
const BOOK = "tp2";
const START = 61;
const DAY = 86400000;
const BASE_CASE = "The bottom of the stack, where n=0, is called the base case";
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cite = (page: number, quote: string) => `<span data-cite data-page="${page}" data-q="${esc(quote)}">p. ${page}</span>`;
const quoteBlock = (page: number, quote: string) => `<blockquote><p>${esc(quote)} ${cite(page, quote)}</p></blockquote>`;
const frames = (k = 2) => new Promise(r => setTimeout(r, 60 * k));

type Walk = { i: number; chat: string; originTop: number; originPage: number };
type Ret = { label: string; run: () => void; sticky?: boolean } | null;

// ---------- seed data ----------
const FOLDERS: Folder[] = [
  { id: "f-tp", name: "Think Python", parent: null },
  { id: "f-rec", name: "Recursion", parent: "f-tp" },
];
const COUNT_Q = "As another example, we can write a function that prints a string n times.";
const FIG_Q = "Figure 5.1: Stack diagram.";
// a hand-drawn ring and a short arrow, in note coordinates (the ink layer of "Stack diagram, my version")
const P = (x: number, y: number): [number, number, number] => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, 0.55];
const ring = (cx: number, cy: number, rx: number, ry: number) => Array.from({ length: 64 }, (_, i) => { const t = -0.4 + (i / 63) * (Math.PI * 2 + 0.5); return P(cx + rx * Math.cos(t) + Math.sin(i * 0.7) * 1.5, cy + ry * Math.sin(t) - 3 * Math.cos(t) + Math.sin(i) * 0.8); });
const SEED_INK = [
  { id: "ink-ring", pts: ring(638, 289, 134, 31) },
  { id: "ink-arrow", pts: [P(541, 318), P(536, 330), P(532, 343), P(530, 356), P(529, 368)] },
  { id: "ink-head", pts: [P(521, 358), P(529, 369), P(536, 357)] },
];
const seedNotes = (): Note[] => [
  { id: "n-ch4", title: "Chapter 4 summary", folder: "f-tp", author: "tutor", created: Date.now() - 9 * DAY, anchor: { book: BOOK, page: 55, y: 0.1 },
    html: `<div data-tutor><p>The turtle chapter is about <strong>interface design</strong>: encapsulate, generalise, then refactor ${cite(57, "Sometimes refactoring is a sign that you have learned something.")}.</p><p>Keep docstrings short: say what a function does, not how.</p></div>` },
  { id: "n-ch5-intro", title: "Before you start chapter 5", folder: "f-tp", author: "tutor", created: Date.now() - 2 * DAY, anchor: { book: BOOK, page: 61, y: 0.17 },
    html: `<div data-tutor><p>§5.1–5.7 (floor division, booleans, if/elif/else) should be quick for you. Floor division rounds down: <span data-type="inline-math" data-latex="\\lfloor 7/2 \\rfloor = 3"></span>.</p><p>The new idea is <strong>recursion</strong> in §5.8 ${cite(65, "It is legal for one function to call another")}: slow down there and do the stack diagram by hand.</p></div>` },
  // from the old chapter 5 notebook: the working-out, and the sketch next to the book's figure
  { id: "n-count", title: "Counting the calls in print_n", folder: "f-rec", author: "you", created: Date.now() - DAY, anchor: { book: BOOK, page: 65, y: 0.86, quote: COUNT_Q },
    html: quoteBlock(65, COUNT_Q)
      + `<p>Each call does one line of work and hands <span data-type="inline-math" data-latex="n-1"></span> to the next call, so</p>`
      + `<div data-type="block-math" data-latex="T(n) = T(n-1) + 1,\\quad T(0) = 0 \\;\\Rightarrow\\; T(n) = n"></div>`
      + `<p>Lines printed by <code>print_n</code>: <span data-type="inline-math" data-latex="1 + (n - 1) = n"></span>, which is what the book says on ${cite(66, "So the number of lines of output is 1 + (n - 1), which adds up to n.")}.</p>`
      + `<p>Exercise: try it by hand for <code>print_n('Hi', 3)</code> before running it.</p>` },
  { id: "n-stack", title: "Stack diagram, my version", folder: "f-rec", author: "you", created: Date.now() - DAY + 3600000, anchor: { book: BOOK, page: 66, y: 0.22, quote: FIG_Q }, ink: SEED_INK,
    html: `<p>My sketch of the calls next to the book's figure ${cite(66, FIG_Q)}. Four frames are alive at once; the bottom one is the base case.</p>`
      + `<div data-image-row><img src="${samplePlot()}" data-caption="Frames on the stack during countdown(3)"><img src="${"data:image/svg+xml;utf8," + encodeURIComponent(STACK_SVG)}" data-caption="My stack for countdown(3)"></div>`
      + `<div data-tutor><p>Right. Each frame has its own <code>n</code>; the one with <code>n = 0</code> is the base case ${cite(66, BASE_CASE)}.</p></div><p></p>` },
  { id: "n-questions", title: "Questions for Friday", folder: null, author: "you", created: Date.now() - 3 * DAY, anchor: null,
    html: `<ul><li><p>Is there a limit on how deep recursion can go? (1000 frames, p. 67)</p></li><li><p>When is a loop better than recursion?</p></li></ul>` },
];

const greeting = (): ChatItem => ({ id: uid(), role: "tutor", content: <p>You're at the start of chapter 5, <i>Conditionals and recursion</i>. Recursion starts on <Ref page={65} q="It is legal for one function to call another" />; I can take you through it step by step.</p>,
  suggestions: ["Walk me through this section", "Explain the base case", "Keep it short"] });
const seedChats = (): Chat[] => [
  { id: "c-ref", title: "Refactoring in chapter 4", created: Date.now() - 9 * DAY, items: [
    { id: uid(), role: "user", content: "Why does the book refactor polygon and arc?", quotes: [{ page: 57, text: "Sometimes refactoring is a sign that you have learned something." }] },
    { id: uid(), role: "tutor", content: <><p>Because the two functions shared code. Pulling it out into <code>polyline</code> means each piece does one thing <Ref page={57} q="This process—rearranging a program to improve interfaces and facilitate code re-use—is called refactoring." />.</p><p>The sentence you quoted is the point: you only see the better design after writing the first one.</p></> },
  ] },
  { id: "c-floor", title: "Floor division and negative numbers", created: Date.now() - 4 * DAY, items: [
    { id: uid(), role: "user", content: "So -7 // 2 is -4, not -3?", quotes: [{ page: 61, text: "The floor division operator, //, divides two numbers and rounds down to an integer." }] },
    { id: uid(), role: "tutor", content: <p>Yes. It rounds <b>down</b>, towards minus infinity, not towards zero <Ref page={61} q="rounds down to an integer" />. So −3.5 becomes −4.</p> },
    { id: uid(), role: "action", content: "Saved your comment on the highlight on p. 61" },
  ] },
  { id: "c-ch5", title: "Chapter 5", created: Date.now(), items: [greeting()] },
];

export default function App() {
  const [book, setBook] = useState<Book | null>(null);
  const [place, setPlace] = useState<Place>({ view: "home", title: "Home" });
  const [recent, setRecent] = useState<Place[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [notes, setNotes] = useState<Note[]>(seedNotes);
  const [folders, setFolders] = useState<Folder[]>(FOLDERS);
  const [noteId, setNoteId] = useState<string | null>(null);
  const [noteBack, setNoteBack] = useState<null | { page: number; top: number }>(null);
  const [bookmarks, setBookmarks] = useState<number[]>([57]);
  const [mapName, setMapName] = useState("overview");
  const [mapMounted, setMapMounted] = useState(false);
  const [chatOpen, setChatOpen] = useState(() => innerWidth >= 1200);
  const [chats, setChats] = useState<Chat[]>(seedChats);
  const [activeChat, setActiveChat] = useState("c-ch5");
  const [tray, setTray] = useState<Quote[]>([]);
  const [busy, setBusy] = useState(false);
  const [walk, setWalk] = useState<Walk | null>(null);
  const [anns, setAnns] = useState<Ann[]>([]);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [ret, setRet] = useState<Ret>(null);
  const [page, setPage] = useState(START);
  const [, setNarrow] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const reader = useRef<ReaderHandle>(null);
  const walkRef = useRef(walk); walkRef.current = walk;
  const placeRef = useRef(place); placeRef.current = place;
  const notesRef = useRef(notes); notesRef.current = notes;
  const activeRef = useRef(activeChat); activeRef.current = activeChat;
  const highlightsRef = useRef(highlights); highlightsRef.current = highlights;

  useEffect(() => { bridge.book = book; }, [book]);
  useEffect(() => { loadBook(BOOK_URL).then(setBook).catch(e => setToast("Could not load the PDF: " + e.message)); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (!ret || ret.sticky) return; const t = setTimeout(() => setRet(null), 9000); return () => clearTimeout(t); }, [ret]);

  // chapters from the outline: "Chapter N" labels counted from chapter 1
  const chapters: Chapter[] = useMemo(() => {
    if (!book) return [];
    const top = book.outline.filter(o => o.page != null);
    const first = Math.max(0, top.findIndex(o => /way of the program/i.test(o.title)));
    return top.map((o, i) => ({ title: o.title, page: o.page!, label: i >= first ? `Chapter ${i - first + 1}` : o.title }));
  }, [book]);
  const chapterOf = useCallback((p: number) => [...chapters].reverse().find(c => c.page <= p), [chapters]);

  // ---------- navigation ----------
  const go = (p: Place) => {
    setPlace(p);
    setRecent(r => [p, ...r.filter(x => !(x.view === p.view && x.ref === p.ref))].slice(0, 6));
    if (p.view === "map") { setMapMounted(true); if (p.ref) setMapName(p.ref); }
    if (p.view !== "book") setRet(null);
  };
  const openBook = () => go({ view: "book", ref: BOOK, title: "Think Python" });
  const openNote = (id: string, fromBook = false) => {
    const n = notesRef.current.find(n => n.id === id) ?? (id === "memory" ? memory : null); if (!n) return;
    setNoteBack(fromBook ? { page: reader.current?.currentPage() ?? page, top: reader.current?.scrollTop() ?? 0 } : null);
    setNoteId(id); go({ view: "note", ref: id, title: n.title });
  };
  const openMap = (name: string) => go({ view: "map", ref: name, title: `Map · ${mapTitle(name)}` });
  const backToBook = () => { const b = noteBack; openBook(); if (b) setTimeout(() => reader.current?.setScrollTop(b.top), 30); };

  // ---------- notes ----------
  const createNote = (n: Omit<Note, "id" | "created">, open: "book" | "home" | false = false) => {
    const full: Note = { ...n, id: uid(), created: Date.now() };
    setNotes(ns => [...ns, full]); notesRef.current = [...notesRef.current, full];
    if (open) { openNote(full.id, open === "book"); setTimeout(() => { const t = document.getElementById("note-title") as HTMLInputElement | null; t?.focus(); t?.select(); }, 360); }
    return full;
  };
  const noteAt = (at: NewNoteAt) => createNote({ title: `Note on p. ${at.page}`, folder: "f-tp", author: "you", anchor: { book: BOOK, ...at },
    html: at.quote ? quoteBlock(at.page, at.quote) + "<p></p>" : "<p></p>" }, "book");
  const expandComment = (h: Highlight, comment: string) => createNote({ title: `Note on p. ${h.page}`, folder: "f-tp", author: "you",
    anchor: { book: BOOK, page: h.page, y: h.rects[0][1], quote: h.text, rects: h.rects }, html: quoteBlock(h.page, h.text) + (comment ? `<p>${esc(comment)}</p>` : "") + "<p></p>" }, "book");
  const moveNote = (id: string, folder: string | null) => { setNotes(ns => ns.map(n => (n.id === id ? { ...n, folder } : n))); setToast(`Moved to ${folderLabel(folders, folder)}`); };
  const newFolder = (name: string, parent: string | null) => setFolders(fs => [...fs, { id: uid(), name, parent }]);

  const switchItems: SwitchItem[] = [
    { view: "home", title: "Home", group: "Go to" },
    { view: "book", ref: BOOK, title: "Think Python", group: "Sources", hint: `p. ${page}` },
    ...flatFolders(folders).flatMap(f => [
      { view: "note" as const, title: f.name, group: "Notes", indent: f.depth, label: true },
      ...notes.filter(n => n.folder === f.id).map(n => ({ view: "note" as const, ref: n.id, title: n.title, group: "Notes", indent: f.depth + 1, hint: n.anchor ? `p. ${n.anchor.page}` : undefined })),
    ]),
    ...notes.filter(n => !n.folder).map(n => ({ view: "note" as const, ref: n.id, title: n.title, group: "Notes", hint: n.anchor ? `p. ${n.anchor.page}` : undefined })),
    ...flatMaps().map(m => ({ view: "map" as const, ref: m.name, title: m.title, group: "Maps", indent: m.depth, hint: m.children.length ? `${m.children.length} submap${m.children.length > 1 ? "s" : ""}` : undefined })),
  ];
  const pick = (p: Place) => {
    if (p.view === "book") openBook();
    else if (p.view === "map") openMap(p.ref!);
    else if (p.view === "note") openNote(p.ref!);
    else go(p);
  };

  // ---------- highlights ----------
  const addHighlight = useCallback((h: Omit<Highlight, "id" | "created">) => { const full = { ...h, id: uid(), created: Date.now() }; setHighlights(hs => [...hs, full]); return full; }, []);
  const updateHighlight = useCallback((id: string, patch: Partial<Highlight>) => setHighlights(hs => hs.map(h => (h.id === id ? { ...h, ...patch } : h))), []);
  const deleteHighlight = useCallback((id: string) => setHighlights(hs => hs.filter(h => h.id !== id)), []);

  // seed a few earlier highlights, and anchor the seeded notes to their passages' text geometry
  const seeded = useRef(false);
  useEffect(() => {
    if (!book || seeded.current) return; seeded.current = true;
    (async () => {
      await frames(3);
      const seeds: [number, string, Highlight["color"], string, number][] = [
        [57, "Sometimes refactoring is a sign that you have learned something.", "green", "", 9 * DAY],
        [61, "The floor division operator, //, divides two numbers and rounds down to an integer.", "yellow", "Rounds down, so -7 // 2 is -4, not -3.", 4 * DAY],
        [62, "A common error is to use a single equal sign (=) instead of a double equal sign (==).", "pink", "I keep doing this.", 1 * DAY + 3600000],
        [63, "if statements have the same structure as function definitions", "blue", "", 1 * DAY + 7200000],
      ];
      const out: Highlight[] = [];
      for (const [p, phrase, color, note, age] of seeds) {
        const rects = await reader.current?.findRects(p, phrase); if (!rects?.length) continue;
        out.push({ id: uid(), page: p, rects, color, note, text: phrase, author: "you", created: Date.now() - age });
      }
      setHighlights(hs => [...out, ...hs]);
      for (const n of notesRef.current) {
        if (!n.anchor?.quote || n.anchor.rects) continue;
        const rects = await reader.current?.findRects(n.anchor.page, n.anchor.quote); if (!rects?.length) continue;
        setNotes(ns => ns.map(x => (x.id === n.id ? { ...x, anchor: { ...x.anchor!, y: rects[0][1], rects } } : x)));
      }
    })();
  }, [book]);

  // ---------- chats ----------
  const addItem = (item: ChatItem, chatId = activeRef.current) => setChats(cs => cs.map(c => (c.id === chatId ? { ...c, items: [...c.items, item] } : c)));
  const log = (role: ChatItem["role"], content: ReactNode, extra?: Partial<ChatItem>, chatId?: string) => addItem({ id: uid(), role, content, ...extra }, chatId);
  const did = (content: ReactNode, undo?: () => void) => {
    const id = uid(); const chatId = activeRef.current;
    addItem({ id, role: "action", content, undo: undo ? () => { undo(); setChats(cs => cs.map(c => (c.id === chatId ? { ...c, items: c.items.map(x => (x.id === id ? { ...x, undone: true } : x)) } : c))); } : undefined }, chatId);
  };
  const newChat = () => { const c: Chat = { id: uid(), title: "New chat", created: Date.now(), items: [greeting()] }; setChats(cs => [...cs, c]); setActiveChat(c.id); activeRef.current = c.id; setTray([]); };

  // ---------- moving the book to a passage ----------
  const showPassage = async (p: number, quote: string, opts: { keep?: boolean; also?: AnnSpec[] } = {}) => {
    const from = placeRef.current;
    const before = reader.current?.scrollTop() ?? 0; const fromPage = reader.current?.currentPage() ?? page;
    if (from.view !== "book") { openBook(); await frames(3); }
    const rects = quote ? await reader.current?.findRects(p, quote) : null;
    if (rects?.length && opts.also?.length) {
      // keep the passages the annotations point at on screen too
      const refs = opts.also.flatMap(a => a.kind === "arrow" ? [a.from, a.to] : [{ ...a.at, until: a.kind === "bracket" ? a.through : undefined }]) as { page: number; text: string; until?: string }[];
      const more = await Promise.all(refs.map(async r => ({ page: r.page, rects: (await reader.current?.findRects(r.page, r.text, r.until)) ?? [] })));
      reader.current?.reveal([{ page: p, rects }, ...more]);
    } else reader.current?.goToPage(p, { yFrac: rects?.[0]?.[1] ?? 0.05, smooth: true });
    if (rects?.length) {
      const s: Spot = { id: uid(), page: p, rects }; setSpot(s);
      if (!opts.keep) setTimeout(() => setSpot(cur => (cur?.id === s.id ? null : cur)), 3200);
    }
    if (from.view === "note" || from.view === "map") setRet({ label: `Back to ${from.title}`, sticky: true, run: () => { setRet(null); if (from.view === "note") openNote(from.ref!); else openMap(from.ref!); } });
    else if (from.view === "book" && Math.abs(fromPage - p) >= 1 && !walkRef.current) setRet({ label: `Back to p. ${fromPage}`, run: () => { reader.current?.setScrollTop(before, true); setRet(null); } });
    return rects;
  };
  bridge.cite = (p: number, quote: string) => { void showPassage(p, quote); };
  bridge.currentPage = () => reader.current?.currentPage() ?? page;

  const tutorHighlight = async (p: number, phrase: string) => {
    const rects = await reader.current?.findRects(p, phrase); if (!rects?.length) return null;
    const existing = highlightsRef.current.find(h => h.author === "tutor" && h.page === p && h.text === phrase); if (existing) return existing;
    return addHighlight({ page: p, rects, color: "yellow", note: "", text: phrase, author: "tutor" });
  };

  // ---------- walkthrough (started from the chat) ----------
  const goStep = async (i: number, w?: Walk) => {
    const cur = w ?? walkRef.current; if (!cur) return;
    const step = STEPS[i];
    const back = i < cur.i;
    const next = { ...cur, i }; setWalk(next); walkRef.current = next;
    // Next adds the step to the conversation; Back takes the last step off again if nothing was said after it
    if (back) setChats(cs => cs.map(c => {
      if (c.id !== cur.chat) return c;
      const items = c.items[c.items.length - 1]?.role === "step" ? c.items.slice(0, -1) : c.items;
      const lastStep = [...items].reverse().find(x => x.role === "step");
      return { ...c, items: lastStep?.step === i && items[items.length - 1] === lastStep ? items : [...items, { id: uid(), role: "step", step: i }] };
    }));
    else log("step", null, { step: i }, cur.chat);
    setAnns((step.anns ?? []).map((a, k) => ({ ...a, id: `s${i}-${k}` }) as Ann));
    await showPassage(step.page, step.phrase, { keep: true, also: step.anns });
  };
  const startWalk = async () => {
    setRet(null);
    if (placeRef.current.view !== "book") { openBook(); await frames(3); }
    const w: Walk = { i: 0, chat: activeRef.current, originTop: reader.current!.scrollTop(), originPage: reader.current!.currentPage() };
    log("tutor", <p>Let's go through §5.8–5.10 together: {STEPS.length} short steps. I'll show each passage in the book and mark it up; ask me anything on the way.</p>, undefined, w.chat);
    await goStep(0, w);
  };
  const endWalk = (finished: boolean) => {
    const w = walkRef.current; if (!w) return;
    setWalk(null); walkRef.current = null; setAnns([]); setSpot(null);
    log("tutor", finished ? <p>That's the section. The idea to keep: every recursive function needs a base case, and every call must move towards it.</p> : <p>Stopped the walkthrough. We can pick it up again any time.</p>,
      { suggestions: finished ? ["Save the steps as a note", "Quiz me on this section"] : ["Walk me through this section"] }, w.chat);
    setRet({ label: `Back to p. ${w.originPage}`, run: () => { reader.current?.setScrollTop(w.originTop, true); setRet(null); } });
  };
  const stepBy = (d: 1 | -1) => { const w = walkRef.current; if (!w) return; const i = w.i + d; if (i < 0) return; if (i >= STEPS.length) return endWalk(true); void goStep(i); };

  const renderStep = (i: number, current: boolean) => {
    const s = STEPS[i];
    return (
      <div data-step={i} className={cn(!current && "opacity-80")}>
        <div className="mb-1 flex items-center gap-2 text-[11.5px] text-stone-400">
          <span className="font-medium uppercase tracking-wide">Step {i + 1} of {STEPS.length}</span>
          <span className="flex gap-1" aria-hidden>{STEPS.map((_, k) => <span key={k} className={cn("size-1.5 rounded-full", k === i ? "bg-violet-500" : k < i ? "bg-violet-200" : "bg-stone-200")} />)}</span>
        </div>
        <div className="font-semibold text-stone-900">{s.title}</div>
        <div className="mt-0.5">{s.body}</div>
        {current && (
          <div className="mt-3 flex items-center gap-2" id="step-controls">
            <button id="walk-prev" disabled={i === 0} onClick={() => stepBy(-1)} className="flex h-8 items-center gap-1 rounded-md border border-stone-200 px-2.5 text-[13px] text-stone-700 hover:bg-stone-50 disabled:opacity-40"><ChevronLeft className="size-4" />Back</button>
            <button id="walk-next" onClick={() => stepBy(1)} className="flex h-8 items-center gap-1 rounded-md bg-stone-900 px-3 text-[13px] font-medium text-white hover:bg-stone-800">{i === STEPS.length - 1 ? "Finish" : "Next"}<ChevronRight className="size-4" /></button>
            <div className="flex-1" />
            <button id="walk-end" onClick={() => endWalk(false)} className="text-[12.5px] text-stone-500 hover:text-stone-800">Stop</button>
          </div>
        )}
        {current && s.suggestions && <div className="mt-2 flex flex-wrap gap-1.5">{s.suggestions.map(q => <button key={q} data-say={q} onClick={() => send(q)} className="rounded-md border border-stone-200 px-2.5 py-1 text-[12.5px] text-stone-700 hover:bg-stone-50">{q}</button>)}</div>}
      </div>
    );
  };

  // arrow keys drive the walkthrough
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement; if (t.closest("input,textarea,[contenteditable=true]")) return;
      if (walkRef.current && placeRef.current.view === "book" && e.key === "ArrowRight") { e.preventDefault(); stepBy(1); }
      if (walkRef.current && placeRef.current.view === "book" && e.key === "ArrowLeft") { e.preventDefault(); stepBy(-1); }
      if (e.key === "Escape" && focusMode) setFocusMode(false);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { e.preventDefault(); setChatOpen(o => !o); }
    };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  });

  // ---------- the scripted tutor ----------
  const send = async (text: string) => {
    const quotes = tray; setTray([]);
    const chatId = activeRef.current;
    log("user", text, quotes.length ? { quotes } : undefined, chatId);
    setChats(cs => cs.map(c => (c.id === chatId && c.title === "New chat" ? { ...c, title: trunc(text === "Explain this" && quotes[0] ? quotes[0].text : text, 44) } : c)));
    const t = text.toLowerCase();
    const w = walkRef.current;
    if (/walk me|take me through|guide me|walkthrough|step by step/.test(t)) { if (w) endWalk(false); return startWalk(); }
    setBusy(true); await new Promise(r => setTimeout(r, 650)); setBusy(false);
    const say = (content: ReactNode, extra?: Partial<ChatItem>) => log("tutor", content, extra, chatId);

    if (w) {
      if (/reverse|wait|four|frames|why/.test(t)) {
        await showPassage(65, "countdown(n-1)", { keep: true });
        return say(<><p>Because each call is still waiting on the line <code>countdown(n-1)</code> <Ref page={65} q="countdown(n-1)" />. <code>countdown(3)</code> can't finish until <code>countdown(2)</code> returns, and so on down to 0.</p><p>So four calls (n = 3, 2, 1, 0) are alive at once: the four frames in the figure <Ref page={66} q={FIG_Q} />. Press Next when you're ready.</p></>);
      }
      if (/quiz/.test(t)) return say(<p>What does <code>countdown(0)</code> print, and does it make a recursive call?</p>, { suggestions: ["It prints Blastoff! and stops"] });
      if (/blastoff|stops/.test(t)) return say(<p>Exactly: that's the base case. Press Finish when you're done.</p>);
      return say(<p>Here it means: each call handles one number and hands a <i>smaller</i> problem to the next call, until the base case stops it. Press Next when ready.</p>);
    }
    if (/save.*note|as a note/.test(t)) {
      const n = createNote({ title: "Walkthrough: recursion (§5.8–5.10)", folder: "f-rec", author: "tutor", anchor: { book: BOOK, page: 65, y: 0.2, quote: STEPS[0].phrase },
        html: `<div data-tutor><ol>${STEPS.map(s => `<li><p><strong>${esc(s.title)}.</strong> ${esc(s.summary)} ${cite(s.page, s.phrase)}</p></li>`).join("")}</ol></div><p></p>` });
      void reader.current?.findRects(65, STEPS[0].phrase).then(r => r?.length && setNotes(ns => ns.map(x => (x.id === n.id ? { ...x, anchor: { ...x.anchor!, y: r[0][1], rects: r } } : x))));
      did(<>Saved note <button className="text-indigo-600 hover:underline" onClick={() => openNote(n.id, true)}>{n.title}</button> in Think Python / Recursion, anchored on p. 65</>, () => setNotes(ns => ns.filter(x => x.id !== n.id)));
      return say(<p>Done. It's in the margin next to the start of §5.8 <Ref page={65} q={STEPS[0].phrase} />, and in your Recursion folder.</p>);
    }
    if (/short|brief|tired/.test(t)) return say(<p>Okay, short answers from now on. Say “explain more” any time.</p>);
    if (/note/.test(t)) {
      const rects = await reader.current?.findRects(66, BASE_CASE);
      const n = createNote({ title: "Base cases", folder: "f-rec", author: "tutor", anchor: { book: BOOK, page: 66, y: rects?.[0]?.[1] ?? 0.5, quote: BASE_CASE, rects: rects ?? undefined },
        html: `<div data-tutor><p>A recursive function must have a <strong>base case</strong>: an input it answers without calling itself ${cite(66, BASE_CASE)}.</p><p>In <code>countdown(n)</code> it's <code>n &lt;= 0</code>. Every call must move <em>towards</em> it, e.g. <code>n-1</code>.</p></div><p></p>` });
      did(<>Created note <button className="text-indigo-600 hover:underline" onClick={() => openNote(n.id, true)}>Base cases</button>, anchored on p. 66</>, () => setNotes(ns => ns.filter(x => x.id !== n.id)));
      return say(<p>Done. It's a card in the margin of <Ref page={66} q={BASE_CASE} /> and in Think Python / Recursion.</p>);
    }
    if (quotes.length || /explain|base case|mean/.test(t)) {
      const h = await tutorHighlight(66, BASE_CASE);
      if (h) { await showPassage(66, BASE_CASE); reader.current!.flash(h.id); did(<>Highlighted “the base case” on p. 66</>, () => deleteHighlight(h.id)); }
      return say(<>
        <p>{quotes.length > 1 ? `These ${quotes.length} passages are about the same thing: ` : ""}a recursive function needs a case where it <b>stops calling itself</b>. In <code>countdown</code> that's <code>n &lt;= 0</code> <Ref page={65} q="if n <= 0:" />.</p>
        <p>The book names it on the next page:</p>
      </>, { quotes: [{ page: 66, text: "The bottom of the stack, where n=0, is called the base case. It does not make a recursive call, so there are no more frames." }], suggestions: ["It would recurse forever?", "Make me a note on base cases", "Walk me through this section"] });
    }
    if (/forever/.test(t)) return say(<p>Right. Python stops it with “maximum recursion depth exceeded” <Ref page={67} q="RuntimeError: Maximum recursion depth exceeded" />. I've noted in your memory that base cases are clearer now.</p>);
    return say(<p className="text-stone-600">This is a scripted tutor. Try “walk me through this section”, “explain this”, “make me a note”, or “keep it short”.</p>, { suggestions: ["Walk me through this section"] });
  };

  const onAsk = (q: Quote) => { setTray(t => [...t, q]); setChatOpen(true); setTimeout(() => document.getElementById("tutor-input")?.focus(), 60); };

  // ---------- the memory note and the open note ----------
  const memory: Note = { id: "memory", title: "What the tutor knows about you", folder: null, anchor: null, author: "tutor", created: Date.now(),
    html: `<h2>Goal</h2><p>Finish chapters 5–8 by January, exercises by hand.</p><h2>How I learn</h2><ul><li><p>Short explanation first, then one example.</p></li><li><p>Show me in the book rather than in chat.</p></li></ul><h2>Concepts</h2><ul><li><p>Functions: solid</p></li><li><p>Conditionals: solid</p></li><li><p>Recursion: new; base cases unclear</p></li></ul>` };
  const [memNote, setMemNote] = useState<Note | null>(null);
  const shownNote = noteId === "memory" ? (memNote ?? memory) : notes.find(n => n.id === noteId) ?? null;
  const patchNote = (id: string, patch: Partial<Note>) => {
    if (id === "memory") setMemNote(m => ({ ...(m ?? memory), ...patch }));
    else setNotes(ns => ns.map(n => (n.id === id ? { ...n, ...patch } : n)));
    if (patch.title != null) setPlace(p => (p.view === "note" && p.ref === id ? { ...p, title: patch.title! } : p));
  };
  const isBookmarked = bookmarks.includes(page);

  // ---------- chrome ----------
  const homeBtn = <Tip label="Home"><Button size="icon-sm" onClick={() => go({ view: "home", title: "Home" })} aria-label="Home"><HomeIcon /></Button></Tip>;
  const switcher = <Switcher current={place} items={switchItems} recent={recent} onPick={pick} />;
  const chatBtn = <Tip label="Conversation (⌘J)"><Button size="icon-sm" variant={chatOpen ? "subtle" : "ghost"} onClick={() => setChatOpen(o => !o)} aria-label="Conversation" id="chat-toggle"><MessageSquare /></Button></Tip>;
  const bookRight = (
    <>
      <Popover.Root>
        <Tip label="Bookmarks"><Popover.Trigger asChild><Button size="icon-sm" aria-label="Bookmarks" id="bookmarks-btn"><Bookmark className={cn(isBookmarked && "fill-amber-400 text-amber-500")} /></Button></Popover.Trigger></Tip>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} className="card-in z-50 w-64 rounded-xl border border-stone-200 bg-white p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.12)]">
            <button id="bookmark-toggle" onClick={() => setBookmarks(b => (b.includes(page) ? b.filter(x => x !== page) : [...b, page].sort((a, c) => a - c)))}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13.5px] font-medium hover:bg-stone-100"><Bookmark className="size-4 text-stone-500" />{isBookmarked ? `Remove bookmark on p. ${page}` : `Bookmark p. ${page}`}</button>
            <div className="mx-2 my-1 h-px bg-stone-100" />
            {bookmarks.length === 0 && <div className="px-2.5 py-2 text-[13px] text-stone-500">No bookmarks yet.</div>}
            {bookmarks.map(b => (
              <Popover.Close asChild key={b}>
                <button data-bookmark={b} onClick={() => reader.current?.goToPage(b, { smooth: true })} className="flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-stone-100">
                  <span className="flex-1 truncate">{chapterOf(b)?.label ?? "Front matter"} · {chapterOf(b)?.title}</span><span className="tabular-nums text-stone-400">p. {b}</span>
                </button>
              </Popover.Close>
            ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Tip label={focusMode ? "Exit focus (Esc)" : "Focus mode"}><Button size="icon-sm" id="focus-btn" onClick={() => { setFocusMode(f => !f); if (!focusMode) setChatOpen(false); }} aria-label="Focus mode">{focusMode ? <Minimize2 /> : <Maximize2 />}</Button></Tip>
      <Help />
      {chatBtn}
    </>
  );
  const appBar = (right?: ReactNode) => (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 bg-white px-2">{homeBtn}{switcher}<div className="flex-1" />{right}<Help />{chatBtn}</div>
  );

  const layer = (shown: boolean, from: "up" | "right", children: ReactNode, id?: string) => (
    <div id={id} aria-hidden={!shown} className={cn("absolute inset-0 z-40 flex flex-col bg-stone-50 transition-[opacity,transform,visibility] duration-300 ease-out",
      shown ? "visible translate-x-0 translate-y-0 opacity-100" : cn("invisible pointer-events-none opacity-0", from === "up" ? "translate-y-3" : "translate-x-10"))}>{children}</div>
  );

  const noteMetaLine = shownNote && (
    <>
      {shownNote.author === "tutor" ? <><Sparkles className="size-3.5 text-violet-500" />Written by the tutor</> : <><StickyNote className="size-3.5 text-amber-500" />Yours</>}
      {shownNote.id !== "memory" && <>
        <span className="text-stone-300">·</span>
        <MoveMenu folders={folders} current={shownNote.folder} onMove={f => moveNote(shownNote.id, f)} align="start"
          trigger={<button id="note-folder" className="flex items-center gap-1 rounded px-1 hover:bg-stone-100 hover:text-stone-800"><FolderIcon className="size-3.5" />{folderLabel(folders, shownNote.folder)}</button>} />
        <span className="text-stone-300">·</span>
        {shownNote.anchor
          ? <button id="note-anchor" onClick={() => bridge.cite(shownNote.anchor!.page, shownNote.anchor!.quote ?? "")} className="rounded px-1 text-indigo-600 hover:bg-stone-100">Anchored to p. {shownNote.anchor.page} in Think Python</button>
          : <span>Not anchored</span>}
      </>}
      {shownNote.id === "memory" && <><span className="text-stone-300">·</span>MEMORY.md, you can edit it; the tutor keeps it tidy</>}
    </>
  );

  return (
    <TooltipProvider>
      <div className="flex h-full">
        <main className="relative min-w-0 flex-1">
          {/* the book is always underneath, so coming back lands on the exact same spot */}
          {book ? (
            <div className="absolute inset-0">
              <Reader ref={reader} book={book} startPage={START} highlights={highlights} notes={notes.filter(n => n.anchor?.book === BOOK)} anns={anns} spot={spot}
                chapters={chapters} trayCount={tray.length} focusMode={focusMode}
                barLeft={<>{homeBtn}{switcher}</>} barRight={bookRight}
                onAddHighlight={addHighlight} onUpdateHighlight={updateHighlight} onDeleteHighlight={deleteHighlight}
                onAsk={onAsk} onNewNote={noteAt} onExpand={expandComment} onOpenNote={id => openNote(id, true)} onPageChange={setPage}
                onSwipe={walk ? stepBy : null} onLayout={setNarrow} />
            </div>
          ) : <div className="flex h-full items-center justify-center text-stone-400">Loading book…</div>}

          {layer(place.view === "home", "up", <>{appBar()}<Home book={book} lastPage={page} notes={notes} folders={folders} onOpenBook={openBook} onOpenNote={id => openNote(id)} onOpenMap={openMap}
            onNewNote={() => createNote({ title: "Untitled note", folder: null, author: "you", anchor: null, html: "<p></p>" }, "home")}
            onNewFolder={newFolder} onMoveNote={moveNote}
            onOpenMemory={() => openNote("memory")} onMock={() => setToast("Not in this sketch")} /></>, "layer-home")}

          {layer(place.view === "note" && !!shownNote, "right", shownNote && (
            <div className="min-h-0 flex-1">
              <NoteView note={shownNote} onChange={patch => patchNote(shownNote.id, patch)} right={<><Help />{chatBtn}</>} meta={noteMetaLine}
                top={<>{homeBtn}{switcher}{noteBack && <button id="note-back" onClick={backToBook} className="ml-1 flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-stone-600 hover:bg-stone-100"><ChevronLeft className="size-4" />Back to p. {noteBack.page}</button>}</>} />
            </div>), "layer-note")}

          {mapMounted && layer(place.view === "map", "up", <>{appBar()}
            <div className="min-h-0 flex-1">
              <Suspense fallback={<div className="flex h-full items-center justify-center text-stone-400">Loading Excalidraw…</div>}>
                <MapView name={mapName} onOpenMap={openMap} onOpenPage={(p, q) => { void showPassage(p, q ?? ""); }} />
              </Suspense>
            </div></>, "layer-map")}

          {/* floating: the way back to where you came from */}
          {place.view === "book" && ret && (
            <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center">
              <div id="return-chip" className="card-in pointer-events-auto flex items-center gap-1 rounded-full border border-stone-200 bg-white py-1 pl-1 pr-1.5 text-[13px] shadow-lg">
                <button id="return-go" onClick={ret.run} className="flex items-center gap-1.5 rounded-full px-3 py-1 font-medium text-stone-800 hover:bg-stone-100"><ChevronLeft className="size-4" />{ret.label}</button>
                <button aria-label="Dismiss" onClick={() => setRet(null)} className="rounded-full p-1 text-stone-400 hover:bg-stone-100"><X className="size-3.5" /></button>
              </div>
            </div>
          )}
        </main>
        {chatOpen && <Tutor chats={chats} activeId={activeChat} onSwitch={id => { setActiveChat(id); activeRef.current = id; }} onNew={newChat}
          busy={busy} onSend={send} onClose={() => setChatOpen(false)} tray={tray} onRemoveQuote={i => setTray(t => t.filter((_, j) => j !== i))}
          renderStep={renderStep} walkChat={walk?.chat ?? null} />}

        {toast && <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-stone-900 px-4 py-2 text-[13px] text-white shadow-lg">{toast}</div>}
      </div>
    </TooltipProvider>
  );
}
