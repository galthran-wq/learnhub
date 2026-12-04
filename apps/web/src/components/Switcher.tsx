// One calm view picker instead of tabs: the pane's title + a searchable list (recent, sources, notes, maps,
// collections). ⌘K opens it for the active pane.
import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { BookOpen, ChevronDown, FileText, Folder, Home, List, Map as MapIcon, Search } from "lucide-react";
import { useProject, viewTitle } from "@/lib/project";
import { mapTitleFromPath } from "@/lib/maps";
import { createStore, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { View } from "@/lib/workspace";
import { popoverCls } from "./ui";

type Item = { view?: View; title: string; group: string; hint?: string; indent?: number; label?: boolean };
const icon = (it: Item) => it.label ? <Folder /> : !it.view ? <Folder /> : it.view.kind === "source" ? <BookOpen /> : it.view.kind === "map" ? <MapIcon /> : it.view.kind === "home" ? <Home /> : it.view.kind === "collection" ? <List /> : <FileText />;
const vkey = (v: View) => (v.kind === "source" ? `s:${v.source}` : v.kind === "note" ? `n:${v.path}` : v.kind === "map" ? `m:${v.path}` : v.kind === "collection" ? `c:${v.name}` : "home");

// recently opened views per project (shared by both panes' pickers)
export const recents = createStore<Record<string, View[]>>(JSON.parse(localStorage.getItem("lh.recent") ?? "{}"));
export function addRecent(project: string, v: View) {
  if (v.kind === "home") return;
  const clean: View = v.kind === "source" ? { kind: "source", source: v.source } : v;
  recents.set((r) => {
    const list = [clean, ...(r[project] ?? []).filter((x) => vkey(x) !== vkey(clean))].slice(0, 8);
    const next = { ...r, [project]: list };
    localStorage.setItem("lh.recent", JSON.stringify(next));
    return next;
  });
}

export const openSwitcher = createStore<string | null>(null); // pane id whose picker is open (⌘K)

export function Switcher({ paneId, current, onPick }: { paneId: string; current: View; onPick: (v: View) => void }) {
  const d = useProject();
  const openFor = useStore(openSwitcher);
  const open = openFor === paneId;
  const setOpen = (o: boolean) => openSwitcher.set(o ? paneId : null);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const recent = useStore(recents, (r) => r[d.project] ?? []);
  useEffect(() => { if (open) { setQ(""); setIdx(0); setTimeout(() => input.current?.focus(), 20); } }, [open]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [{ view: { kind: "home" }, title: "Home", group: "Go to" }];
    for (const s of d.sources ?? []) out.push({ view: { kind: "source", source: s.id }, title: s.title, group: "Sources", hint: s.pages ? `${s.pages} pages` : s.status });
    const notes = d.notes ?? [];
    const level = (folder: string, depth: number) => {
      for (const f of d.folders.filter((x) => x.split("/").slice(0, -1).join("/") === folder)) {
        out.push({ title: f.split("/").pop()!, group: "Notes", indent: depth, label: true });
        level(f, depth + 1);
      }
      for (const n of notes.filter((x) => x.path.split("/").slice(1, -1).join("/") === folder).sort((a, b) => a.meta.title.localeCompare(b.meta.title)))
        out.push({ view: { kind: "note", path: n.path }, title: n.meta.title, group: "Notes", indent: depth, hint: n.meta.anchor ? `p. ${n.meta.anchor.page}` : undefined });
    };
    level("", 0);
    for (const m of [...(d.maps ?? [])].sort()) out.push({ view: { kind: "map", path: m }, title: mapTitleFromPath(m), group: "Maps", indent: m.split("/").length - 2 });
    for (const c of d.collections ?? []) out.push({ view: { kind: "collection", name: c }, title: viewTitle(d, { kind: "collection", name: c }), group: "Collections" });
    return out;
  }, [d]);

  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const rec: Item[] = recent.filter((r) => vkey(r) !== vkey(current)).slice(0, 4).map((v) => ({ view: v, title: viewTitle(d, v), group: "Recent" }));
    return [...(ql ? [] : rec), ...items].filter((i) => (!ql ? true : !i.label && i.title.toLowerCase().includes(ql)));
  }, [q, items, recent, current, d]);

  const pick = (it: Item) => { if (it.label || !it.view) return; setOpen(false); onPick(it.view); };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button data-switcher={paneId} className="switcher flex h-8 min-w-0 max-w-[min(42vw,360px)] items-center gap-1.5 rounded-md px-2 text-[13.5px] font-medium text-stone-800 hover:bg-stone-100 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-stone-500">
          {icon({ view: current, title: "", group: "" })}<span className="truncate" data-view-title>{viewTitle(d, current)}</span><ChevronDown className="!size-3.5 !text-stone-400" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={cn(popoverCls, "w-[340px]")} data-switcher-menu>
          <label className="mb-1 flex h-9 items-center gap-2 rounded-lg px-2.5">
            <Search className="size-4 text-stone-400" />
            <input ref={input} value={q} placeholder="Go to a book, note or map" onChange={(e) => { setQ(e.target.value); setIdx(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(list.length - 1, i + 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
                if (e.key === "Enter" && list[idx]) pick(list[idx]);
              }}
              className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none" />
            <kbd className="rounded border border-stone-200 px-1 text-[11px] text-stone-400">⌘K</kbd>
          </label>
          <div className="max-h-[60vh] overflow-auto">
            {list.map((it, i) => (
              <div key={it.group + (it.view ? vkey(it.view) : it.title) + i}>
                {(i === 0 || list[i - 1].group !== it.group) && <div className="px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-stone-400">{it.group}</div>}
                <button data-switch={it.title} onClick={() => pick(it)} onMouseEnter={() => setIdx(i)} style={{ paddingLeft: 10 + (q ? 0 : (it.indent ?? 0) * 18) }}
                  className={cn("flex w-full items-center gap-2.5 rounded-lg py-1.5 pr-2.5 text-left text-[13.5px] [&_svg]:size-4 [&_svg]:text-stone-400", i === idx && !it.label && "bg-stone-100", it.label && "cursor-default font-medium text-stone-500")}>
                  {icon(it)}<span className="min-w-0 flex-1 truncate">{it.title}</span>{it.hint ? <span className="text-[12px] text-stone-400">{it.hint}</span> : null}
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
