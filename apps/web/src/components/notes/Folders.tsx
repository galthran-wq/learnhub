// Notes on Home: a simple folder tree (folders are plain directories under notes/).
import { useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronRight, FileText, Folder as FolderIcon, FolderPlus, MoreHorizontal } from "lucide-react";
import type { SourceInfo } from "@/lib/api";
import { moveNote } from "@/lib/noteOps";
import type { NoteEntry } from "@/lib/notes";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { NameRow } from "../ProjectHome";
import { popoverCls } from "../ui";

export const folderOf = (path: string) => path.split("/").slice(1, -1).join("/");
export const folderLabel = (f: string) => f ? f.split("/").join(" / ") : "No folder";

/** "Move to" menu: every folder, indented, plus the top level. */
export function MoveMenu({ folders, current, onMove, trigger, align = "end" }: { folders: string[]; current: string; onMove: (folder: string) => void; trigger: ReactNode; align?: "start" | "end" }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} sideOffset={4} onClick={(e) => e.stopPropagation()} className={cn(popoverCls, "w-60")} id="move-menu">
          <div className="px-2.5 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-stone-400">Move to</div>
          {["", ...folders].map((f) => (
            <Popover.Close asChild key={f || "root"}>
              <button data-move-to={f || "No folder"} onClick={() => onMove(f)} style={{ paddingLeft: 10 + (f ? f.split("/").length - 1 : 0) * 16 }}
                className="flex w-full items-center gap-2 rounded-lg py-1.5 pr-2.5 text-left text-[13px] hover:bg-stone-100 [&_svg]:size-3.5 [&_svg]:text-stone-400">
                <FolderIcon /><span className="flex-1 truncate">{f ? f.split("/").pop() : "No folder"}</span>{current === f && <Check className="!text-indigo-600" />}
              </button>
            </Popover.Close>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type TreeProps = {
  project: string; notes: NoteEntry[]; folders: string[]; paths: Set<string>; sources: SourceInfo[];
  onOpen: (path: string) => void; onNewFolder: (name: string, parent: string) => Promise<void> | void;
  adding: null | string; setAdding: (v: null | string) => void;
};

export function NotesTree(props: TreeProps) {
  const { folders, notes, adding, setAdding, onNewFolder } = props;
  return (
    <>
      {adding === "" && <NameRow placeholder="Folder name" onDone={(name) => { if (name) void onNewFolder(name.replace(/\//g, "-"), ""); setAdding(null); }} />}
      <FolderLevel {...props} parent="" depth={0} />
      {notes.filter((n) => folderOf(n.path) === "").sort(byTitle).map((n) => <NoteRow key={n.path} {...props} n={n} depth={0} />)}
      {folders.length === 0 && notes.length === 0 && adding === null && <div className="px-4 py-3 text-[13px] text-stone-500">No notes yet.</div>}
    </>
  );
}
const byTitle = (a: NoteEntry, b: NoteEntry) => a.meta.title.localeCompare(b.meta.title);
const parentOf = (f: string) => f.split("/").slice(0, -1).join("/");

function FolderLevel(props: TreeProps & { parent: string; depth: number }) {
  return <>{props.folders.filter((f) => parentOf(f) === props.parent).map((f) => <FolderRow key={f} {...props} f={f} />)}</>;
}

function FolderRow(props: TreeProps & { f: string; depth: number }) {
  const { f, depth, notes, adding, setAdding, onNewFolder } = props;
  const [open, setOpen] = useState(true);
  const n = notes.filter((x) => folderOf(x.path) === f || folderOf(x.path).startsWith(f + "/")).length;
  return (
    <>
      <div className="group flex w-full items-center gap-1 pr-3 hover:bg-stone-50" style={{ paddingLeft: 8 + depth * 22 }} data-folder-row={f}>
        <button aria-label={open ? "Collapse" : "Expand"} onClick={() => setOpen((o) => !o)} className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700"><ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} /></button>
        <button onClick={() => setOpen((o) => !o)} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left [&_svg]:size-4 [&_svg]:text-stone-400">
          <FolderIcon /><span className="truncate font-medium">{f.split("/").pop()}</span><span className="ml-auto shrink-0 pl-4 text-[12.5px] text-stone-500">{n} note{n === 1 ? "" : "s"}</span>
        </button>
        <button title="New folder inside" aria-label={`New folder in ${f}`} onClick={() => { setOpen(true); setAdding(f); }} className="flex size-7 items-center justify-center rounded-md text-stone-400 opacity-0 hover:bg-stone-100 hover:text-stone-700 group-hover:opacity-100 max-lg:opacity-100"><FolderPlus className="size-4" /></button>
      </div>
      {open && <>
        {adding === f && <NameRow depth={depth + 1} placeholder="Folder name" onDone={(name) => { if (name) void onNewFolder(name.replace(/\//g, "-"), f); setAdding(null); }} />}
        <FolderLevel {...props} parent={f} depth={depth + 1} />
        {notes.filter((x) => folderOf(x.path) === f).sort(byTitle).map((x) => <NoteRow key={x.path} {...props} n={x} depth={depth + 1} />)}
      </>}
    </>
  );
}

function NoteRow({ project, n, depth, folders, paths, sources, onOpen }: TreeProps & { n: NoteEntry; depth: number }) {
  const a = n.meta.anchor;
  const meta = a ? `p. ${a.page} · ${sources.find((s) => s.id === a.source)?.title ?? a.source}` : "";
  return (
    <div className="group flex w-full items-center gap-1 pr-3 hover:bg-stone-50" style={{ paddingLeft: 8 + depth * 22 }} data-note-row={n.meta.title}>
      <span className="size-7 shrink-0" />
      <button onClick={() => onOpen(n.path)} data-open-note={n.path} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-stone-400">
        <FileText /><span className="truncate">{n.meta.title}</span>
        {meta && <span className="ml-auto shrink-0 truncate pl-4 text-[12.5px] text-stone-500">{meta}</span>}
      </button>
      <MoveMenu folders={folders} current={folderOf(n.path)} onMove={async (f) => {
        try { await moveNote(project, n.path, f, paths); toast(`Moved to ${folderLabel(f)}`); } catch (e) { toast(`Could not move: ${(e as Error).message}`); }
      }} trigger={<button aria-label={`Move ${n.meta.title}`} data-note-menu={n.meta.title} title="Move to folder" className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700"><MoreHorizontal className="size-4" /></button>} />
    </div>
  );
}
