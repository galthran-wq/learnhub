import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText, FolderPlus, Map as MapIcon, ListChecks, Brain, Upload, Plus, Layers } from "lucide-react";
import { NotesTree } from "@/components/Folders";
import { MAP_TREE, countSubmaps, type MapNode } from "@/lib/maps";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { renderThumb, type Book } from "@/lib/pdf";
import type { Folder, Note } from "@/types";

type Props = { book: Book | null; lastPage: number; notes: Note[]; folders: Folder[]; onOpenBook: () => void; onOpenNote: (id: string) => void; onOpenMap: (name: string) => void; onNewNote: () => void; onNewFolder: (name: string, parent: string | null) => void; onMoveNote: (note: string, folder: string | null) => void; onOpenMemory: () => void; onMock: () => void };

export function Home({ book, lastPage, notes, folders, onOpenBook, onOpenNote, onOpenMap, onNewNote, onNewFolder, onMoveNote, onOpenMemory, onMock }: Props) {
  const [adding, setAdding] = useState<null | string>(null);
  const thumb = useRef<HTMLDivElement>(null);
  useEffect(() => { if (book && thumb.current) renderThumb(book.doc, thumb.current, 168); }, [book]);
  const total = book?.sizes.length ?? 244;
  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-4xl px-8 pb-24 pt-10">
        <button className="mb-1 flex items-center gap-1.5 rounded-md text-2xl font-semibold tracking-tight hover:text-stone-600" onClick={onMock}>
          Python, from the start <ChevronDown className="size-5 text-stone-400" />
        </button>
        <p className="mb-8 text-[13px] text-stone-500">Last studied today · chapter 5</p>

        <Section title="Sources" action={<Button size="sm" variant="ghost" onClick={onMock}><Upload />Upload PDF</Button>}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-start gap-6">
            <button className="group text-left" onClick={onOpenBook} data-open="book">
              <div className="aspect-[0.77] overflow-hidden rounded-md border border-stone-200 bg-white shadow-sm transition group-hover:shadow-md">
                <div ref={thumb} className="h-full w-full" />
              </div>
              <div className="mt-2.5 text-[13.5px] font-medium">Think Python</div>
              <div className="text-[12px] text-stone-500">p. {lastPage} of {total}</div>
              <div className="mt-1.5 h-1 rounded-full bg-stone-200"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${(lastPage / total) * 100}%` }} /></div>
            </button>
            {[["Recursion lecture notes", "18 pages · not started"], ["Stack frames explained", "9 pages · p. 3"]].map(([t, m]) => (
              <button key={t} className="group text-left" onClick={onMock}>
                <div className="flex aspect-[0.77] items-center justify-center rounded-md border border-stone-200 bg-white text-stone-300 shadow-sm transition group-hover:shadow-md"><FileText className="size-8" strokeWidth={1.2} /></div>
                <div className="mt-2.5 text-[13.5px] font-medium">{t}</div>
                <div className="text-[12px] text-stone-500">{m}</div>
              </button>
            ))}
          </div>
        </Section>

        <Section title="Notes" action={<><Button size="sm" variant="ghost" id="new-folder" onClick={() => setAdding("root")}><FolderPlus />New folder</Button><Button size="sm" variant="ghost" id="home-new-note" onClick={onNewNote}><Plus />New note</Button></>}>
          <Rows><NotesTree folders={folders} notes={notes} onOpen={onOpenNote} onMove={onMoveNote} onNewFolder={onNewFolder} adding={adding} setAdding={setAdding} /></Rows>
          <p className="mt-2 text-[12.5px] text-stone-500">Notes anchored to a passage also appear as cards in the book's margin. Select text and choose New note, or click the margin, to write one there.</p>
        </Section>

        <Section title="Maps" action={<Button size="sm" variant="ghost" onClick={onMock}><Plus />New map</Button>}>
          <Rows><MapTree nodes={MAP_TREE} depth={0} onOpen={onOpenMap} /></Rows>
        </Section>

        <Section title="Lists">
          <Rows>
            <Row icon={<ListChecks />} title="Terms" meta="23 items · kept by the tutor" onClick={onMock} />
            <Row icon={<ListChecks />} title="Exercises to redo" meta="4 items" onClick={onMock} />
          </Rows>
        </Section>

        <Section title="Tutor">
          <Rows><Row icon={<Brain />} title="What the tutor knows about you" meta="MEMORY.md · updated today" onClick={onOpenMemory} /></Rows>
        </Section>
      </div>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-9">
      <div className="mb-3 flex h-8 items-center"><h2 className="text-[12px] font-medium uppercase tracking-wide text-stone-500">{title}</h2><div className="flex-1" />{action}</div>
      {children}
    </section>
  );
}
const Rows = ({ children }: { children: React.ReactNode }) => <div className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">{children}</div>;
function Row({ icon, title, meta, onClick, ...rest }: { icon: React.ReactNode; title: string; meta: string; onClick: () => void; [k: string]: unknown }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-stone-50 [&_svg]:size-4 [&_svg]:text-stone-400" {...rest}>
      {icon}<span className="font-medium">{title}</span><span className="ml-auto truncate pl-4 text-[12.5px] text-stone-500">{meta}</span>
    </button>
  );
}

function MapTree({ nodes, depth, onOpen }: { nodes: MapNode[]; depth: number; onOpen: (name: string) => void }) {
  return <>{nodes.map(n => <MapRow key={n.name} n={n} depth={depth} onOpen={onOpen} />)}</>;
}
function MapRow({ n, depth, onOpen }: { n: MapNode; depth: number; onOpen: (name: string) => void }) {
  const [open, setOpen] = useState(depth === 0);
  const subs = countSubmaps(n);
  return (
    <>
      <div className="flex w-full items-center gap-1 pr-4 hover:bg-stone-50" style={{ paddingLeft: 8 + depth * 22 }} data-map-row={n.name}>
        {n.children.length > 0
          ? <button aria-label={open ? "Collapse" : "Expand"} data-expand={n.name} onClick={() => setOpen(o => !o)} className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700"><ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} /></button>
          : <span className="size-7" />}
        <button onClick={() => onOpen(n.name)} data-map={n.name} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left [&_svg]:size-4 [&_svg]:text-stone-400">
          {n.children.length ? <Layers /> : <MapIcon />}<span className="truncate font-medium">{n.title}</span>
          <span className="ml-auto shrink-0 pl-4 text-[12.5px] text-stone-500">{n.boxes} boxes{subs ? ` · ${subs} submap${subs > 1 ? "s" : ""}` : ""}</span>
        </button>
      </div>
      {open && <MapTree nodes={n.children} depth={depth + 1} onOpen={onOpen} />}
    </>
  );
}
