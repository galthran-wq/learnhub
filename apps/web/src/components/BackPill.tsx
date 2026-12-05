// The floating way back to where you came from (bottom of the pane). Back to a note or map stays until used;
// "Back to p. N" after a jump inside the book fades after a few seconds.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { chat } from "@/lib/chat";
import { useProject, viewTitle } from "@/lib/project";
import { useKeyboardLift } from "@/lib/keyboard";
import { useStore } from "@/lib/store";
import { pageLabel, useLabels } from "@/lib/labels";
import { dropBack, popBack, shownTabs, useLayout, type Pane } from "@/lib/workspace";

export function BackPill({ pane }: { pane: Pane }) {
  const d = useProject();
  const e = pane.back[pane.back.length - 1];
  const [hidden, setHidden] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const lift = useKeyboardLift(wrap); // above the iPad's keyboard or shortcut bar
  const walk = useStore(chat, (c) => !!c.walk);
  const layout = useLayout();
  const raised = walk && shownTabs(layout).find((p) => p.view.kind === "source")?.id === pane.id; // the step pill sits below
  useEffect(() => {
    setHidden(false);
    if (!e || e.sticky) return;
    const t = setTimeout(() => setHidden(true), 9000);
    return () => clearTimeout(t);
  }, [e]);
  useLabels(e?.view.kind === "source" ? e.view.source : undefined);
  if (!e || hidden) return null;
  const pl = (n: number) => pageLabel(e?.view.kind === "source" ? e.view.source : undefined, n);
  const sameSource = e.view.kind === "source" && pane.view.kind === "source" && pane.view.source === e.view.source;
  const label = e.label || (sameSource && e.scroll ? `Back to p. ${pl(e.scroll.page)}` : `Back to ${viewTitle(d, e.view)}${e.view.kind === "source" && e.scroll ? `, p. ${pl(e.scroll.page)}` : ""}`);
  return (
    <div ref={wrap} className="pointer-events-none absolute inset-x-0 z-30 flex justify-center" style={{ bottom: (raised ? 68 : 20) + lift }}>
      <div id="return-chip" data-back-pill className="card-in pointer-events-auto flex items-center gap-1 rounded-full bg-white p-1 text-ui shadow-[var(--sh)]">
        <button id="return-go" onClick={() => popBack(pane.id)} className="flex h-[30px] items-center gap-1.5 rounded-full px-2.5 text-stone-700 hover:bg-stone-900/5"><ChevronLeft className="size-4" />{label}</button>
        <button aria-label="Dismiss" onClick={() => dropBack(pane.id)} className="grid size-[30px] place-items-center rounded-full text-stone-500 hover:bg-stone-900/5"><X className="size-3.5" /></button>
      </div>
    </div>
  );
}
