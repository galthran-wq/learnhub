import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, FileText, Home as HomeIcon, Map as MapIcon, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Home } from "@/components/Home";
import { Reader, type ReaderHandle } from "@/components/Reader";
import { Cite, Suggest, Tutor } from "@/components/Tutor";
import { loadBook, type Book } from "@/lib/pdf";
import { cn, uid } from "@/lib/utils";
import type { ChatItem, Highlight, Note, Tab } from "@/types";

const MapView = lazy(() => import("@/components/MapView"));
const BOOK_URL = new URL("../../books/thinkpython2.pdf", document.baseURI).href;
const START = 65;

export default function App() {
  const [book, setBook] = useState<Book | null>(null);
  const [view, setView] = useState<"home" | "book" | "note" | "map">("home");
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [bookOpened, setBookOpened] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [notes, setNotes] = useState<Note[]>(() => [
    { id: "n-ch4", title: "Chapter 4 summary", meta: "Written by the tutor · attached to p. 51", body: <><p>The turtle chapter is about <b>interface design</b>: encapsulate, generalise, then refactor.</p><p>Keep docstrings short: say what a function does, not how.</p></> },
  ]);
  const [mapName, setMapName] = useState("overview");
  const [tutorOpen, setTutorOpen] = useState(() => !matchMedia("(max-width: 1023px)").matches);
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [quote, setQuote] = useState<{ text: string; page: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastPage, setLastPage] = useState(START);
  const [toast, setToast] = useState<string | null>(null);
  const reader = useRef<ReaderHandle>(null);
  const hlRef = useRef(highlights); hlRef.current = highlights;

  useEffect(() => { loadBook(BOOK_URL).then(setBook).catch(e => setToast("Could not load the PDF: " + e.message)); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); }, [toast]);

  // ---------- tabs ----------
  const openTab = (tab: Tab, v: typeof view) => { setTabs(ts => (ts.find(t => t.id === tab.id) ? ts.map(t => (t.id === tab.id ? tab : t)) : [...ts, tab])); setActive(tab.id); setView(v); };
  const openBook = () => { setBookOpened(true); openTab({ id: "book", kind: "book", title: "Think Python" }, "book"); };
  const openNote = (id: string) => { const n = notesRef.current.find(n => n.id === id); if (n) openTab({ id: "note-" + id, kind: "note", ref: id, title: n.title }, "note"); };
  const openMap = (name: string) => { setMapName(name); openTab({ id: "map", kind: "map", title: name === "ch5" ? "Map · Chapter 5" : "Map · Overview" }, "map"); };
  const closeTab = (id: string) => { setTabs(ts => ts.filter(t => t.id !== id)); if (active === id) { setActive(null); setView("home"); } };
  const notesRef = useRef(notes); notesRef.current = notes;
  const activeTab = tabs.find(t => t.id === active);

  // ---------- highlights ----------
  const addHighlight = useCallback((h: Omit<Highlight, "id">) => { const full = { ...h, id: uid() }; setHighlights(hs => [...hs, full]); return full; }, []);
  const updateHighlight = useCallback((id: string, patch: Partial<Highlight>) => setHighlights(hs => hs.map(h => (h.id === id ? { ...h, ...patch } : h))), []);
  const deleteHighlight = useCallback((id: string) => setHighlights(hs => hs.filter(h => h.id !== id)), []);

  // ---------- tutor actions ----------
  const frame = () => new Promise(r => setTimeout(r, 80));
  const ensureBook = async () => { openBook(); await frame(); await frame(); };
  const tutorHighlight = async (page: number, phrase: string) => {
    await ensureBook(); const r = reader.current!;
    const range = await r.findRange(page, phrase); if (!range) return null;
    const rects = r.rectsFromRange(range, page); if (!rects.length) return null;
    return addHighlight({ page, rects, color: "yellow", note: "", text: range.toString().replace(/\s+/g, " ").trim(), author: "tutor" });
  };
  const showPassage = async (page: number, phrase?: string | null) => {
    const h = phrase ? (hlRef.current.find(x => x.page === page && x.author === "tutor" && x.text.replace(/\s/g, "").includes(phrase.replace(/\s/g, "").slice(0, 20))) ?? (await tutorHighlight(page, phrase))) : null;
    await ensureBook(); await frame();
    reader.current!.goToPage(page, { yFrac: h ? h.rects[0][1] : 0 });
    if (h) reader.current!.flash(h.id);
  };
  const say = (content: ReactNode) => setChat(c => [...c, { id: uid(), role: "tutor", content }]);
  const did = (content: ReactNode, undo?: () => void) => {
    const id = uid();
    setChat(c => [...c, { id, role: "action", content, undo: undo ? () => { undo(); setChat(cc => cc.map(x => (x.id === id ? { ...x, undone: true } : x))); } : undefined }]);
  };

  const quoteRef = useRef(quote); quoteRef.current = quote;
  const send = (text: string) => {
    const q = quoteRef.current; setQuote(null);
    setChat(c => [...c, { id: uid(), role: "user", content: text, quote: q ?? undefined }]);
    setBusy(true); setTimeout(() => { setBusy(false); reply(text.toLowerCase(), q); }, 750);
  };

  const reply = async (t: string, q: typeof quote) => {
    if (t.includes("note")) {
      await ensureBook();
      const r = await reader.current!.findRange(66, "The bottom of the stack");
      const markerY = r ? reader.current!.rectsFromRange(r, 66)[0]?.[1] ?? 0.5 : 0.5;
      const n: Note = { id: uid(), title: "Base cases", meta: "Written by the tutor · attached to p. 66", page: 66, markerY,
        body: <><p>A recursive function must have a <b>base case</b>: an input it answers without calling itself (<Cite page={66} onClick={() => showPassage(66, "The bottom of the stack, where n=0, is called the base case")} />).</p><ul className="my-3 list-disc space-y-1 pl-5"><li>In <code>countdown(n)</code> the base case is <code>n &lt;= 0</code>.</li><li>Every recursive call must move <i>towards</i> it, e.g. <code>n-1</code>.</li><li>Missing or unreachable base case means infinite recursion; Python stops at about 1000 frames.</li></ul><p><b>Try:</b> draw the stack diagram for <code>print_n('Hello', 2)</code> by hand.</p></> };
      setNotes(ns => [...ns, n]);
      say(<p>Done. It's attached to p. 66, with a marker in the margin.</p>);
      did(<>Created note <button className="text-indigo-600 hover:underline" onClick={() => openNote(n.id)}>Base cases</button></>, () => { setNotes(ns => ns.filter(x => x.id !== n.id)); setTabs(ts => ts.filter(x => x.ref !== n.id)); });
      return;
    }
    if (q || t.includes("explain") || t.includes("base case")) {
      say(<><p>A recursive function needs a case where it <b>stops calling itself</b>. In <code>countdown</code> that's <code>n &lt;= 0</code>: it prints “Blastoff!” and returns instead of recursing.</p><p>The book names it on the next page. I've highlighted it and taken you there.</p></>);
      const before = bookOpened ? reader.current?.scrollTop() ?? 0 : 0;
      const phrase = "The bottom of the stack, where n=0, is called the base case";
      const h = await tutorHighlight(66, phrase);
      if (h) {
        await frame(); reader.current!.goToPage(66, { yFrac: h.rects[0][1] }); reader.current!.flash(h.id);
        did(<>Highlighted “the base case” on <Cite page={66} onClick={() => showPassage(66, phrase)} /></>, () => deleteHighlight(h.id));
        did(<>Moved your view to p. 66</>, () => reader.current?.setScrollTop(before));
      }
      say(<><p>Quick check: what would happen to <code>countdown</code> if the base case were missing?</p><Suggest items={["It would recurse forever", "Make me a note on base cases"]} onPick={send} /></>);
      return;
    }
    if (t.includes("forever")) {
      say(<p>Right. Python stops it with “maximum recursion depth exceeded”; that's §5.10 on <Cite page={67} onClick={() => showPassage(67, "review your function to confirm that there is a base case")} />. I've noted in your memory that base cases are clearer now.</p>);
      did(<>Updated your memory: base cases improving</>, () => {});
      return;
    }
    if (t.includes("start")) {
      say(<p>Skim §5.1–5.7, you know most of it from chapter 4. Then read §5.8 <i>Recursion</i> on <Cite page={65} onClick={() => showPassage(65, "A function that calls itself is recursive")} /> slowly, and do the stack-diagram exercise on p. 66 by hand before moving on.</p>);
      return;
    }
    if (t.includes("quiz")) { say(<p>Question 1 of 3: what's the difference between a <i>parameter</i> and an <i>argument</i>? Answer in your own words.</p>); return; }
    say(<p className="text-stone-600">This is a scripted tutor. The real one answers from the page you're on and cites it, like <Cite page={65} onClick={() => showPassage(65, "A function that calls itself is recursive")} />.</p>);
  };

  useEffect(() => {
    say(<><p>You're at the start of chapter 5, <i>Conditionals and recursion</i>. Functions felt solid last time; recursion starts on p. 65.</p><Suggest items={["Where should I start?", "Quiz me on chapter 4"]} onPick={send} /></>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ask = (q: { text: string; page: number }) => { setQuote(q); setTutorOpen(true); };

  // keyboard: ⌘J toggles the tutor
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { e.preventDefault(); setTutorOpen(o => !o); } };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, []);

  const memory: Note = { id: "memory", title: "What the tutor knows about you", meta: "MEMORY.md · you can edit it; the tutor keeps it tidy", mine: true,
    body: <><p><b>Goal.</b> Finish chapters 5–8 by January, exercises by hand.</p><p><b>How I learn.</b> Short explanation first, then one example. Quiz me at the end of a section.</p><p><b>Concepts.</b> Functions: solid. Conditionals: solid. Recursion: new; base cases unclear.</p></> };
  const shownNote = activeTab?.kind === "note" ? (activeTab.ref === "memory" ? memory : notes.find(n => n.id === activeTab.ref)) : null;
  const tabIcon = (t: Tab) => (t.kind === "book" ? <BookOpen /> : t.kind === "map" ? <MapIcon /> : <FileText />);

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col">
        <header className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 bg-white px-2">
          <Button size="sm" variant={view === "home" ? "subtle" : "ghost"} onClick={() => { setView("home"); setActive(null); }} className="font-semibold text-stone-900"><HomeIcon />learnhub</Button>
          <div className="mx-1 h-5 w-px bg-stone-200" />
          <nav className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]">
            {tabs.map(t => (
              <div key={t.id} className={cn("group flex h-8 shrink-0 items-center rounded-md pl-2.5 pr-1 text-[13px] [&_svg]:size-3.5", t.id === active ? "bg-stone-100 text-stone-900" : "text-stone-500 hover:bg-stone-50")}>
                <button className="flex items-center gap-1.5" onClick={() => (t.kind === "book" ? openBook() : t.kind === "map" ? openMap(mapName) : t.ref === "memory" ? openTab(t, "note") : openNote(t.ref!))}>{tabIcon(t)}{t.title}</button>
                <button aria-label="Close tab" onClick={() => closeTab(t.id)} className="ml-1 rounded p-0.5 text-stone-400 opacity-0 hover:bg-stone-200 hover:text-stone-700 group-hover:opacity-100 max-lg:opacity-100"><X /></button>
              </div>
            ))}
          </nav>
          <Button size="sm" variant={tutorOpen ? "subtle" : "outline"} onClick={() => setTutorOpen(o => !o)}><Sparkles className="text-violet-600" />Tutor</Button>
        </header>

        <main className="relative flex min-h-0 flex-1">
          <div className="min-w-0 flex-1">
            {view === "home" && <Home book={book} lastPage={lastPage} notes={notes} onOpenBook={openBook} onOpenNote={openNote} onOpenMap={openMap}
              onNewNote={() => { const n: Note = { id: uid(), title: "Untitled note", meta: "Yours · not attached", body: <p className="text-stone-400">Start typing.</p>, mine: true }; setNotes(ns => [...ns, n]); setTimeout(() => openNote(n.id)); }}
              onOpenMemory={() => openTab({ id: "note-memory", kind: "note", ref: "memory", title: "Memory" }, "note")} onMock={() => setToast("Not in this sketch")} />}
            {bookOpened && book && (
              <div className={cn("h-full", view !== "book" && "hidden")}>
                <Reader ref={reader} book={book} startPage={START} highlights={highlights} notes={notes}
                  onAddHighlight={addHighlight} onUpdateHighlight={updateHighlight} onDeleteHighlight={deleteHighlight}
                  onAsk={ask} onOpenNote={openNote} onPageChange={setLastPage} />
              </div>
            )}
            {view === "book" && !book && <div className="flex h-full items-center justify-center text-stone-400">Loading book…</div>}
            {view === "note" && shownNote && (
              <div className="h-full overflow-auto bg-white">
                <article className="mx-auto max-w-2xl px-8 pb-24 pt-12 text-[15.5px] leading-[1.7] [&_code]:rounded [&_code]:bg-stone-100 [&_code]:px-1 [&_code]:text-[14px] [&_p+p]:mt-3">
                  <h1 className="text-[28px] font-semibold tracking-tight" contentEditable={!!shownNote.mine} suppressContentEditableWarning>{shownNote.title}</h1>
                  <div className="mb-7 mt-1 text-[13px] text-stone-500">{shownNote.meta}</div>
                  <div contentEditable suppressContentEditableWarning className="outline-none">{shownNote.body}</div>
                </article>
              </div>
            )}
            {view === "map" && (
              <Suspense fallback={<div className="flex h-full items-center justify-center text-stone-400">Loading Excalidraw…</div>}>
                <MapView name={mapName} onOpenMap={openMap} onOpenPage={(p, q) => showPassage(p, q)} />
              </Suspense>
            )}
          </div>
          {tutorOpen && <Tutor items={chat} quote={quote} busy={busy} onClearQuote={() => setQuote(null)} onSend={send} onClose={() => setTutorOpen(false)} />}
        </main>

        {toast && <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-stone-900 px-4 py-2 text-[13px] text-white shadow-lg">{toast}</div>}
        {view === "home" && <div className="fixed bottom-3 left-3 z-40 rounded-md border border-stone-200 bg-white/90 px-2.5 py-1 text-[11.5px] text-stone-500 shadow-sm backdrop-blur">
          Sketch v3 · scripted tutor, nothing is saved · Pencil writes on pages (mouse: hold Alt)
        </div>}
      </div>
    </TooltipProvider>
  );
}
