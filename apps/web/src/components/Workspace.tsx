// PC workspace: up to two panes side by side (draggable divider, swap by dragging a pane's bar), each with its
// own view and back pill; the chat is its own side panel. The URL follows the active pane (contract routes).
import { lazy, Suspense, useEffect, useRef } from "react";
import type { Route } from "@/lib/router";
import { go, href } from "@/lib/router";
import { ProjectProvider, useProject } from "@/lib/project";
import { chat, openChat, setChatOpen, setChatProject, setCurrentSourceGetter, toggleChat } from "@/lib/chat";
import { useStore } from "@/lib/store";
import { registerClientTools, reportViewState } from "@/lib/tools";
import { activePane, enterProject, readers, setActive, setSplit, useLayout, ws, type Pane, type View } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import { openSwitcher, addRecent } from "./Switcher";
import { ChatPanel } from "./chat/ChatPanel";
import { ProjectHome } from "./ProjectHome";
import { BackPill } from "./BackPill";
import { CollectionView } from "./CollectionView";
import { Empty, Spinner } from "./ui";
import { Reader } from "./reader/Reader";
import { NoteView } from "./notes/NoteView";
import { PaneBar } from "./PaneBar";

const MapView = lazy(() => import("@/map/MapView"));

export function viewFromRoute(r: Route): View {
  switch (r.name) {
    case "read": return { kind: "source", source: r.source, page: r.page };
    case "note": return { kind: "note", path: r.path };
    case "map": return { kind: "map", path: r.path };
    case "collection": return { kind: "collection", name: r.collection };
    default: return { kind: "home" };
  }
}
function routeFromView(project: string, v: View): Route {
  switch (v.kind) {
    case "source": return { name: "read", project, source: v.source, page: v.page };
    case "note": return { name: "note", project, path: v.path };
    case "map": return { name: "map", project, path: v.path };
    case "collection": return { name: "collection", project, collection: v.name };
    default: return { name: "project", project };
  }
}

export function Workspace({ route }: { route: Route }) {
  const project = (route as { project: string }).project;
  return <ProjectProvider project={project}><WorkspaceInner route={route} project={project} /></ProjectProvider>;
}

function WorkspaceInner({ route, project }: { route: Route; project: string }) {
  const layout = useLayout();
  const chatOpen = useStore(chat, (c) => c.open);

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

  // layout -> URL (push when the view changes, replace for page moves)
  const lastKey = useRef("");
  useEffect(() => {
    if (route.name === "chat" && lastKey.current === "") { lastKey.current = "chat"; return; }
    if (ws.get().project !== project) return;
    const l = ws.get().layout; // fresh: the route effect above may have changed it in this commit
    const v = l.panes[l.active]?.view;
    if (!v) return;
    const url = href(routeFromView(project, v));
    const k = v.kind === "source" ? `s:${v.source}` : JSON.stringify(v);
    const cur = location.pathname + location.search;
    if (url !== cur.replace(/[?&]host=ipad/, "")) { written.current = url; go(url, { replace: k === lastKey.current }); }
    lastKey.current = k;
    addRecent(project, v);
    document.title = `${titleOf(v)} · learnhub`;
  }, [layout, project]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => registerClientTools(project), [project]);
  useEffect(() => {
    setCurrentSourceGetter(() => {
      const a = activePane();
      const v = a.view.kind === "source" ? a.view : ws.get().layout.panes.find((p) => p.view.kind === "source")?.view;
      return v?.kind === "source" ? v.source : undefined;
    });
    const t = setInterval(reportViewState, 3000);
    return () => clearInterval(t);
  }, []);

  // keyboard: ⌘J chat, ⌘K picker for the active pane
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "j") { e.preventDefault(); toggleChat(); }
      if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); openSwitcher.set(openSwitcher.get() ? null : activePane().id); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  const main = useRef<HTMLDivElement>(null);
  const two = layout.panes.length === 2;
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const box = main.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => setSplit((ev.clientX - box.left) / box.width);
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); document.body.style.cursor = ""; };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  return (
    <div className="flex h-full" id="workspace">
      <main ref={main} className="relative flex min-w-0 flex-1">
        {layout.panes.map((p, i) => (
          <div key={p.id} className="contents">
            {i === 1 && (
              <div role="separator" aria-orientation="vertical" id="pane-divider" onPointerDown={startDrag} onDoubleClick={() => setSplit(0.5)}
                className="relative z-40 w-px shrink-0 cursor-col-resize bg-stone-200 before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-[''] hover:bg-indigo-300" />
            )}
            <section data-pane={i} data-pane-kind={p.view.kind} onPointerDownCapture={() => setActive(i)}
              className={cn("relative flex min-w-0 flex-col", two ? "" : "flex-1")} style={two ? { width: `${(i === 0 ? layout.split : 1 - layout.split) * 100}%` } : undefined}>
              <PaneView pane={p} project={project} />
              <BackPill pane={p} />
            </section>
          </div>
        ))}
      </main>
      {chatOpen && <ChatPanel project={project} />}
    </div>
  );

  function titleOf(v: View) { return v.kind === "home" ? "Home" : v.kind === "source" ? v.source : v.kind === "collection" ? v.name : v.path.split("/").pop()!; }
}

/** Books kept alive per pane (the shown one included); older ones are released and reopen at their saved spot. */
const KEEP_BOOKS = 3;

function PaneView({ pane, project }: { pane: Pane; project: string }) {
  const d = useProject();
  const v = pane.view;
  // the pane's recent books stay mounted (hidden) so switching to a note or map and back is instant
  const alive = useRef<string[]>([]);
  if (v.kind === "source" && d.sources?.find((x) => x.id === v.source)?.status === "ready")
    alive.current = [v.source, ...alive.current.filter((x) => x !== v.source)].slice(0, KEEP_BOOKS);
  alive.current = alive.current.filter((x) => d.sources?.some((s) => s.id === x && s.status === "ready") ?? true);
  const showing = v.kind === "source" ? v.source : null;
  const books = alive.current.map((sid) => {
    const s = d.sources?.find((x) => x.id === sid);
    return s ? <Reader key={pane.id + sid} pane={pane} project={project} source={s} active={sid === showing} /> : null;
  });
  const shown = showing !== null && alive.current.includes(showing);
  return <>{books}{!shown && <PaneContent pane={pane} project={project} />}</>;
}

function PaneContent({ pane, project }: { pane: Pane; project: string }) {
  const d = useProject();
  const v = pane.view;
  switch (v.kind) {
    case "home": return <><PaneBar pane={pane} /><div className="min-h-0 flex-1"><ProjectHome pane={pane} /></div></>;
    case "source": {
      const s = d.sources?.find((x) => x.id === v.source);
      if (!d.sources) return <><PaneBar pane={pane} /><Empty><Spinner /></Empty></>;
      if (!s) return <><PaneBar pane={pane} /><Empty>This book is not in the project.</Empty></>;
      if (s.status !== "ready") return <><PaneBar pane={pane} /><Empty>{s.status === "processing" ? <span className="flex items-center gap-2"><Spinner />Preparing the book: reading its pages and contents…</span> : `Could not read this PDF: ${s.error ?? "unknown error"}`}</Empty></>;
      return <Reader key={pane.id + v.source} pane={pane} project={project} source={s} />;
    }
    case "note": return <NoteView key={pane.id + v.path} pane={pane} project={project} path={v.path} />;
    case "map": return (
      <Suspense fallback={<><PaneBar pane={pane} /><Empty><Spinner /></Empty></>}>
        <MapView key={pane.id + v.path} pane={pane} project={project} path={v.path} />
      </Suspense>
    );
    case "collection": return <><PaneBar pane={pane} /><div className="min-h-0 flex-1"><CollectionView project={project} name={v.name} paneId={pane.id} /></div></>;
  }
}

export { readers };
