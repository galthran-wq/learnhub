// The persistent walkthrough step control near the book: "Step 2 of 6 ‹ › ×". Works even when the chat
// message has scrolled away or the chat panel is closed; arrow keys do the same. It sits at the bottom of the
// viewer and moves to the top while the step's passage (the spot, the newest tutor highlight, the page
// annotations) would be under it: Pages mode can't scroll the passage up, nor can the end of a book.
import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { chat, walkStep } from "@/lib/chat";
import { useKeyboardLift } from "@/lib/keyboard";
import { useStore } from "@/lib/store";

const BOTTOM = 20, TOP = 12, MARGIN = 8; // px: the pill's offsets from the viewer's bottom (bottom-5) and top, the clearance kept

export function WalkPill({ viewer, target }: { viewer?: RefObject<HTMLElement | null>; target?: string | null }) {
  const walk = useStore(chat, (c) => c.walk);
  const busy = useStore(chat, (c) => !!(c.activeId && c.turns[c.activeId]));
  const pill = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const lift = useKeyboardLift(wrap); // above the iPad's keyboard or shortcut bar
  const liftRef = useRef(lift); liftRef.current = lift;
  const [up, setUp] = useState<number | null>(null); // raised: px from the top of the pill's container
  const on = !!walk;

  useEffect(() => {
    const v = viewer?.current;
    if (!on || !v) return;
    let raf = 0;
    const sel = ["[data-spot]", "[data-ann]", "[data-margin-note]", target ? `[data-hl="${CSS.escape(target)}"]` : ""].filter(Boolean).join(", ");
    const check = () => {
      raf = 0;
      const p = pill.current;
      if (!p) return;
      const vr = v.getBoundingClientRect(), pr = p.getBoundingClientRect();
      const zone = (top: number) => ({ top: top - MARGIN, bottom: top + pr.height + MARGIN, left: pr.left - MARGIN, right: pr.right + MARGIN });
      const atBottom = zone(vr.bottom - BOTTOM - liftRef.current - pr.height), atTop = zone(vr.top + TOP);
      const rects = [...v.querySelectorAll(sel)].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
      const hit = (z: ReturnType<typeof zone>) => rects.some((r) => r.bottom > z.top && r.top < z.bottom && r.right > z.left && r.left < z.right);
      const host = (p.parentElement?.offsetParent ?? v).getBoundingClientRect(); // the wrapper's container
      setUp(hit(atBottom) && !hit(atTop) ? Math.round(vr.top - host.top + TOP) : null);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(check); };
    v.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const mo = new MutationObserver(schedule);
    mo.observe(v, { childList: true, subtree: true });
    schedule();
    return () => { v.removeEventListener("scroll", schedule); window.removeEventListener("resize", schedule); mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [viewer, on, target, lift]);

  if (!walk) return null;
  return (
    <div ref={wrap} className="pointer-events-none absolute inset-x-0 z-30 flex justify-center" style={up === null ? { bottom: BOTTOM + lift } : { top: up }} data-walk-pos={up === null ? "bottom" : "top"}>
      <div ref={pill} id="walk-pill" className="card-in pointer-events-auto flex items-center gap-1 rounded-full bg-white p-1 pl-3 text-ui shadow-[var(--sh)]">
        <span className="mr-1 text-meta font-semibold tabular-nums text-accent" data-walk-step>Step {walk.step} of {walk.total}</span>
        {walk.title && <span className="mr-1 hidden max-w-[220px] truncate text-stone-900 sm:inline">{walk.title}</span>}
        <button aria-label="Previous step" id="walk-prev" disabled={busy || walk.step <= 1} onClick={() => walkStep("prev")} className="flex size-8 items-center justify-center rounded-full text-stone-600 hover:bg-stone-100 disabled:opacity-40"><ChevronLeft className="size-4" /></button>
        <button aria-label="Next step" id="walk-next" disabled={busy} onClick={() => walkStep("next")} className="flex size-8 items-center justify-center rounded-full bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-40"><ChevronRight className="size-4" /></button>
        <button aria-label="End walkthrough" title="End walkthrough" id="walk-end" onClick={() => walkStep("exit")} className="flex size-8 items-center justify-center rounded-full text-stone-500 hover:bg-stone-100"><X className="size-3.5" /></button>
      </div>
    </div>
  );
}
