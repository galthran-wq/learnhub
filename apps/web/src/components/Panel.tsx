// iPad panel mode (`?host=ipad`, contract §iPad bridge): one view per web view, no pdf.js reader (the native
// reader shows the book). Book actions and client tools go over the bridge; lh:// links are opened by the shell.
import { lazy, Suspense, useEffect } from "react";
import { BookOpen } from "lucide-react";
import { addQuote, setChatProject, setCurrentSourceGetter, walkStep, openChat } from "@/lib/chat";
import { lastNative, native } from "@/lib/nativeBridge";
import { lhSource } from "@/lib/lhlink";
import { go, type Route } from "@/lib/router";
import { ProjectProvider, useProject, viewTitle } from "@/lib/project";
import { registerClientTools } from "@/lib/tools";
import type { View } from "@/lib/workspace";
import { ChatPanel } from "./chat/ChatPanel";
import { CollectionView } from "./CollectionView";
import { NoteView } from "./notes/NoteView";
import { ProjectHome } from "./ProjectHome";
import { Empty, Spinner } from "./ui";

const MapView = lazy(() => import("@/map/MapView"));

export function Panel({ route }: { route: Route }) {
  const project = (route as { project: string }).project;
  return <ProjectProvider project={project}><PanelInner route={route} project={project} /></ProjectProvider>;
}

function PanelInner({ route, project }: { route: Route; project: string }) {
  const d = useProject();
  useEffect(() => {
    setChatProject(project);
    const offTools = registerClientTools(project);
    setCurrentSourceGetter(() => lastNative("view_changed")?.source ?? undefined);
    const offs = [
      native.on("ask_tutor", (p) => { for (const q of p?.quotes ?? []) addQuote({ source: q.source, page: q.page, quote: q.quote, prefix: q.prefix, suffix: q.suffix }); return { ok: true }; }),
      native.on("walkthrough_step", (p) => { walkStep(p.action); return { ok: true }; }),
      native.on("focus_input", () => { document.getElementById("tutor-input")?.focus(); return { ok: true }; }),
      native.on("blur_input", () => { (document.activeElement as HTMLElement | null)?.blur(); return { ok: true }; }),
    ];
    return () => { offTools(); offs.forEach((f) => f()); };
  }, [project]);
  useEffect(() => { if (route.name === "chat" && route.chatId) void openChat(route.chatId); }, [route]);

  const openView = (v: View) => {
    if (v.kind === "source") { native.send("open", { url: lhSource(v.source, v.page ?? 1) }); return; }
    if (v.kind === "note") go({ name: "note", project, path: v.path });
    else if (v.kind === "map") go({ name: "map", project, path: v.path });
    else if (v.kind === "collection") go({ name: "collection", project, collection: v.name });
    else go({ name: "project", project });
  };

  let body: React.ReactNode;
  switch (route.name) {
    case "chat": body = <ChatPanel project={project} variant="panel" />; break;
    case "note": body = <NoteView project={project} path={route.path} bare />; break;
    // MapView is a flex item (flex-1) that fills a flex column; without one around it the canvas is 0 px tall
    case "map": body = <div className="flex h-full flex-col"><Suspense fallback={<Empty><Spinner /></Empty>}><MapView project={project} path={route.path} /></Suspense></div>; break;
    case "collection": body = <div className="flex h-full flex-col"><PanelTitle title={viewTitle(d, { kind: "collection", name: route.collection })} /><div className="min-h-0 flex-1"><CollectionView project={project} name={route.collection} /></div></div>; break;
    case "read": body = (
      <Empty>
        <span className="flex flex-col items-center gap-3">
          <BookOpen className="size-6 text-stone-400" />
          The book opens in the reader.
          <button className="rounded-md bg-stone-900 px-4 py-2 text-white" onClick={() => native.send("open", { url: lhSource(route.source, route.page ?? 1) })}>Open p. {route.page ?? 1}</button>
        </span>
      </Empty>
    ); break;
    default: body = <ProjectHome onOpen={openView} />;
  }
  return <div className="h-full" data-panel={route.name}>{body}</div>;
}

function PanelTitle({ title }: { title: string }) {
  return <div className="flex h-12 shrink-0 items-center border-b border-stone-200 bg-white px-4 font-medium">{title}</div>;
}
