// The floating way back to where you came from (bottom of the pane). Back to a note or map stays until used;
// "Back to p. N" after a jump inside the book fades after a few seconds.
import { useEffect, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { chat } from "@/lib/chat";
import { useProject, viewTitle } from "@/lib/project";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { dropBack, popBack, shownTabs, useLayout, type Pane } from "@/lib/workspace";

export function BackPill({ pane }: { pane: Pane }) {
  const d = useProject();
  const e = pane.back[pane.back.length - 1];
  const [hidden, setHidden] = useState(false);
  const walk = useStore(chat, (c) => !!c.walk);
  const layout = useLayout();
  const raised = walk && shownTabs(layout).find((p) => p.view.kind === "source")?.id === pane.id; // the step pill sits below
  useEffect(() => {
    setHidden(false);
    if (!e || e.sticky) return;
    const t = setTimeout(() => setHidden(true), 9000);
    return () => clearTimeout(t);
  }, [e]);
  if (!e || hidden) return null;
  const sameSource = e.view.kind === "source" && pane.view.kind === "source" && pane.view.source === e.view.source;
  const label = e.label || (sameSource && e.scroll ? `Back to p. ${e.scroll.page}` : `Back to ${viewTitle(d, e.view)}${e.view.kind === "source" && e.scroll ? `, p. ${e.scroll.page}` : ""}`);
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 z-30 flex justify-center", raised ? "bottom-[68px]" : "bottom-5")}>
      <div id="return-chip" data-back-pill className="card-in pointer-events-auto flex items-center gap-1 rounded-full border border-stone-200 bg-white py-1 pl-1 pr-1.5 text-[13px] shadow-lg">
        <button id="return-go" onClick={() => popBack(pane.id)} className="flex items-center gap-1.5 rounded-full px-3 py-1 font-medium text-stone-800 hover:bg-stone-100"><ChevronLeft className="size-4" />{label}</button>
        <button aria-label="Dismiss" onClick={() => dropBack(pane.id)} className="rounded-full p-1 text-stone-400 hover:bg-stone-100"><X className="size-3.5" /></button>
      </div>
    </div>
  );
}
