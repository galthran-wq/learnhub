// The bar on top of each pane: home, the view picker, the view's own tools, and the pane controls.
// With one pane this is the app's single top bar.
import type { ReactNode } from "react";
import { ArrowLeftRight, Columns2, Home as HomeIcon, MessageSquare, X } from "lucide-react";
import { chat, toggleChat } from "@/lib/chat";
import { useStore } from "@/lib/store";
import { closePane, showIn, split, swapPanes, useLayout, type Pane, type View } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import { addRecent, Switcher } from "./Switcher";
import { Button, Tip } from "./ui";
import { useProject } from "@/lib/project";

/** `tools`: the view's own tools, left; `center`: centred groups (the Pencil tools in the iPad app); `right`: before the pane controls. */
export function PaneBar({ pane, tools, center, right, className }: { pane: Pane; tools?: ReactNode; center?: ReactNode; right?: ReactNode; className?: string }) {
  const layout = useLayout();
  const { project } = useProject();
  const index = layout.panes.findIndex((p) => p.id === pane.id);
  const two = layout.panes.length === 2;
  const chatOpen = useStore(chat, (c) => c.open);
  const pick = (v: View) => { addRecent(project, v); showIn(index, v); };
  return (
    <div data-pane-bar={index}
      draggable={two}
      onDragStart={(e) => { e.dataTransfer.setData("text/lh-pane", String(index)); e.dataTransfer.effectAllowed = "move"; }}
      onDragOver={(e) => { if (two && e.dataTransfer.types.includes("text/lh-pane")) e.preventDefault(); }}
      onDrop={(e) => { const from = e.dataTransfer.getData("text/lh-pane"); if (from !== "" && Number(from) !== index) { e.preventDefault(); swapPanes(); } }}
      className={cn("z-30 flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 bg-white/95 px-2 backdrop-blur", two && index === layout.active && "shadow-[inset_0_-2px_0_#c7d2fe]", className)}>
      {index === 0 && <Tip label="Home"><Button size="icon-sm" aria-label="Home" data-home onClick={() => pick({ kind: "home" })}><HomeIcon /></Button></Tip>}
      <Switcher paneId={pane.id} current={pane.view} onPick={pick} />
      {tools && <><div className="mx-1 h-5 w-px shrink-0 bg-stone-200" />{tools}</>}
      <div className="flex-1" />
      {center && <>{center}<div className="flex-1" /></>}
      {right}
      {two ? (
        <>
          <Tip label="Swap panes (or drag this bar)"><Button size="icon-sm" aria-label="Swap panes" data-swap onClick={swapPanes}><ArrowLeftRight /></Button></Tip>
          <Tip label="Close this pane"><Button size="icon-sm" aria-label="Close pane" data-close-pane onClick={() => closePane(index)}><X /></Button></Tip>
        </>
      ) : (
        <Tip label="Split: open a second pane"><Button size="icon-sm" aria-label="Split" data-split onClick={() => split()}><Columns2 /></Button></Tip>
      )}
      {index === layout.panes.length - 1 && (
        <Tip label="Tutor (⌘J)"><Button size="icon-sm" variant={chatOpen ? "subtle" : "ghost"} aria-label="Tutor" id="chat-toggle" onClick={toggleChat}><MessageSquare /></Button></Tip>
      )}
    </div>
  );
}
