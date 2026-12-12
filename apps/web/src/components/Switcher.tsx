// The ⌘K palette (spec 12): open any book, note, map or collection as a tab (or switch to its tab), and run any
// command (lib/commands.ts) with its hotkey shown. Commands with children open a second list (models, chats);
// Backspace in an empty field goes back. Opened by ⌘K / Ctrl+K and the search icon in the tab bar.
import { pageLabel } from "@/lib/labels";
import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Check, Command as CommandIcon, FileText, Folder, Home, List, Map as MapIcon, Search, SquareCode } from "lucide-react";
import { commands, keyLabel, type Command } from "@/lib/commands";
import { useProject, viewTitle } from "@/lib/project";
import { mapTitleFromPath } from "@/lib/maps";
import { createStore, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { activePane, type View } from "@/lib/workspace";

type Item = { view?: View; cmd?: Command; title: string; group: string; hint?: string; indent?: number; label?: boolean; keywords?: string };
const icon = (it: Item) => it.cmd ? (it.cmd.checked ? <Check className="!text-accent" /> : <CommandIcon />) : it.label || !it.view ? <Folder /> : it.view.kind === "source" ? <BookOpen /> : it.view.kind === "map" ? <MapIcon /> : it.view.kind === "notebook" ? <SquareCode /> : it.view.kind === "home" ? <Home /> : it.view.kind === "collection" ? <List /> : <FileText />;
const vkey = (v: View) => (v.kind === "source" ? `s:${v.source}` : v.kind === "note" ? `n:${v.path}` : v.kind === "map" ? `m:${v.path}` : v.kind === "notebook" ? `b:${v.path}` : v.kind === "collection" ? `c:${v.name}` : "home");

// recently opened views per project
export const recents = createStore<Record<string, View[]>>(JSON.parse(localStorage.getItem("lh.recent") ?? "{}"));
export function addRecent(project: string, v: View) {
  if (v.kind === "home") return;
  const clean: View = v.kind === "source" ? { kind: "source", source: v.source } : v;
  const cur = recents.get()[project] ?? [];
  if (cur[0] && vkey(cur[0]) === vkey(clean)) return;
  recents.set((r) => {
    const list = [clean, ...(r[project] ?? []).filter((x) => vkey(x) !== vkey(clean))].slice(0, 8);
    const next = { ...r, [project]: list };
    localStorage.setItem("lh.recent", JSON.stringify(next));
    return next;
  });
}

/** The palette is open (⌘K). */
export const openSwitcher = createStore<boolean>(false);
export const togglePalette = () => openSwitcher.set((o) => !o);

export function Palette({ onOpen }: { onOpen: (v: View) => void }) {
  const open = useStore(openSwitcher);
  if (!open) return null;
  return <PaletteBody onOpen={onOpen} />;
}

function PaletteBody({ onOpen }: { onOpen: (v: View) => void }) {
  const d = useProject();
  const all = useStore(commands);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [stack, setStack] = useState<{ title: string; items: Command[] }[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const recent = useStore(recents, (r) => r[d.project] ?? []);
  const close = () => openSwitcher.set(false);
  useEffect(() => { setTimeout(() => input.current?.focus(), 10); }, [stack.length]);

  const files = useMemo<Item[]>(() => {
    const out: Item[] = [{ view: { kind: "home" }, title: "Home", group: "Go to" }];
    for (const s of d.sources ?? []) out.push({ view: { kind: "source", source: s.id }, title: s.title, group: "Books", hint: s.pages ? `${s.pages} pages` : s.status });
    const notes = d.notes ?? [];
    const level = (folder: string, depth: number) => {
      for (const f of d.folders.filter((x) => x.split("/").slice(0, -1).join("/") === folder)) {
        out.push({ title: f.split("/").pop()!, group: "Notes", indent: depth, label: true });
        level(f, depth + 1);
      }
      for (const n of notes.filter((x) => x.path.split("/").slice(1, -1).join("/") === folder).sort((a, b) => a.meta.title.localeCompare(b.meta.title)))
        out.push({ view: { kind: "note", path: n.path }, title: n.meta.title, group: "Notes", indent: depth, hint: n.meta.anchor ? `p. ${pageLabel(n.meta.anchor.source, n.meta.anchor.page)}` : undefined });
    };
    level("", 0);
    for (const m of [...(d.maps ?? [])].sort()) out.push({ view: { kind: "map", path: m }, title: viewTitle(d, { kind: "map", path: m }), group: "Maps", indent: m.split("/").length - 2 });
    for (const n of d.notebooks ?? []) out.push({ view: { kind: "notebook", path: n.path }, title: n.title, group: "Notebooks", hint: n.session ? "open" : undefined });
    for (const c of d.collections ?? []) out.push({ view: { kind: "collection", name: c }, title: viewTitle(d, { kind: "collection", name: c }), group: "Collections" });
    return out;
  }, [d]);

  const [kids, setKids] = useState<Command[] | null>(null);
  const top = stack[stack.length - 1];
  useEffect(() => { setKids(top ? top.items : null); }, [top]);

  const list = useMemo<Item[]>(() => {
    const ql = q.trim().toLowerCase();
    const match = (it: Item) => !ql || (!it.label && `${it.title} ${it.keywords ?? ""}`.toLowerCase().includes(ql));
    const asItem = (c: Command, group: string): Item => ({ cmd: c, title: c.title, group, hint: c.hint, keywords: c.keywords });
    if (kids) return kids.filter((c) => !c.when || c.when()).map((c) => asItem(c, top!.title)).filter(match);
    const cmds = all.filter((c) => (!c.when || c.when()) && !c.query && c.palette !== false);
    const dynamic = ql ? all.flatMap((c) => { const r = c.query && (!c.when || c.when()) ? c.query(q.trim()) : null; return r ? [asItem(r, "Commands")] : []; }) : [];
    const cur = activePane().view;
    const rec: Item[] = recent.filter((r) => vkey(r) !== vkey(cur)).slice(0, 4).map((v) => ({ view: v, title: viewTitle(d, v), group: "Recent" }));
    if (!ql) return [...rec, ...files, ...cmds.map((c) => asItem(c, "Commands"))];
    // typed: matches of files and commands, best first (title starts with the text)
    const found = [...dynamic, ...files.filter(match), ...cmds.map((c) => asItem(c, "Commands")).filter(match)];
    return found;
  }, [q, files, recent, d, all, kids, top]);

  const pick = async (it: Item) => {
    if (it.label) return;
    if (it.view) { close(); onOpen(it.view); return; }
    const c = it.cmd!;
    if (c.children) { const items = await c.children(); setQ(""); setIdx(0); setStack((s) => [...s, { title: c.title, items }]); return; }
    close();
    await c.run?.();
  };
  useEffect(() => { listRef.current?.querySelector(`[data-idx="${idx}"]`)?.scrollIntoView({ block: "nearest" }); }, [idx]);

  return (
    <div className="fixed inset-0 z-[70] flex justify-center bg-stone-900/10 pt-[12vh]" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }} data-palette>
      <div className="card-in flex h-fit max-h-[70vh] w-[min(560px,92vw)] flex-col rounded-xl border border-stone-200 bg-white p-1.5 shadow-[0_16px_48px_rgba(0,0,0,0.16)]" data-switcher-menu role="dialog" aria-label="Open or run">
        <label className="flex h-10 shrink-0 items-center gap-2 rounded-lg px-2.5">
          {top ? <button aria-label="Back" onClick={() => setStack((s) => s.slice(0, -1))} className="rounded p-0.5 text-stone-500 hover:bg-stone-100"><ChevronLeft className="size-4" /></button> : <Search className="size-4 text-stone-500" />}
          {top && <span className="shrink-0 rounded-md bg-stone-100 px-1.5 py-0.5 text-meta font-medium text-stone-600">{top.title}</span>}
          <input ref={input} value={q} placeholder={top ? "Filter" : "Open a book, note or map, or run a command"} onChange={(e) => { setQ(e.target.value); setIdx(0); }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(list.length - 1, i + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              else if (e.key === "Enter" && list[idx]) { e.preventDefault(); void pick(list[idx]); }
              else if (e.key === "Escape") { e.preventDefault(); if (top) setStack((s) => s.slice(0, -1)); else close(); }
              else if (e.key === "Backspace" && !q && top) { e.preventDefault(); setStack((s) => s.slice(0, -1)); }
              else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); close(); }
            }}
            className="min-w-0 flex-1 bg-transparent text-ui outline-none" />
          <kbd className="rounded border border-stone-200 px-1 text-meta text-stone-500">Esc</kbd>
        </label>
        <div ref={listRef} className="min-h-0 overflow-auto">
          {list.map((it, i) => (
            <div key={it.group + (it.view ? vkey(it.view) : it.cmd?.id ?? it.title) + i}>
              {(i === 0 || list[i - 1].group !== it.group) && <div className="px-2.5 pb-1 pt-2 text-meta font-medium uppercase tracking-wide text-stone-500">{it.group}</div>}
              <button data-idx={i} data-switch={it.title} data-command={it.cmd?.id} onClick={() => void pick(it)} onMouseMove={() => idx !== i && setIdx(i)} style={{ paddingLeft: 10 + (q ? 0 : (it.indent ?? 0) * 18) }}
                className={cn("flex w-full items-center gap-2.5 rounded-lg py-1.5 pr-2.5 text-left text-ui [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-stone-400", i === idx && !it.label && "bg-stone-100", it.label && "cursor-default font-medium text-stone-500")}>
                {icon(it)}<span className="min-w-0 flex-1 truncate">{it.title}</span>
                {it.hint ? <span className="shrink-0 text-meta text-stone-500">{it.hint}</span> : null}
                {it.cmd?.keys && <kbd className="shrink-0 rounded border border-stone-200 bg-stone-50 px-1.5 text-meta text-stone-500">{keyLabel(it.cmd.keys)}</kbd>}
                {it.cmd?.children && <ChevronRight className="!size-3.5" />}
              </button>
            </div>
          ))}
          {list.length === 0 && <div className="px-3 py-4 text-ui text-stone-500">Nothing found.</div>}
        </div>
      </div>
    </div>
  );
}
