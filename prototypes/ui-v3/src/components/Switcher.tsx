import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { BookOpen, ChevronDown, FileText, Folder, Home, Map as MapIcon, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Place } from "@/types";

export type SwitchItem = Place & { group: string; hint?: string; indent?: number; label?: boolean };

const icon = (p: Place & { label?: boolean }) => p.label ? <Folder /> : p.view === "book" ? <BookOpen /> : p.view === "map" ? <MapIcon /> : p.view === "home" ? <Home /> : <FileText />;

// One calm document switcher instead of tabs: title + dropdown, also ⌘K.
export function Switcher({ current, items, recent, onPick }: { current: Place; items: SwitchItem[]; recent: Place[]; onPick: (p: Place) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(o => !o); } };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, []);
  useEffect(() => { if (open) { setQ(""); setIdx(0); setTimeout(() => input.current?.focus(), 20); } }, [open]);
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const rec: SwitchItem[] = recent.filter(r => !(r.view === current.view && r.ref === current.ref)).slice(0, 3).map(r => ({ ...r, group: "Recent" }));
    const all: SwitchItem[] = [...(ql ? [] : rec), ...items].filter(i => !ql ? true : !i.label && i.title.toLowerCase().includes(ql));
    return all;
  }, [q, items, recent, current]);
  const pick = (p: SwitchItem) => { if (p.label) return; setOpen(false); onPick(p); };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button id="switcher" className="flex h-8 min-w-0 max-w-[min(42vw,360px)] items-center gap-1.5 rounded-md px-2 text-[13.5px] font-medium text-stone-800 hover:bg-stone-100 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-stone-500">
          {icon(current)}<span className="truncate">{current.title}</span><ChevronDown className="!size-3.5 !text-stone-400" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="card-in z-50 w-[340px] rounded-xl border border-stone-200 bg-white p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.12)]">
          <label className="mb-1 flex h-9 items-center gap-2 rounded-lg px-2.5">
            <Search className="size-4 text-stone-400" />
            <input ref={input} value={q} placeholder="Go to a book, note or map" onChange={e => { setQ(e.target.value); setIdx(0); }}
              onKeyDown={e => { if (e.key === "ArrowDown") { e.preventDefault(); setIdx(i => Math.min(list.length - 1, i + 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); } if (e.key === "Enter" && list[idx]) pick(list[idx]); }}
              className="min-w-0 flex-1 text-[13.5px] outline-none" />
            <kbd className="rounded border border-stone-200 px-1 text-[11px] text-stone-400">⌘K</kbd>
          </label>
          <div className="max-h-[60vh] overflow-auto">
            {list.map((it, i) => (
              <div key={it.group + it.view + (it.ref ?? "") + i}>
                {(i === 0 || list[i - 1].group !== it.group) && <div className="px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-stone-400">{it.group}</div>}
                <button data-switch={it.title} onClick={() => pick(it)} onMouseEnter={() => setIdx(i)}
                  style={{ paddingLeft: 10 + (q ? 0 : (it.indent ?? 0) * 18) }}
                  className={cn("flex w-full items-center gap-2.5 rounded-lg py-1.5 pr-2.5 text-left text-[13.5px] [&_svg]:size-4 [&_svg]:text-stone-400", i === idx && !it.label && "bg-stone-100", it.label && "cursor-default font-medium text-stone-500")}>
                  {!q && (it.indent ?? 0) > 0 && <span className="-ml-1 mr-0.5 h-4 w-2 border-b border-l border-stone-300" style={{ borderBottomLeftRadius: 4, marginTop: -8 }} />}
                  {icon(it)}<span className="min-w-0 flex-1 truncate">{it.title}</span>{(it as SwitchItem).hint ? <span className="text-[12px] text-stone-400">{(it as SwitchItem).hint}</span> : null}
                </button>
              </div>
            ))}
            {list.length === 0 && <div className="px-3 py-4 text-[13px] text-stone-500">Nothing found.</div>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
