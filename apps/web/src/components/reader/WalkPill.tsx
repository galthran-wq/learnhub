// The persistent walkthrough step control near the book: "Step 2 of 6 ‹ › ×". Works even when the chat
// message has scrolled away or the chat panel is closed; arrow keys do the same.
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { chat, walkStep } from "@/lib/chat";
import { useStore } from "@/lib/store";

export function WalkPill() {
  const walk = useStore(chat, (c) => c.walk);
  const busy = useStore(chat, (c) => !!(c.activeId && c.turns[c.activeId]));
  if (!walk) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center">
      <div id="walk-pill" className="card-in pointer-events-auto flex items-center gap-1 rounded-full border border-stone-200 bg-white py-1 pl-3 pr-1 text-[13px] shadow-lg">
        <span className="mr-1 font-medium tabular-nums text-stone-700" data-walk-step>Step {walk.step} of {walk.total}</span>
        {walk.title && <span className="mr-1 hidden max-w-[220px] truncate text-stone-500 sm:inline">{walk.title}</span>}
        <button aria-label="Previous step" id="walk-prev" disabled={busy || walk.step <= 1} onClick={() => walkStep("prev")} className="flex size-8 items-center justify-center rounded-full text-stone-600 hover:bg-stone-100 disabled:opacity-40"><ChevronLeft className="size-4" /></button>
        <button aria-label="Next step" id="walk-next" disabled={busy} onClick={() => walkStep("next")} className="flex size-8 items-center justify-center rounded-full bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-40"><ChevronRight className="size-4" /></button>
        <button aria-label="End the walkthrough" id="walk-end" onClick={() => walkStep("exit")} className="flex size-8 items-center justify-center rounded-full text-stone-400 hover:bg-stone-100"><X className="size-3.5" /></button>
      </div>
    </div>
  );
}
