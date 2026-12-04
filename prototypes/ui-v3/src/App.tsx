import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { BookText, Bookmark, ChevronLeft, ChevronRight, Home as HomeIcon, Maximize2, MessageSquare, Minimize2, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip, TooltipProvider } from "@/components/ui/tooltip";
import { Home } from "@/components/Home";
import { Reader, type Chapter, type ReaderHandle } from "@/components/Reader";
import { MarginCard } from "@/components/MarginCard";
import { NoteView } from "@/components/NoteView";
import type { NoteEditorHandle } from "@/components/editor/NoteEditor";
import { renderToStaticMarkup } from "react-dom/server";
import { bridge, samplePlot, STACK_SVG } from "@/lib/bridge";
import { flatMaps, mapTitle } from "@/lib/maps";
import { Switcher, type SwitchItem } from "@/components/Switcher";
import { Cite, Tutor } from "@/components/Tutor";
import { loadBook, type Book } from "@/lib/pdf";
import { cn, uid } from "@/lib/utils";
import { STEPS } from "@/walkthrough";
import type { Card, ChatItem, Drawing, Highlight, Note, Place, Quote, Rect } from "@/types";

const MapView = lazy(() => import("@/components/MapView"));
const BOOK_URL = new URL("../../books/thinkpython2.pdf", document.baseURI).href;
const START = 61;
const DAY = 86400000;
const BASE_CASE = "The bottom of the stack, where n=0, is called the base case";
const escA = (t: string) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cite = (page: number, quote: string) => `<span data-cite data-page="${page}" data-q="${escA(quote)}">p. ${page}</span>`;

type Walk = { i: number; originTop: number; originPage: number; detour?: boolean };
type Ret = { label: string; run: () => void; sticky?: boolean } | null;

export default function App() {
  const [book, setBook] = useState<Book | null>(null);
  const [place, setPlace] = useState<Place>({ view: "home", title: "Home" });
  const [recent, setRecent] = useState<Place[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [notes, setNotes] = useState<Note[]>(() => [
    { id: "n-ch4", title: "Chapter 4 summary", meta: "Written by the tutor · attached to p. 55", page: 55, markerY: 0.1, excerpt: "The turtle chapter is about interface design: encapsulate, generalise, then refactor.",
      html: `<div data-tutor><p>The turtle chapter is about <strong>interface design</strong>: encapsulate, generalise, then refactor ${cite(57, "Sometimes refactoring is a sign that you have learned something.")}.</p><p>Keep docstrings short: say what a function does, not how.</p></div>` },
    { id: "n-ch5-intro", title: "Before you start chapter 5", meta: "Written by the tutor · attached to p. 61", page: 61, markerY: 0.17, excerpt: "§5.1–5.7 are quick for you. The new idea is recursion in §5.8; slow down there.",
      html: `<div data-tutor><p>§5.1–5.7 (floor division, booleans, if/elif/else) should be quick for you. Floor division rounds down: <span data-type="inline-math" data-latex="\\lfloor 7/2 \\rfloor = 3"></span>.</p><p>The new idea is <strong>recursion</strong> in §5.8 ${cite(65, "It is legal for one function to call another")}: slow down there and do the stack diagram by hand.</p></div>` },
  ]);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [bookmarks, setBookmarks] = useState<number[]>([57]);
  const [mapName, setMapName] = useState("overview");
  const [mapMounted, setMapMounted] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<Card | null>(null);
  const [walk, setWalk] = useState<Walk | null>(null);
  const [focus, setFocus] = useState<{ page: number; rects: Rect[] } | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [ret, setRet] = useState<Ret>(null);
  const [nudge, setNudge] = useState(true);
  const [page, setPage] = useState(START);
  const [narrow, setNarrow] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [notebook, setNotebook] = useState<{ chapter: Chapter; returnPage: number } | null>(null);
  const [dock, setDock] = useState<string | null>(null);
  const dockRef = useRef<NoteEditorHandle>(null);
  const reader = useRef<ReaderHandle>(null);
  const cardRef = useRef(card); cardRef.current = card;
  const walkRef = useRef(walk); walkRef.current = walk;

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
  const inChapter = useCallback((c: Chapter, p?: number) => { if (p == null) return false; const i = chapters.indexOf(c); const end = chapters[i + 1]?.page ?? 1e9; return p >= c.page && p < end; }, [chapters]);
  const notebookCount = useCallback((c: Chapter) => highlights.filter(h => h.note && inChapter(c, h.page)).length + notes.filter(n => inChapter(c, n.page)).length, [highlights, notes, inChapter]);

  // ---------- navigation ----------
  const go = (p: Place) => {
    setPlace(p);
    setRecent(r => [p, ...r.filter(x => !(x.view === p.view && x.ref === p.ref))].slice(0, 6));
    if (p.view === "map") { setMapMounted(true); if (p.ref) setMapName(p.ref); }
  };
  const openBook = () => go({ view: "book", ref: "tp2", title: "Think Python" });
  const openNote = (id: string) => { const n = notesRef.current.find(n => n.id === id); if (n) go({ view: "note", ref: id, title: n.title }); };
  const openMap = (name: string) => go({ view: "map", ref: name, title: `Map · ${mapTitle(name)}` });
  const openNotebook = (c: Chapter) => {
    const id = `nb-${c.label}`;
    if (!notesRef.current.some(n => n.id === id)) setNotes(ns => [...ns, { id, kind: "notebook", chapter: c.label, title: `${c.label}: ${c.title}`, meta: "Your notes and the tutor's explanations for this chapter. Everything links back to its passage.", html: notebookHtml(c), mine: true }]);
    setNotebook({ chapter: c, returnPage: reader.current?.currentPage() ?? page });
    if (dock === id) return;
    go({ view: "notebook", ref: c.label, title: `${c.label} notebook` });
  };
  const notebookHtml = (c: Chapter) => {
    const mine = highlights.filter(h => h.note && inChapter(c, h.page)).sort((a, b) => a.page - b.page);
    const tutor = notesRef.current.filter(n => n.kind !== "notebook" && inChapter(c, n.page));
    let html = `<h2>Your notes</h2>` + (mine.length ? mine.map(h => `<blockquote><p>${escA(h.text)} ${cite(h.page, h.text)}</p></blockquote><p>${escA(h.note)}</p>`).join("") : `<p>Notes you add to highlights in this chapter appear here.</p>`);
    html += `<h2>From the tutor</h2>` + tutor.map(n => n.html.startsWith("<div data-tutor>") ? n.html.replace("<div data-tutor>", `<div data-tutor><h3>${escA(n.title)}</h3>`) : `<div data-tutor><h3>${escA(n.title)}</h3>${n.html}</div>`).join("");
    if (c.label === "Chapter 5") {
      const els = [
        { id: "t1", type: "text", x: 24, y: 20, w: 250, h: 70, text: "Lines printed by print_n:\n$1 + (n - 1) = n$" },
        { id: "s1", type: "snippet", x: 330, y: 16, w: 320, h: 150, page: 66, rect: [0.2, 0.075, 0.6, 0.2], quote: "Figure 5.1: Stack diagram." },
        { id: "i1", type: "image", x: 24, y: 120, w: 270, h: 156, src: samplePlot() },
        { id: "g1", type: "svg", x: 420, y: 190, w: 180, h: 172, src: "data:image/svg+xml;utf8," + encodeURIComponent(STACK_SVG) },
      ];
      const strokes = [[[300, 300, .5], [330, 288, .6], [360, 284, .6], [395, 290, .5], [412, 300, .5]], [[402, 290, .5], [414, 301, .5], [400, 309, .5]]];
      html += `<h2>Working it out</h2><p>Each call does one line of work and hands <span data-type="inline-math" data-latex="n-1"></span> to the next call, so</p><div data-type="block-math" data-latex="T(n) = T(n-1) + 1,\\quad T(0) = 0 \\;\\Rightarrow\\; T(n) = n"></div>`
        + `<p>My sketch of the calls next to the book's figure (tap the snippet to open p. 66):</p><div data-drawing data-height="390" data-elements="${escA(JSON.stringify(els))}" data-strokes="${escA(JSON.stringify(strokes))}"></div><p></p>`;
    }
    return html;
  };
  const appendToNotebook = (label: string, html: string) => {
    const id = `nb-${label}`;
    if (dock === id && dockRef.current?.editor) { const ed = dockRef.current.editor; ed.commands.insertContentAt(ed.state.doc.content.size, html); return; }
    setNotes(ns => ns.map(n => n.id === id ? { ...n, html: n.html + html } : n));
  };
  const notesRef = useRef(notes); notesRef.current = notes;

  const switchItems: SwitchItem[] = [
    { view: "home", title: "Home", group: "Go to" },
    { view: "book", ref: "tp2", title: "Think Python", group: "Sources", hint: `p. ${page}` },
    ...chapters.filter(c => notebookCount(c) > 0).map(c => ({ view: "notebook" as const, ref: c.label, title: `${c.label} notebook`, group: "Notebooks", hint: `${notebookCount(c)}` })),
    ...notes.filter(n => n.kind !== "notebook").map(n => ({ view: "note" as const, ref: n.id, title: n.title, group: "Notes" })),
    ...flatMaps().map(m => ({ view: "map" as const, ref: m.name, title: m.title, group: "Maps", indent: m.depth, hint: m.children.length ? `${m.children.length} submap${m.children.length > 1 ? "s" : ""}` : undefined })),
  ];
  const pick = (p: Place) => {
    if (p.view === "book") openBook();
    else if (p.view === "notebook") { const c = chapters.find(c => c.label === p.ref); if (c) openNotebook(c); }
    else if (p.view === "map") openMap(p.ref!);
    else if (p.view === "note") openNote(p.ref!);
    else go(p);
  };

  // ---------- highlights ----------
  const addHighlight = useCallback((h: Omit<Highlight, "id" | "created">) => { const full = { ...h, id: uid(), created: Date.now() }; setHighlights(hs => [...hs, full]); return full; }, []);
  const updateHighlight = useCallback((id: string, patch: Partial<Highlight>) => setHighlights(hs => hs.map(h => (h.id === id ? { ...h, ...patch } : h))), []);
  const deleteHighlight = useCallback((id: string) => setHighlights(hs => hs.filter(h => h.id !== id)), []);

  // seed a few earlier highlights so the list has something to group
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
    })();
  }, [book]);

  // ---------- tutor primitives ----------
  const frames = (k = 2) => new Promise(r => setTimeout(r, 60 * k));
  const log = (role: ChatItem["role"], content: ReactNode, quotes?: Quote[]) => setChat(c => [...c, { id: uid(), role, content, quotes }]);
  const did = (content: ReactNode, undo?: () => void) => {
    const id = uid();
    setChat(c => [...c, { id, role: "action", content, undo: undo ? () => { undo(); setChat(cc => cc.map(x => (x.id === id ? { ...x, undone: true } : x))); } : undefined }]);
  };
  const moveTo = async (p: number, yFrac: number) => {
    const before = reader.current!.scrollTop(); const fromPage = reader.current!.currentPage();
    if (place.view !== "book") openBook();
    await frames(2); reader.current!.goToPage(p, { yFrac, smooth: true });
    if (Math.abs(fromPage - p) >= 1) setRet({ label: `Return to p. ${fromPage}`, run: () => { reader.current?.setScrollTop(before, true); setRet(null); } });
    return before;
  };
  const tutorHighlight = async (p: number, phrase: string) => {
    const rects = await reader.current?.findRects(p, phrase); if (!rects?.length) return null;
    const existing = highlights.find(h => h.author === "tutor" && h.page === p && h.text === phrase); if (existing) return existing;
    return addHighlight({ page: p, rects, color: "yellow", note: "", text: phrase, author: "tutor" });
  };

  // ---------- walkthrough ----------
  const goStep = async (i: number, w?: Walk) => {
    const step = STEPS[i]; const cur = w ?? walkRef.current; if (!cur) return;
    const rects = await reader.current!.findRects(step.page, step.phrase);
    const y = rects?.[0]?.[1] ?? 0.2;
    setWalk({ ...cur, i, detour: false });
    setFocus(rects ? { page: step.page, rects } : null);
    const actions: Card["actions"] = [];
    if (step.draw) {
      const c = await reader.current!.findRects(step.page, step.draw.circle);
      const t = await reader.current!.findRects(step.page, step.draw.arrowTo);
      if (c?.[0] && t?.[0] && !drawingsRef.current.some(d => d.page === step.page)) {
        const cr = c[0], tr = t[0];
        const ids = [uid(), uid()];
        setDrawings(ds => [...ds,
          { id: ids[0], page: step.page, kind: "circle", rect: cr },
          { id: ids[1], page: step.page, kind: "arrow", from: [cr[0] + cr[2] + 0.03, cr[1] + cr[3] / 2], to: [tr[0] + tr[2] + 0.015, tr[1] + tr[3] / 2], label: step.draw!.label }]);
        did(<>Drew on p. {step.page}: circled <code>{step.draw.circle}</code></>, () => setDrawings(ds => ds.filter(d => !ids.includes(d.id))));
      }
      actions.push({ label: "Remove drawing", run: () => setDrawings(ds => ds.filter(d => d.page !== step.page)) });
    }
    setCard({ id: uid(), kind: "step", page: step.page, y, title: step.title, body: step.body, suggestions: step.suggestions, actions });
    log("step", <><b>Step {i + 1}. {step.title}</b> <span className="text-stone-400">p. {step.page}</span><div className="mt-0.5">{step.body}</div></>);
    if (place.view !== "book") openBook();
    await frames(2); reader.current!.goToPage(step.page, { yFrac: y, smooth: true });
  };
  const drawingsRef = useRef(drawings); drawingsRef.current = drawings;
  const startWalk = async () => {
    setNudge(false); setRet(null);
    if (place.view !== "book") { openBook(); await frames(3); }
    const w: Walk = { i: 0, originTop: reader.current!.scrollTop(), originPage: reader.current!.currentPage() };
    setWalk(w);
    log("tutor", <p>Let's go through §5.8–5.10 together. {STEPS.length} short steps; ask me anything on the way.</p>);
    await goStep(0, w);
  };
  const endWalk = () => {
    const w = walkRef.current; if (!w) return;
    setWalk(null); setFocus(null); setCard(null);
    const n: Note = { id: uid(), kind: "walkthrough", title: "Walkthrough: recursion (§5.8–5.10)", meta: "Saved from the walkthrough · p. 65–67", page: 65, markerY: 0.33, excerpt: "6 steps through recursion, the stack diagram and the base case.",
      html: `<div data-tutor><ol>${STEPS.map(s => `<li><p><strong>${escA(s.title)}.</strong> ${renderToStaticMarkup(<>{s.body}</>).replace(/^<p>|<\/p>$/g, "")} ${cite(s.page, s.phrase)}</p></li>`).join("")}</ol></div>` };
    setNotes(ns => [...ns, n]);
    appendToNotebook("Chapter 5", n.html.replace("<div data-tutor>", `<div data-tutor><h3>${escA(n.title)}</h3>`));
    did(<>Saved the walkthrough to the Chapter 5 notebook</>, () => setNotes(ns => ns.filter(x => x.id !== n.id)));
    setRet({ label: `Return to p. ${w.originPage}`, run: () => { reader.current?.setScrollTop(w.originTop, true); setRet(null); } });
  };
  const stepBy = (d: 1 | -1) => { const w = walkRef.current; if (!w) return; const i = w.detour ? w.i : w.i + d; if (i < 0) return; if (i >= STEPS.length) return endWalk(); goStep(i); };

  // arrow keys drive the walkthrough
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement; if (t.closest("input,textarea,[contenteditable=true]")) return;
      if (walkRef.current && e.key === "ArrowRight") { e.preventDefault(); stepBy(1); }
      if (walkRef.current && e.key === "ArrowLeft") { e.preventDefault(); stepBy(-1); }
      if (e.key === "Escape" && focusMode) setFocusMode(false);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { e.preventDefault(); setChatOpen(o => !o); }
    };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  });

  // ---------- answering (card or chat) ----------
  const send = async (text: string, where: "card" | "chat") => {
    const c = cardRef.current; const quotes = where === "card" && c?.kind === "ask" ? c.quotes ?? [] : [];
    log("user", text, quotes.length ? quotes : undefined);
    const t = text.toLowerCase();
    if (/take me through|walk me|guide me|walkthrough/.test(t)) { setCard(null); return startWalk(); }
    const w = walkRef.current;
    const answerInCard = (body: ReactNode, extra?: Partial<Card>) => {
      log("tutor", body);
      if (where === "chat") return;
      setCard(cc => cc && { ...cc, ...extra, kind: cc.kind === "ask" ? "answer" : cc.kind, body: <>{cc.kind === "step" && cc.body}<QA q={text} a={body} /></>, suggestions: extra?.suggestions ?? [], busy: false });
    };
    if (where === "card") setCard(cc => cc && { ...cc, busy: true });
    else setBusy(true);
    await new Promise(r => setTimeout(r, 650)); setBusy(false);

    // during a walkthrough: answer in the card, or take a detour to an earlier moment
    if (w && where === "card" && /four|frames|reverse|code|countdown|back|earlier/.test(t)) {
      const rects = await reader.current!.findRects(65, "countdown(n-1)");
      const y = rects?.[0]?.[1] ?? 0.4;
      setWalk({ ...w, detour: true });
      setFocus(rects ? { page: 65, rects } : null);
      const body = <p>Because each call is still waiting. <code>countdown(3)</code> can't finish until <code>countdown(2)</code> returns, and so on. This line is where each one waits. So four calls (n = 3, 2, 1, 0) are alive at once: four frames.</p>;
      log("tutor", body);
      setCard({ id: uid(), kind: "answer", page: 65, y, title: "Back to the code for a moment", body: <><QA q={text} a={null} />{body}</>, actions: [{ label: `Back to step ${w.i + 1}`, primary: true, run: () => goStep(w.i) }] });
      reader.current!.goToPage(65, { yFrac: y, smooth: true });
      return;
    }
    if (w && where === "card") {
      if (/quiz/.test(t)) return answerInCard(<p>What does <code>countdown(0)</code> print, and does it make a recursive call?</p>, { suggestions: ["It prints Blastoff! and stops"] });
      if (/blastoff|stops/.test(t)) return answerInCard(<p>Exactly: that's the base case. Press <b>Next</b> or end the walkthrough; I'll save it to your notebook.</p>);
      return answerInCard(<p>Good question. Here it means: each call handles one number and hands a <i>smaller</i> problem to the next call, until the base case stops it. Press <b>Next</b> when ready.</p>);
    }

    if (/short|brief|tired/.test(t)) return where === "card" ? answerInCard(<p>Okay, short answers from now on.</p>) : log("tutor", <p>Okay, short answers from now on. Say “explain more” any time.</p>);
    if (/note/.test(t)) {
      const rects = await reader.current!.findRects(66, "The bottom of the stack");
      const n: Note = { id: uid(), title: "Base cases", meta: "Written by the tutor · attached to p. 66", page: 66, markerY: rects?.[0]?.[1] ?? 0.5, excerpt: "A base case is an input the function answers without calling itself.",
        html: `<div data-tutor><p>A recursive function must have a <strong>base case</strong>: an input it answers without calling itself ${cite(66, BASE_CASE)}.</p><p>In <code>countdown(n)</code> it's <code>n &lt;= 0</code>. Every call must move <em>towards</em> it, e.g. <code>n-1</code>.</p></div>` };
      setNotes(ns => [...ns, n]);
      appendToNotebook("Chapter 5", n.html.replace("<div data-tutor>", `<div data-tutor><h3>${escA(n.title)}</h3>`));
      did(<>Created note <button className="text-indigo-600 hover:underline" onClick={() => openNote(n.id)}>Base cases</button>, in the margin of p. 66</>, () => setNotes(ns => ns.filter(x => x.id !== n.id)));
      return answerInCard(<p>Done. It's in the margin of p. 66 and in your Chapter 5 notebook.</p>);
    }
    if (quotes.length || /explain|base case|mean/.test(t)) {
      const h = await tutorHighlight(66, BASE_CASE);
      const body = <><p>{quotes.length > 1 ? "Both passages are about the same thing: " : ""}a recursive function needs a case where it <b>stops calling itself</b>. In <code>countdown</code> that's <code>n &lt;= 0</code>.</p><p>The book names it here, on the next page.</p></>;
      if (h) {
        await moveTo(66, h.rects[0][1]); reader.current!.flash(h.id);
        did(<>Highlighted “the base case” on <Cite page={66} onClick={() => moveTo(66, h.rects[0][1])} /></>, () => deleteHighlight(h.id));
      }
      log("tutor", body);
      if (where === "card") setCard({ id: uid(), kind: "answer", page: 66, y: h?.rects[0][1] ?? 0.4, quotes, body: <><QA q={text} a={null} />{body}</>, suggestions: ["It would recurse forever?", "Make me a note on base cases", "Take me through §5.8"] });
      else log("tutor", <p>Quick check: what happens if the base case is missing?</p>);
      return;
    }
    if (/forever/.test(t)) return answerInCard(<p>Right. Python stops it with “maximum recursion depth exceeded”, §5.10 on p. 67. I've noted in your memory that base cases are clearer now.</p>);
    if (/start/.test(t)) return answerInCard(<p>Skim §5.1–5.7, you know most of it. Then let me take you through §5.8 <i>Recursion</i> step by step.</p>, { suggestions: ["Take me through §5.8"] });
    return answerInCard(<p className="text-stone-600">This is a scripted tutor. Try “explain this”, “take me through §5.8”, “make me a note”, or “keep it short”.</p>);
  };

  const onAsk = (q: Quote, y: number) => {
    const c = cardRef.current;
    if (c?.kind === "ask") setCard({ ...c, quotes: [...(c.quotes ?? []), q] });
    else setCard({ id: uid(), kind: "ask", page: q.page, y, quotes: [q] });
    if (place.view !== "book") openBook();
  };

  const cardNode = card && (
    <MarginCard key={card.id} card={card} narrow={narrow}
      stepLabel={walk && card.kind === "step" ? `Step ${walk.i + 1} of ${STEPS.length}` : walk && card.kind === "answer" ? "Detour" : undefined}
      onSend={t => send(t, "card")}
      onClose={() => { if (walk) endWalk(); else setCard(null); setFocus(f => (walk ? null : f)); }}
      onRemoveQuote={i => setCard(c => c && { ...c, quotes: c.quotes?.filter((_, j) => j !== i) })} />
  );

  useEffect(() => {
    log("tutor", <p>You're at the start of chapter 5, <i>Conditionals and recursion</i>. Recursion starts on p. 65; I can take you through it step by step.</p>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const memory: Note = { id: "memory", title: "What the tutor knows about you", meta: "MEMORY.md · you can edit it; the tutor keeps it tidy", mine: true,
    html: `<h2>Goal</h2><p>Finish chapters 5–8 by January, exercises by hand.</p><h2>How I learn</h2><ul><li><p>Short explanation first, then one example.</p></li><li><p>Show me in the book rather than in chat.</p></li></ul><h2>Concepts</h2><ul><li><p>Functions: solid</p></li><li><p>Conditionals: solid</p></li><li><p>Recursion: new; base cases unclear</p></li></ul>` };
  const [memNote, setMemNote] = useState<Note | null>(null);
  const shownNote = place.view === "note" ? (place.ref === "memory" ? (memNote ?? memory) : notes.find(n => n.id === place.ref)) : null;
  const nbNote = notebook ? notes.find(n => n.id === `nb-${notebook.chapter.label}`) : null;
  const patchNote = (id: string, patch: Partial<Note>) => { if (id === "memory") setMemNote(m => ({ ...(m ?? memory), ...patch })); else setNotes(ns => ns.map(n => (n.id === id ? { ...n, ...patch } : n))); };
  const dockNote = dock ? notes.find(n => n.id === dock) ?? null : null;

  // citations in notes open the passage; from a full-screen note there's a smooth way back
  bridge.currentPage = () => reader.current?.currentPage() ?? page;
  bridge.cite = async (p: number, quote: string) => {
    const from = place;
    if (from.view !== "book") openBook();
    await frames(3);
    const rects = quote ? await reader.current?.findRects(p, quote) : null;
    reader.current?.goToPage(p, { yFrac: rects?.[0]?.[1], smooth: true });
    if (rects?.length) { setFocus({ page: p, rects }); setTimeout(() => setFocus(f => (f && f.page === p && !walkRef.current ? null : f)), 2600); }
    if (from.view === "note" || from.view === "notebook") setRet({ label: from.view === "notebook" ? `Back to ${from.title}` : `Back to ${from.title}`, sticky: true, run: () => { setRet(null); if (from.view === "notebook" && notebook) openNotebook(notebook.chapter); else go(from); } });
  };
  const curChapter = chapterOf(page);
  const isBookmarked = bookmarks.includes(page);

  // ---------- chrome ----------
  const homeBtn = <Tip label="Home"><Button size="icon-sm" onClick={() => go({ view: "home", title: "Home" })} aria-label="Home"><HomeIcon /></Button></Tip>;
  const switcher = <Switcher current={place.view === "book" ? { view: "book", ref: "tp2", title: "Think Python" } : place} items={switchItems} recent={recent} onPick={pick} />;
  const chatBtn = <Tip label="Conversation (⌘J)"><Button size="icon-sm" variant={chatOpen ? "subtle" : "ghost"} onClick={() => setChatOpen(o => !o)} aria-label="Conversation" id="chat-toggle"><MessageSquare /></Button></Tip>;
  const bookRight = (
    <>
      {curChapter && <Tip label={`${curChapter.label} notebook`}><Button size="sm" onClick={() => openNotebook(curChapter)} id="notebook-btn" className="max-lg:px-1.5"><BookText /><span className="max-lg:hidden">Notebook</span></Button></Tip>}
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
      {chatBtn}
      <Tip label={focusMode ? "Exit focus (Esc)" : "Focus mode"}><Button size="icon-sm" id="focus-btn" onClick={() => { setFocusMode(f => !f); if (!focusMode) setChatOpen(false); }} aria-label="Focus mode">{focusMode ? <Minimize2 /> : <Maximize2 />}</Button></Tip>
    </>
  );
  const appBar = (right?: ReactNode) => (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 bg-white px-2">{homeBtn}{switcher}<div className="flex-1" />{right}{chatBtn}</div>
  );

  const layer = (shown: boolean, from: "up" | "right", children: ReactNode, id?: string) => (
    <div id={id} aria-hidden={!shown} className={cn("absolute inset-0 z-40 flex flex-col bg-stone-50 transition-[opacity,transform,visibility] duration-300 ease-out",
      shown ? "visible translate-x-0 translate-y-0 opacity-100" : cn("invisible pointer-events-none opacity-0", from === "up" ? "translate-y-3" : "translate-x-10"))}>{children}</div>
  );

  return (
    <TooltipProvider>
      <div className="flex h-full">
        <main className="relative min-w-0 flex-1">
          {/* the book is always underneath, so coming back lands on the exact same spot */}
          {book ? (
            <div className="absolute inset-0">
              <Reader ref={reader} book={book} startPage={START} highlights={highlights} notes={notes} drawings={drawings}
                focus={focus} card={card && cardNode ? { page: card.page, node: cardNode } : null}
                chapters={chapters} notebookCount={notebookCount} askOpen={card?.kind === "ask"} focusMode={focusMode}
                barLeft={<>{homeBtn}{switcher}</>} barRight={bookRight}
                onAddHighlight={addHighlight} onUpdateHighlight={updateHighlight} onDeleteHighlight={deleteHighlight}
                onAsk={onAsk} onOpenNote={openNote} onOpenNotebook={openNotebook} onPageChange={setPage}
                onSwipe={walk ? stepBy : null} onLayout={setNarrow}
                onAddToNote={dockNote ? q => dockRef.current?.addQuote(q) : null} addToLabel={dockNote?.kind === "notebook" ? "Add to notebook" : "Add to note"} />
            </div>
          ) : <div className="flex h-full items-center justify-center text-stone-400">Loading book…</div>}

          {layer(place.view === "home", "up", <>{appBar()}<Home book={book} lastPage={page} notes={notes} onOpenBook={openBook} onOpenNote={openNote} onOpenMap={openMap}
            onNewNote={() => { const n: Note = { id: uid(), title: "Untitled note", meta: "Yours · not attached", html: "<p></p>", mine: true }; setNotes(ns => [...ns, n]); setTimeout(() => openNote(n.id)); }}
            onOpenMemory={() => go({ view: "note", ref: "memory", title: "Memory" })} onMock={() => setToast("Not in this sketch")} /></>, "layer-home")}

          {layer(place.view === "note" && !!shownNote, "right", shownNote && <>
            <div className="min-h-0 flex-1">
              <NoteView note={shownNote} docked={false} onChange={patch => patchNote(shownNote.id, patch)} right={chatBtn}
                top={<>{homeBtn}{switcher}{shownNote.page ? <button onClick={() => bridge.cite(shownNote.page!, "")} className="ml-1 h-8 rounded-md px-2 text-[13px] text-indigo-600 hover:bg-stone-100 max-md:hidden">Show in the book, p. {shownNote.page}</button> : null}</>}
                onDock={() => { setDock(shownNote.id); openBook(); }} onUndock={() => setDock(null)} />
            </div></>, "layer-note")}

          {layer(place.view === "notebook" && !!nbNote, "right", place.view === "notebook" && nbNote && notebook && (
            <NoteView note={nbNote} docked={false} onChange={patch => patchNote(nbNote.id, patch)}
              right={chatBtn}
              top={<>{homeBtn}{switcher}<button id="notebook-back" onClick={openBook} className="ml-1 flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-stone-600 hover:bg-stone-100"><ChevronLeft className="size-4" />Back to p. {notebook.returnPage}</button></>}
              onDock={() => { setDock(nbNote.id); openBook(); }} onUndock={() => setDock(null)} />
          ), "layer-notebook")}

          {mapMounted && layer(place.view === "map", "up", <>{appBar()}
            <div className="min-h-0 flex-1">
              <Suspense fallback={<div className="flex h-full items-center justify-center text-stone-400">Loading Excalidraw…</div>}>
                <MapView name={mapName} onOpenMap={openMap} onOpenPage={async (p, q) => {
                  const from = mapName; openBook(); await frames(3);
                  const h = q ? await tutorHighlight(p, q) : null;
                  reader.current?.goToPage(p, { yFrac: h?.rects[0][1], smooth: true }); if (h) reader.current?.flash(h.id);
                  setRet({ label: "Back to map", run: () => { openMap(from); setRet(null); }, sticky: true });
                }} />
              </Suspense>
            </div></>, "layer-map")}

          {/* floating: walkthrough controls, tutor nudge, return chip */}
          {place.view === "book" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2">
              {ret && (
                <div id="return-chip" className="card-in pointer-events-auto flex items-center gap-1 rounded-full border border-stone-200 bg-white py-1 pl-1 pr-1.5 text-[13px] shadow-lg">
                  <button onClick={ret.run} className="flex items-center gap-1.5 rounded-full px-3 py-1 font-medium text-stone-800 hover:bg-stone-100"><ChevronLeft className="size-4" />{ret.label}</button>
                  <button aria-label="Dismiss" onClick={() => setRet(null)} className="rounded-full p-1 text-stone-400 hover:bg-stone-100"><X className="size-3.5" /></button>
                </div>
              )}
              {walk ? (
                <div id="walk-bar" className="card-in pointer-events-auto flex items-center gap-1 rounded-full border border-stone-200 bg-white/95 p-1 text-[13px] shadow-[0_8px_30px_rgba(0,0,0,0.12)] backdrop-blur">
                  <span className="flex items-center gap-1.5 pl-2.5 pr-1 font-medium text-violet-700"><Sparkles className="size-3.5" />Walkthrough</span>
                  <Button size="icon-sm" className="rounded-full" aria-label="Previous step" id="walk-prev" disabled={walk.i === 0 && !walk.detour} onClick={() => stepBy(-1)}><ChevronLeft /></Button>
                  <span className="min-w-[78px] text-center tabular-nums text-stone-600" id="walk-count">{walk.detour ? "Detour" : `Step ${walk.i + 1} of ${STEPS.length}`}</span>
                  <Button size="icon-sm" className="rounded-full" aria-label="Next step" id="walk-next" onClick={() => stepBy(1)}><ChevronRight /></Button>
                  <div className="mx-0.5 h-5 w-px bg-stone-200" />
                  <button className="rounded-full px-3 py-1 hover:bg-stone-100" onClick={() => (document.getElementById("card-input") as HTMLTextAreaElement | null)?.focus()}>Ask</button>
                  <button id="walk-end" className="rounded-full px-3 py-1 text-stone-500 hover:bg-stone-100" onClick={endWalk}>End</button>
                </div>
              ) : nudge && !card && (
                <div id="nudge" className="card-in pointer-events-auto flex items-center gap-1 rounded-full border border-violet-200 bg-white py-1 pl-1 pr-1.5 text-[13px] shadow-lg">
                  <button id="start-walk" onClick={startWalk} className="flex items-center gap-1.5 rounded-full px-3 py-1 font-medium text-violet-700 hover:bg-violet-50"><Sparkles className="size-3.5" />Take me through §5.8 Recursion</button>
                  <button aria-label="Dismiss" onClick={() => setNudge(false)} className="rounded-full p-1 text-stone-400 hover:bg-stone-100"><X className="size-3.5" /></button>
                </div>
              )}
            </div>
          )}
        </main>
        {dockNote && place.view === "book" && (
          <div className="card-in w-[min(44vw,460px)] shrink-0">
            <NoteView ref={dockRef} note={dockNote} docked onChange={patch => patchNote(dockNote.id, patch)} onDock={() => {}} onUndock={() => setDock(null)}
              top={<span className="truncate text-[12.5px] text-stone-500">Beside the book · select text to add it here</span>} />
          </div>
        )}
        {chatOpen && <Tutor items={chat} busy={busy} onSend={t => send(t, "chat")} onClose={() => setChatOpen(false)} />}

        {toast && <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-stone-900 px-4 py-2 text-[13px] text-white shadow-lg">{toast}</div>}
      </div>
    </TooltipProvider>
  );
}

function QA({ q, a }: { q: string; a: ReactNode }) {
  return <div className="mt-2.5 border-t border-stone-100 pt-2.5"><p className="text-[12.5px] text-stone-500">You: {q}</p>{a && <div className="mt-1">{a}</div>}</div>;
}
