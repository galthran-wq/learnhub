// A side's toolbar (spec 12): the view's own tools, shown only when it has some, never in full screen. The tab
// bar above is the app's header; the split's swap and close sit on the divider.
import type { ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { chat, toggleChat } from "@/lib/chat";
import { keyLabel } from "@/lib/commands";
import { useStore } from "@/lib/store";
import { ui } from "@/lib/ui";
import { useLayout, type Pane } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import { Button, Tip } from "./ui";

/** `tools`: the view's own tools, left; `center`: centred groups (the Pencil tools in the iPad app); `right`: before the pane controls. */
export function PaneBar({ pane, tools, center, right, className }: { pane: Pane; tools?: ReactNode; center?: ReactNode; right?: ReactNode; className?: string }) {
  const layout = useLayout();
  const fullscreen = useStore(ui, (s) => s.fullscreen);
  const chatOpen = useStore(chat, (c) => c.open);
  const index = layout.sides.indexOf(pane.id);
  const two = layout.sides.length === 2;
  if (fullscreen || index < 0 || (!tools && !right)) return null;
  return (
    <div data-pane-bar={index}
      className={cn("z-30 flex h-11 shrink-0 items-center gap-1 border-b border-stone-200 bg-white/95 px-2 backdrop-blur", two && index === layout.focus && "shadow-[inset_0_-2px_0_#c7d2fe]", className)}>
      {tools}
      <div className="flex-1" />
      {center && <>{center}<div className="flex-1" /></>}
      {right}
      {index === layout.sides.length - 1 && !chatOpen && (
        <Tip label={`Tutor  ${keyLabel("Mod+J")}`}><Button size="icon-sm" aria-label="Tutor" id="chat-toggle" onClick={toggleChat}><MessageSquare /></Button></Tip>
      )}
    </div>
  );
}
