// PC workspace (spec 12): the tab bar on top, one or two tabs on screen side by side (draggable divider, swap), each
// with its own back pill; the chat docked on the right or floating over the content; full screen hides the chrome.
// The URL follows the focused tab (contract routes). Every tab's content is a child of one container, in a stable
// order, so switching, swapping or moving a tab between sides never remounts it (readers keep their place).
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, MessageSquare, Minimize2, X } from "lucide-react";
import type { Route } from "@/lib/router";
import { go, href } from "@/lib/router";
import { ProjectProvider, useProject, viewTitle } from "@/lib/project";
import { useStudyCommands } from "@/lib/studyCommands";
import { chat, chatModel, loadChats, newChat, openChat, setChatOpen, setChatProject, setCurrentNotebookGetter, setCurrentSourceGetter, setModel } from "@/lib/chat";
import { openJobs, watchJobs } from "@/lib/notebooks";
import { keyLabel, registerCommands, type Command } from "@/lib/commands";
import { fromLabel } from "@/lib/labels";
import { coarse } from "@/lib/host";
import { native } from "@/lib/nativeBridge";
import { useStore } from "@/lib/store";
import { activeReader, registerClientTools, reportViewState } from "@/lib/tools";
import { chatDock, setFsChat, setFullscreen, toggleDock, toggleFullscreen, toggleTutor, ui } from "@/lib/ui";
import {
  activePane, closePane, closeTab, duplicateTab, enterProject, HOME, openInTab, placeTab, readers, selectTabIndex, setFocus, setSplit, shownTabs, stepTab, swapPanes,
  toggleSplit, useLayout, ws, type Pane, type View,
} from "@/lib/workspace";
import { cn, shortDate } from "@/lib/utils";
import { addRecent, openSwitcher, Palette, togglePalette } from "./Switcher";
import { ChatPanel } from "./chat/ChatPanel";
import { logout, newNotebook, openSettings, ProjectHome } from "./ProjectHome";
import { JobsPanel } from "./JobsPanel";
import { NotebookView } from "./NotebookView";
import { BackPill } from "./BackPill";
import { CollectionView } from "./CollectionView";
import { Gone } from "./Gone";
import { Button, Empty, NotFound, Spinner, Tip } from "./ui";
import { Reader } from "./reader/Reader";
import { NoteView } from "./notes/NoteView";
import { PaneBar } from "./PaneBar";
import { Shortcuts, shortcutsOpen } from "./Shortcuts";
import { TabBar, tabDrag } from "./TabBar";

const MapView = lazy(() => import("@/map/MapView"));

export function viewFromRoute(r: Route): View {
  switch (r.name) {
    case "read": return { kind: "source", source: r.source, page: r.page };
    case "note": return { kind: "note", path: r.path };
    case "map": return { kind: "map", path: r.path };
    case "notebook": return { kind: "notebook", path: r.path };
    case "collection": return { kind: "collection", name: r.collection };
    default: return { kind: "home" };
  }
}
function routeFromView(project: string, v: View): Route {
  switch (v.kind) {
    case "source": return { name: "read", project, source: v.source, page: v.page };
    case "note": return { name: "note", project, path: v.path };
    case "map": return { name: "map", project, path: v.path };
    case "notebook": return { name: "notebook", project, path: v.path };
    case "collection": return { name: "collection", project, collection: v.name };
    default: return { name: "project", project };
  }
}

export function Workspace({ route }: { route: Route }) {
  const project = (route as { project: string }).project;
  return <ProjectProvider project={project}><WorkspaceInner route={route} project={project} /></ProjectProvider>;
}

/** A text field or an editor has the keyboard: single-key shortcuts (F, Esc) stand back. */
const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input,textarea,select,[contenteditable=true],[contenteditable=''],.ProseMirror");

function WorkspaceInner({ route, project }: { route: Route; project: string }) {
  const d = useProject();
  const layout = useLayout();
  const chatOpen = useStore(chat, (c) => c.open);
  const { fullscreen, fsChat } = useStore(ui);
  const dockMode = useStore(chatDock, (c) => c.mode);

  // route -> layout (chat routes keep the layout and open the chat panel). A URL this workspace wrote itself
  // (layout -> URL below) is skipped: by the time its route arrives the layout may have moved on (a back jump,
  // the reader's debounced page report), and replaying that older page would jump the reader away again.
  const written = useRef("");
  useEffect(() => {
    const self = route.name !== "chat" && !!written.current && href(route) === written.current;
    written.current = "";
    if (self) return;
    setChatProject(project);
    if (route.name === "chat") {
      if (ws.get().project !== project) enterProject(project, { kind: "home" });
      setChatOpen(true);
      if (route.chatId) void openChat(route.chatId);
      return;
    }
    enterProject(project, viewFromRoute(route));
  }, [project, JSON.stringify(route)]); // eslint-disable-line react-hooks/exhaustive-deps

  // layout -> URL (push when the focused tab changes, replace for page moves)
  const lastKey = useRef("");
  useEffect(() => {
    if (route.name === "chat" && lastKey.current === "") { lastKey.current = "chat"; return; }
    if (ws.get().project !== project) return;
    const v = activePane().view; // fresh: the route effect above may have changed the layout in this commit
    const url = href(routeFromView(project, v));
    const k = v.kind === "source" ? `s:${v.source}` : JSON.stringify(v);
    const cur = location.pathname + location.search;
    if (url !== cur.replace(/[?&]host=ipad/, "")) { written.current = url; go(url, { replace: k === lastKey.current }); }
    lastKey.current = k;
    addRecent(project, v);
    document.title = `${viewTitle(d, v)} · learnhub`;
  }, [layout, project, d.sources]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => registerClientTools(project), [project]);
  useEffect(() => { watchJobs(project); }, [project]);
  useEffect(() => {
    setCurrentSourceGetter(() => {
      const a = activePane();
      const v = a.view.kind === "source" ? a.view : shownTabs().find((p) => p.view.kind === "source")?.view;
      return v?.kind === "source" ? v.source : undefined;
    });
    setCurrentNotebookGetter(() => { const v = activePane().view; return v.kind === "notebook" ? v.path : undefined; });
    const t = setInterval(reportViewState, 3000);
    return () => clearInterval(t);
  }, []);

  // keyboard (spec 12): ⌘J tutor, ⌘K palette; Alt+1–9, Alt+[ ], Alt+W tabs, Alt+\ split, Alt+J dock/float (matched
  // by KeyboardEvent.code: Option on a Mac types characters); F full screen, Esc leaves it
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && e.code === "KeyJ") { e.preventDefault(); toggleTutor(); return; }
      if (mod && !e.altKey && !e.shiftKey && e.code === "KeyK") { e.preventDefault(); togglePalette(); return; }
      if (mod && !e.altKey && !e.shiftKey && e.key === ",") { e.preventDefault(); openSettings(); return; }
      if (e.altKey && !mod) {
        const m = /^Digit([1-9])$/.exec(e.code);
        if (m && !e.shiftKey) selectTabIndex(Number(m[1]));
        else if (e.code === "BracketLeft") stepTab(-1);
        else if (e.code === "BracketRight") stepTab(1);
        else if (e.code === "KeyW" && !e.shiftKey) closeTab(activePane().id);
        else if (e.code === "Backslash") toggleSplit();
        else if (e.code === "KeyJ" && !e.shiftKey) toggleDock();
        else return;
        e.preventDefault();
        return;
      }
      if (mod || e.altKey || e.defaultPrevented || typing(e.target)) return;
      if (e.key === "?" && !(e.target as HTMLElement)?.closest?.(".excalidraw")) { e.preventDefault(); shortcutsOpen.set((o) => !o); }
      else if (e.code === "KeyF" && !e.shiftKey && !(e.target as HTMLElement)?.closest?.(".excalidraw")) { e.preventDefault(); toggleFullscreen(); }
      else if (e.key === "Escape" && ui.get().fullscreen && !document.querySelector("[data-palette],[data-tab-menu],[role=dialog]")) { e.preventDefault(); setFullscreen(false); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  // the iPad shell forwards ⌘1–9, Ctrl+Tab / ⌘⇧[ ], ⌘W (WKWebView never sees them; contract 11 §iPad bridge)
  useEffect(() => {
    const offs = [
      native.on("tab_select", (p) => { selectTabIndex(Number(p?.index) || 1); return { ok: true }; }),
      native.on("tab_step", (p) => { stepTab(Number(p?.dir) < 0 ? -1 : 1); return { ok: true }; }),
      native.on("tab_close", () => { closeTab(activePane().id); return { ok: true }; }),
    ];
    return () => offs.forEach((f) => f());
  }, []);

  useAppCommands();
  useStudyCommands(project, d.sources);

  const main = useRef<HTMLDivElement>(null);
  const two = layout.sides.length === 2;
  const [handle, setHandle] = useState(false); // the divider's swap/close handle, shown after a tap (touch)
  const handleT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showHandle = () => { setHandle(true); clearTimeout(handleT.current); handleT.current = setTimeout(() => setHandle(false), 3500); };
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const box = main.current!.getBoundingClientRect();
    const x0 = e.clientX;
    let moved = false;
    const min = Math.min(0.45, 320 / box.width); // each side keeps at least 320 px
    const move = (ev: PointerEvent) => { if (Math.abs(ev.clientX - x0) > 4) moved = true; if (moved) setSplit(Math.min(1 - min, Math.max(min, (ev.clientX - box.left) / box.width))); };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); document.body.style.cursor = ""; if (!moved && e.pointerType !== "mouse") showHandle(); };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  // what is mounted: the tabs on screen and the books used most recently (kept alive, hidden), in a stable order
  const order = useRef(new Map<string, number>());
  const alive = useRef<string[]>([]);
  const readyBook = (t: Pane) => t.view.kind === "source" && d.sources?.find((s) => s.id === (t.view as { source: string }).source)?.status === "ready";
  const shown = shownTabs(layout);
  const recentBooks = layout.recent.map((id) => layout.tabs.find((t) => t.id === id)).filter((t): t is Pane => !!t && readyBook(t) && !layout.sides.includes(t.id));
  // notebook tabs stay mounted once shown, until closed: their editor (and the session behind it) lives in the iframe
  const notebooksShown = useRef(new Set<string>());
  for (const t of shown) if (t.view.kind === "notebook") notebooksShown.current.add(t.id);
  for (const id of notebooksShown.current) if (!layout.tabs.some((t) => t.id === id && t.view.kind === "notebook")) notebooksShown.current.delete(id);
  alive.current = [...shown.map((t) => t.id), ...recentBooks.slice(0, KEEP_BOOKS).map((t) => t.id), ...[...notebooksShown.current].filter((id) => !layout.sides.includes(id))];
  for (const id of alive.current) if (!order.current.has(id)) order.current.set(id, order.current.size);
  const mounted = layout.tabs.filter((t) => alive.current.includes(t.id)).sort((a, b) => order.current.get(a.id)! - order.current.get(b.id)!);

  const showChat = fullscreen ? fsChat : chatOpen;
  if (d.info === null) return (
    <NotFound title={`No project called “${project}”`} body="It may have been renamed, or the link is wrong."
      actions={<Button variant="default" data-all-projects onClick={() => go({ name: "projects" })}>All projects</Button>} />
  );
  return (
    <div className="flex h-full flex-col" id="workspace" data-fullscreen={fullscreen ? "" : undefined}>
      {!fullscreen && <TabBar />}
      <div className="relative flex min-h-0 flex-1">
        <main ref={main} className="relative flex min-w-0 flex-1">
          {mounted.map((t) => {
            const side = layout.sides.indexOf(t.id);
            const vis = side >= 0;
            return (
              <section key={t.id} data-tab-panel={t.id} data-pane={vis ? side : undefined} data-pane-kind={vis ? t.view.kind : undefined} data-focused={vis && side === layout.focus ? "" : undefined}
                onPointerDownCapture={vis ? () => setFocus(side) : undefined}
                className={cn("relative min-w-0 flex-col", vis ? "flex" : "hidden", vis && !two && "flex-1")}
                style={vis ? { order: side * 2, width: two ? `${(side === 0 ? layout.split : 1 - layout.split) * 100}%` : undefined } : undefined}>
                <TabContent tab={t} project={project} visible={vis} />
                {vis && <BackPill pane={t} />}
              </section>
            );
          })}
          {two && (
            <div role="separator" aria-orientation="vertical" id="pane-divider" onPointerDown={startDrag} onDoubleClick={() => setSplit(0.5)} style={{ order: 1, touchAction: "none" }}
              className="group relative z-40 w-px shrink-0 cursor-col-resize bg-stone-200 before:absolute before:inset-y-0 before:-left-3 before:w-6 before:content-[''] hover:bg-accent-line" data-handle={handle ? "" : undefined}>
              {/* the split's own controls, on the divider: shown on hover (always with touch) */}
              <div onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
                className={cn("absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 cursor-default flex-col gap-0.5 rounded-full border border-stone-200 bg-white p-0.5 shadow-md transition-opacity",
                  handle ? "opacity-100" : coarse ? "pointer-events-none opacity-0" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100")}>
                <Tip label="Swap sides" side="right"><button data-swap aria-label="Swap sides" onClick={swapPanes} className={cn("flex items-center justify-center rounded-full text-stone-500 hover:bg-stone-100 hover:text-stone-900", coarse ? "size-10" : "size-7")}><ArrowLeftRight className="size-3.5" /></button></Tip>
                <Tip label={`Close split  ${keyLabel("Alt+\\")}`} side="right"><button data-close-pane aria-label="Close split" onClick={() => closePane(1 - layout.focus)} className={cn("flex items-center justify-center rounded-full text-stone-500 hover:bg-stone-100 hover:text-stone-900", coarse ? "size-10" : "size-7")}><X className="size-3.5" /></button></Tip>
              </div>
            </div>
          )}
          <DropZone two={two} split={layout.split} />
        </main>
        {showChat && <ChatPanel project={project} floating={fullscreen || dockMode === "floating"} />}
      </div>
      <Palette onOpen={(v) => openInTab(v)} />
      <JobsPanel />
      <Shortcuts />
      {fullscreen && <FullscreenControls chatShown={showChat} />}
    </div>
  );
}

/** Books kept alive besides the tabs on screen (the most recently used); older ones reopen at their saved spot. */
const KEEP_BOOKS = 4;

/** Where a dragged tab will land: the tinted half of the content. */
function DropZone({ two, split }: { two: boolean; split: number }) {
  const over = useStore(tabDrag, (t) => (t?.over?.kind === "side" ? t.over.side : null));
  if (over === null) return null;
  const left = over === 0 ? 0 : two ? split : 0.5, width = over === 0 ? (two ? split : 0.5) : two ? 1 - split : 0.5;
  return (
    <div data-drop-side={over} className="pointer-events-none absolute inset-y-0 z-50 p-2" style={{ left: `${left * 100}%`, width: `${width * 100}%` }}>
      <div className="flex h-full items-center justify-center rounded-xl border-2 border-dashed border-accent-line bg-accent-soft/70 text-ui font-medium text-accent backdrop-blur-[1px]">
        {over === 0 ? "Show on the left" : "Show on the right"}
      </div>
    </div>
  );
}

/** Full screen: a small control in the top right, shown on mouse movement or a tap, hidden after a moment. */
function FullscreenControls({ chatShown }: { chatShown: boolean }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    let t = setTimeout(() => setShown(false), 2500);
    const wake = () => { setShown(true); clearTimeout(t); t = setTimeout(() => setShown(false), 2500); };
    addEventListener("mousemove", wake);
    addEventListener("pointerdown", wake);
    return () => { clearTimeout(t); removeEventListener("mousemove", wake); removeEventListener("pointerdown", wake); };
  }, []);
  const btn = "flex size-9 items-center justify-center rounded-full text-stone-600 hover:bg-stone-100 hover:text-stone-900";
  return (
    <div data-fs-controls data-shown={shown ? "" : undefined}
      className={cn("fixed right-3 top-3 z-[60] flex items-center gap-0.5 rounded-full border border-stone-200 bg-white/95 p-0.5 shadow-lg backdrop-blur transition-opacity duration-300", shown ? "opacity-100" : "opacity-0 hover:opacity-100 focus-within:opacity-100")}>
      {!chatShown && <button aria-label="Open the tutor" title={`Tutor  ${keyLabel("Mod+J")}`} id="fs-chat" className={btn} onClick={() => setFsChat(true)}><MessageSquare className="size-4" /></button>}
      <button aria-label="Leave full screen" title="Leave full screen  Esc" id="fs-exit" className={btn} onClick={() => setFullscreen(false)}><Minimize2 className="size-4" /></button>
    </div>
  );
}

function TabContent({ tab, project, visible }: { tab: Pane; project: string; visible: boolean }) {
  const d = useProject();
  const v = tab.view;
  if (v.kind === "source") {
    const s = d.sources?.find((x) => x.id === v.source);
    if (s?.status === "ready") return <Reader key={tab.id + v.source} pane={tab} project={project} source={s} active={visible} />;
  }
  if (v.kind === "notebook") return <NotebookView key={tab.id + v.path} pane={tab} project={project} path={v.path} active={visible} />;
  if (!visible) return null;
  return <PaneContent pane={tab} project={project} />;
}

function PaneContent({ pane, project }: { pane: Pane; project: string }) {
  const d = useProject();
  const v = pane.view;
  switch (v.kind) {
    case "home": return <><PaneBar pane={pane} /><div className="min-h-0 flex-1"><ProjectHome pane={pane} /></div></>;
    case "source": {
      const s = d.sources?.find((x) => x.id === v.source);
      if (!d.sources) return <><PaneBar pane={pane} /><Empty><Spinner /></Empty></>;
      if (!s) return <Gone pane={pane} name={v.source} />;
      return <><PaneBar pane={pane} /><Empty>{s.status === "processing" ? <span className="flex items-center gap-2"><Spinner />Preparing the book: reading its pages and contents…</span> : `Could not read this PDF: ${s.error ?? "unknown error"}`}</Empty></>;
    }
    case "note": return <NoteView key={pane.id + v.path} pane={pane} project={project} path={v.path} />;
    case "map": return (
      <Suspense fallback={<><PaneBar pane={pane} /><Empty><Spinner /></Empty></>}>
        <MapView key={pane.id + v.path} pane={pane} project={project} path={v.path} />
      </Suspense>
    );
    case "notebook": return <NotebookView key={pane.id + v.path} pane={pane} project={project} path={v.path} active />;
    case "collection": return <><PaneBar pane={pane} /><div className="min-h-0 flex-1"><CollectionView project={project} name={v.name} paneId={pane.id} /></div></>;
  }
}

/** The workspace's commands for the palette (spec 12); the hotkeys above run the same functions. */
function useAppCommands() {
  useEffect(() => {
    const l = () => ws.get().layout;
    const fs = () => ui.get().fullscreen;
    const notHome = () => activePane().id !== HOME;
    const list: Command[] = [
      { id: "tab.next", group: "Tabs", title: "Next tab", keys: "Alt+]", run: () => stepTab(1) },
      { id: "tab.prev", group: "Tabs", title: "Previous tab", keys: "Alt+[", run: () => stepTab(-1) },
      { id: "tab.close", group: "Tabs", title: "Close tab", keys: "Alt+W", when: notHome, run: () => closeTab(activePane().id) },
      { id: "tab.split", group: "Tabs", title: "Split view", keywords: "side by side two panes", keys: "Alt+\\", when: () => l().sides.length < 2, run: toggleSplit },
      { id: "tab.unsplit", group: "Tabs", title: "Close split", keys: "Alt+\\", when: () => l().sides.length === 2, run: toggleSplit },
      { id: "tab.swap", group: "Tabs", title: "Swap sides", when: () => l().sides.length === 2, run: swapPanes },
      { id: "tab.duplicate", group: "Tabs", title: "Duplicate tab in split", keywords: "same book twice", when: notHome, run: () => { const id = duplicateTab(activePane().id); if (id) placeTab(id, l().sides.length === 2 ? 1 - l().focus : 1); } },
      { id: "view.fullscreen", group: "View", title: "Full screen", keys: "F", when: () => !fs(), run: () => setFullscreen(true) },
      { id: "view.fullscreen.exit", group: "View", title: "Leave full screen", keys: "Esc", when: fs, run: () => setFullscreen(false) },
      { id: "tutor.toggle", group: "Tutor", title: "Show or hide the tutor", keywords: "chat", keys: "Mod+J", run: toggleTutor },
      { id: "tutor.dock", group: "Tutor", title: "Float the tutor", keywords: "chat floating card", keys: "Alt+J", when: () => chatDock.get().mode === "docked", run: () => { toggleDock(); if (!chat.get().open) setChatOpen(true); } },
      { id: "tutor.undock", group: "Tutor", title: "Dock the tutor", keywords: "chat side panel", keys: "Alt+J", when: () => chatDock.get().mode === "floating", run: () => { toggleDock(); if (!chat.get().open) setChatOpen(true); } },
      { id: "tutor.new", group: "Tutor", title: "New chat", keywords: "tutor conversation", slash: { name: "new" }, run: async () => { if (fs()) setFsChat(true); else setChatOpen(true); await newChat(); setTimeout(() => document.getElementById("tutor-input")?.focus(), 60); } },
      {
        id: "tutor.history", group: "Tutor", title: "Chat history", keywords: "all chats conversations open",
        children: async () => {
          await loadChats();
          return (chat.get().chats ?? []).map((c) => ({
            id: `chat.${c.id}`, group: "Chats", title: c.title || "Untitled chat", hint: c.updated ? shortDate(Date.parse(c.updated)) : undefined, checked: c.id === chat.get().activeId,
            run: () => { if (fs()) setFsChat(true); else setChatOpen(true); void openChat(c.id); },
          }));
        },
      },
      {
        id: "tutor.model", group: "Tutor", title: "Switch model", keywords: "tutor llm", slash: { name: "model", args: "<name>" }, when: () => (chat.get().tutor?.models?.length ?? 0) > 1,
        children: () => {
          const s = chat.get(), cur = chatModel(s, s.activeId);
          return (s.tutor?.models ?? []).map((m) => ({ id: `model.${m.id}`, group: "Models", title: m.name || m.id, hint: m.id, checked: m.id === cur, run: () => void setModel(m.id) }));
        },
      },
      {
        id: "reader.page", group: "Reader", title: "Go to page", when: () => !!activeReader(),
        query: (q) => {
          const m = /^(?:p\.?|page|go to page)?\s*([0-9]{1,5}|[ivxlcdm]{1,8})$/i.exec(q);
          const r = activeReader();
          const n = m && r ? fromLabel(r.source, m[1], 1e6) : null;
          return n && r ? { id: "reader.page.n", group: "Reader", title: `Go to p. ${m![1]}`, run: () => void r.navigate(n) } : null;
        },
      },
      { id: "app.palette", group: "View", title: "Search and commands", keys: "Mod+K", when: () => false, run: () => openSwitcher.set(true) },
      { id: "project.all", group: "Project", title: "All projects", keywords: "switch project list", run: () => go({ name: "projects" }) },
      { id: "jobs.open", group: "Project", title: "Jobs", keywords: "background tasks notebook builds runs log cancel", run: () => openJobs() },
      { id: "notebook.new", group: "Project", title: "New notebook", keywords: "marimo python code", run: () => void newNotebook() },
      { id: "app.shortcuts", group: "Help", title: "Keyboard shortcuts", keys: "?", run: () => shortcutsOpen.set(true) },
      { id: "app.logout", group: "Project", title: "Log out", keywords: "sign out", run: () => void logout() },
    ];
    return registerCommands(list);
  }, []);
}

export { readers };
