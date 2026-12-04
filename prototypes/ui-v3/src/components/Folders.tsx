import { useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronRight, Folder as FolderIcon, FolderPlus, MoreHorizontal, Sparkles, StickyNote } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Folder, Note } from "@/types";

export function folderPath(folders: Folder[], id: string | null): Folder[] {
  const out: Folder[] = []; let cur = folders.find(f => f.id === id);
  while (cur) { out.unshift(cur); cur = folders.find(f => f.id === cur!.parent); }
  return out;
}
export const folderLabel = (folders: Folder[], id: string | null) => folderPath(folders, id).map(f => f.name).join(" / ") || "No folder";
export function flatFolders(folders: Folder[], parent: string | null = null, depth = 0): (Folder & { depth: number })[] {
  return folders.filter(f => f.parent === parent).sort((a, b) => a.name.localeCompare(b.name)).flatMap(f => [{ ...f, depth }, ...flatFolders(folders, f.id, depth + 1)]);
}
export const noteMeta = (n: Note) => n.anchor ? `p. ${n.anchor.page} · Think Python` : "Not anchored";

// "Move to" menu: every folder, indented, plus the top level.
export function MoveMenu({ folders, current, onMove, trigger, align = "end" }: { folders: Folder[]; current: string | null; onMove: (folder: string | null) => void; trigger: ReactNode; align?: "start" | "end" }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} sideOffset={4} onClick={e => e.stopPropagation()} className="card-in z-50 w-60 rounded-xl border border-stone-200 bg-white p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.12)]" id="move-menu">
          <div className="px-2.5 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-stone-400">Move to</div>
          {[{ id: null as string | null, name: "No folder", depth: 0 }, ...flatFolders(folders)].map(f => (
            <Popover.Close asChild key={f.id ?? "root"}>
              <button data-move-to={f.name} onClick={() => onMove(f.id)} style={{ paddingLeft: 10 + f.depth * 16 }}
                className="flex w-full items-center gap-2 rounded-lg py-1.5 pr-2.5 text-left text-[13px] hover:bg-stone-100 [&_svg]:size-3.5 [&_svg]:text-stone-400">
                <FolderIcon /><span className="flex-1 truncate">{f.name}</span>{current === f.id && <Check className="!text-indigo-600" />}
              </button>
            </Popover.Close>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type TreeProps = { folders: Folder[]; notes: Note[]; onOpen: (id: string) => void; onMove: (note: string, folder: string | null) => void; onNewFolder: (name: string, parent: string | null) => void };

// Notes on Home: a simple folder tree, like the map tree.
export function NotesTree(props: TreeProps & { adding: null | string | "root"; setAdding: (v: null | string) => void }) {
  const { folders, notes, adding, setAdding, onNewFolder } = props;
  return (
    <>
      {adding === "root" && <NewFolderRow depth={0} onDone={name => { if (name) onNewFolder(name, null); setAdding(null); }} />}
      <FolderLevel {...props} parent={null} depth={0} />
      {notes.filter(n => !n.folder).map(n => <NoteRow key={n.id} {...props} n={n} depth={0} />)}
      {folders.length === 0 && notes.length === 0 && <div className="px-4 py-3 text-[13px] text-stone-500">No notes yet.</div>}
    </>
  );
}

function FolderLevel(props: TreeProps & { parent: string | null; depth: number; adding: null | string | "root"; setAdding: (v: null | string) => void }) {
  const { folders, parent, depth } = props;
  return <>{folders.filter(f => f.parent === parent).sort((a, b) => a.name.localeCompare(b.name)).map(f => <FolderRow key={f.id} {...props} f={f} depth={depth} />)}</>;
}

function count(folders: Folder[], notes: Note[], id: string): number {
  return notes.filter(n => n.folder === id).length + folders.filter(f => f.parent === id).reduce((a, f) => a + count(folders, notes, f.id), 0);
}

function FolderRow(props: TreeProps & { f: Folder; depth: number; adding: null | string | "root"; setAdding: (v: null | string) => void }) {
  const { f, depth, folders, notes, adding, setAdding, onNewFolder } = props;
  const [open, setOpen] = useState(true);
  const n = count(folders, notes, f.id);
  return (
    <>
      <div className="group flex w-full items-center gap-1 pr-3 hover:bg-stone-50" style={{ paddingLeft: 8 + depth * 22 }} data-folder-row={f.name}>
        <button aria-label={open ? "Collapse" : "Expand"} onClick={() => setOpen(o => !o)} className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700"><ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} /></button>
        <button onClick={() => setOpen(o => !o)} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left [&_svg]:size-4 [&_svg]:text-stone-400">
          <FolderIcon /><span className="truncate font-medium">{f.name}</span><span className="ml-auto shrink-0 pl-4 text-[12.5px] text-stone-500">{n} note{n === 1 ? "" : "s"}</span>
        </button>
        <button title="New folder inside" aria-label={`New folder in ${f.name}`} onClick={() => { setOpen(true); setAdding(f.id); }} className="flex size-7 items-center justify-center rounded-md text-stone-400 opacity-0 hover:bg-stone-100 hover:text-stone-700 group-hover:opacity-100 max-lg:opacity-100"><FolderPlus className="size-4" /></button>
      </div>
      {open && <>
        {adding === f.id && <NewFolderRow depth={depth + 1} onDone={name => { if (name) onNewFolder(name, f.id); setAdding(null); }} />}
        <FolderLevel {...props} parent={f.id} depth={depth + 1} />
        {notes.filter(x => x.folder === f.id).map(x => <NoteRow key={x.id} {...props} n={x} depth={depth + 1} />)}
      </>}
    </>
  );
}

function NoteRow({ n, depth, folders, onOpen, onMove }: TreeProps & { n: Note; depth: number }) {
  return (
    <div className="group flex w-full items-center gap-1 pr-3 hover:bg-stone-50" style={{ paddingLeft: 8 + depth * 22 }} data-note-row={n.title}>
      <span className="size-7 shrink-0" />
      <button onClick={() => onOpen(n.id)} data-open-note={n.id} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left [&_svg]:size-4 [&_svg]:shrink-0">
        {n.author === "tutor" ? <Sparkles className="text-violet-400" /> : <StickyNote className="text-amber-500" />}
        <span className="truncate">{n.title}</span>
        <span className="ml-auto shrink-0 pl-4 text-[12.5px] text-stone-500">{noteMeta(n)}</span>
      </button>
      <MoveMenu folders={folders} current={n.folder} onMove={f => onMove(n.id, f)}
        trigger={<button aria-label={`Move ${n.title}`} data-note-menu={n.title} title="Move to folder" className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700"><MoreHorizontal className="size-4" /></button>} />
    </div>
  );
}

function NewFolderRow({ depth, onDone }: { depth: number; onDone: (name: string) => void }) {
  const [v, setV] = useState("");
  return (
    <div className="flex items-center gap-3 py-1.5 pr-3" style={{ paddingLeft: 8 + depth * 22 + 32 }}>
      <FolderIcon className="size-4 text-stone-400" />
      <input autoFocus id="new-folder-input" value={v} placeholder="Folder name" onChange={e => setV(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") onDone(v.trim()); if (e.key === "Escape") onDone(""); }} onBlur={() => onDone(v.trim())}
        className="h-8 flex-1 rounded-md border border-stone-200 px-2 text-[13.5px] focus:border-indigo-400 focus:outline-none" />
    </div>
  );
}
