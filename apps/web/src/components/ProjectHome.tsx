// Project home: sources (upload + processing status), the notes folder tree, the maps tree and collections.
import { useRef, useState } from "react";
import { AlertCircle, BookOpen, ChevronRight, FolderPlus, List, Map as MapIcon, Plus, Upload } from "lucide-react";
import { api } from "@/lib/api";
import { useProject } from "@/lib/project";
import { createFolder, createNote } from "@/lib/noteOps";
import { mapTitleFromPath, newMapText } from "@/lib/maps";
import { openInTab, sideOf, type Pane, type View } from "@/lib/workspace";
import { toast } from "@/lib/toast";
import { cn, slugify } from "@/lib/utils";
import { NotesTree } from "./notes/Folders";
import { Button, Spinner } from "./ui";

export function lastPage(project: string, source: string): number | null {
  const v = localStorage.getItem(`lh.page.${project}.${source}`);
  return v ? Number(v) : null;
}

export function ProjectHome({ pane, onOpen }: { pane?: Pane; onOpen?: (v: View) => void }) {
  const d = useProject();
  const open = onOpen ?? ((v: View) => openInTab(v, { side: Math.max(0, sideOf(pane!.id)) }));
  const file = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<{ name: string; progress: number; error?: string }[]>([]);
  const [adding, setAdding] = useState<null | string>(null);
  const [newMap, setNewMap] = useState(false);

  const upload = async (files: FileList | null) => {
    for (const f of [...(files ?? [])]) {
      setUploads((u) => [...u, { name: f.name, progress: 0 }]);
      try {
        const s = await api.upload(d.project, f, (p) => setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, progress: p } : x))));
        setUploads((u) => u.filter((x) => x.name !== f.name));
        if (s.existing) toast(`${s.title} is already in this project`);
        d.reloadSources();
      } catch (e) {
        setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, error: (e as Error).message } : x)));
      }
    }
    if (file.current) file.current.value = "";
  };

  const newNote = async () => {
    const path = await createNote(d.project, d.notePaths, { title: "Untitled note" });
    open({ kind: "note", path });
  };

  return (
    <div className="h-full overflow-auto" id="project-home">
      <div className="mx-auto max-w-4xl px-6 pb-24 pt-8 md:px-8">
        <Section title="Sources" action={<>
          <input ref={file} type="file" accept="application/pdf,.pdf" multiple className="hidden" id="upload-input" onChange={(e) => upload(e.target.files)} />
          <Button size="sm" onClick={() => file.current?.click()} id="upload-btn"><Upload />Upload PDF</Button>
        </>}>
          {d.sources === null ? <Spinner /> : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-start gap-5">
              {d.sources.map((s) => {
                const lp = lastPage(d.project, s.id);
                return (
                  <button key={s.id} data-source={s.id} data-status={s.status} className="group text-left" onClick={() => open({ kind: "source", source: s.id, page: lp ?? undefined })}>
                    <div className="flex aspect-[0.77] items-center justify-center rounded-md border border-stone-200 bg-white text-stone-300 shadow-sm transition group-hover:shadow-md">
                      {s.status === "processing" ? <Spinner className="size-5" /> : s.status === "error" ? <AlertCircle className="size-7 text-red-300" /> : <BookOpen className="size-8" strokeWidth={1.2} />}
                    </div>
                    <div className="mt-2.5 line-clamp-2 text-[13.5px] font-medium">{s.title}</div>
                    <div className="text-[12px] text-stone-500" data-source-status>
                      {s.status === "processing" ? "Preparing…" : s.status === "error" ? "Could not read this PDF" : lp ? `p. ${lp} of ${s.pages}` : `${s.pages} pages`}
                    </div>
                    {s.status === "ready" && lp && s.pages ? <div className="mt-1.5 h-1 rounded-full bg-stone-200"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${(lp / s.pages) * 100}%` }} /></div> : null}
                  </button>
                );
              })}
              {uploads.map((u) => (
                <div key={u.name} className="text-left" data-uploading={u.name}>
                  <div className="flex aspect-[0.77] flex-col items-center justify-center gap-3 rounded-md border border-dashed border-stone-300 bg-white px-4 text-stone-400">
                    {u.error ? <AlertCircle className="size-6 text-red-400" /> : <Spinner className="size-5" />}
                    {!u.error && <div className="h-1 w-full rounded-full bg-stone-200"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${u.progress * 100}%` }} /></div>}
                  </div>
                  <div className="mt-2.5 truncate text-[13.5px] font-medium">{u.name}</div>
                  <div className={cn("text-[12px]", u.error ? "text-red-600" : "text-stone-500")}>{u.error ?? "Uploading…"}</div>
                </div>
              ))}
              {d.sources.length === 0 && uploads.length === 0 && (
                <button onClick={() => file.current?.click()} className="flex aspect-[0.77] flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 text-[13px] text-stone-500 hover:bg-white">
                  <Upload className="size-5" />Upload a PDF
                </button>
              )}
            </div>
          )}
        </Section>

        <Section title="Notes" action={<>
          <Button size="sm" id="new-folder" onClick={() => setAdding("")}><FolderPlus />New folder</Button>
          <Button size="sm" id="home-new-note" onClick={newNote}><Plus />New note</Button>
        </>}>
          <Rows>
            <NotesTree project={d.project} notes={d.notes ?? []} folders={d.folders} paths={d.notePaths} adding={adding} setAdding={setAdding}
              onOpen={(path) => open({ kind: "note", path })} sources={d.sources ?? []}
              onNewFolder={async (name, parent) => { await createFolder(d.project, parent ? `${parent}/${name}` : name); }} />
          </Rows>
          <p className="mt-2 text-[12.5px] text-stone-500">Notes pinned to a passage also appear as cards in the book's margin. Select text and choose New note, or click "Note here" in the margin.</p>
        </Section>

        <Section title="Maps" action={<Button size="sm" id="new-map" onClick={() => setNewMap(true)}><Plus />New map</Button>}>
          <Rows>
            {newMap && <NameRow placeholder="Map name" onDone={async (name) => {
              setNewMap(false);
              if (!name) return;
              const path = `maps/${slugify(name, "map")}.excalidraw`;
              try { await api.write(d.project, path, newMapText(name), null, "application/json"); } catch { /* exists */ }
              open({ kind: "map", path });
            }} />}
            <MapTree maps={d.maps ?? []} onOpen={(path) => open({ kind: "map", path })} />
            {(d.maps ?? []).length === 0 && !newMap && <div className="px-4 py-3 text-[13px] text-stone-500">No maps yet.</div>}
          </Rows>
        </Section>

        <Section title="Collections">
          <Rows>
            {(d.collections ?? []).map((c) => (
              <button key={c} data-collection={c} onClick={() => open({ kind: "collection", name: c })} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-stone-50 [&_svg]:size-4 [&_svg]:text-stone-400">
                <List /><span className="font-medium">{c.replace(/[-_]+/g, " ").replace(/^\w/, (x) => x.toUpperCase())}</span>
              </button>
            ))}
            {(d.collections ?? []).length === 0 && <div className="px-4 py-3 text-[13px] text-stone-500">No collections yet. The tutor keeps vocabulary lists here as you read.</div>}
          </Rows>
        </Section>
      </div>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-9">
      <div className="mb-3 flex h-8 items-center gap-1"><h2 className="text-[12px] font-medium uppercase tracking-wide text-stone-500">{title}</h2><div className="flex-1" />{action}</div>
      {children}
    </section>
  );
}
export const Rows = ({ children }: { children: React.ReactNode }) => <div className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">{children}</div>;

export function NameRow({ placeholder, onDone, depth = 0 }: { placeholder: string; onDone: (name: string) => void; depth?: number }) {
  const [v, setV] = useState("");
  const done = useRef(false);
  const finish = (name: string) => { if (done.current) return; done.current = true; onDone(name); };
  return (
    <div className="flex items-center gap-3 py-1.5 pr-3" style={{ paddingLeft: 16 + depth * 22 }}>
      <input autoFocus id="name-input" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") finish(v.trim()); if (e.key === "Escape") finish(""); }} onBlur={() => finish(v.trim())}
        className="h-8 flex-1 rounded-md border border-stone-200 px-2 text-[13.5px] focus:border-indigo-400 focus:outline-none" />
    </div>
  );
}

function MapTree({ maps, onOpen }: { maps: string[]; onOpen: (path: string) => void }) {
  // a map's submaps live in the folder of the same name: maps/ch5.excalidraw + maps/ch5/*.excalidraw
  const top = maps.filter((m) => !maps.some((o) => o !== m && m.startsWith(o.replace(/\.excalidraw$/, "/"))));
  return <>{top.sort().map((m) => <MapRow key={m} path={m} maps={maps} depth={0} onOpen={onOpen} />)}</>;
}
function MapRow({ path, maps, depth, onOpen }: { path: string; maps: string[]; depth: number; onOpen: (p: string) => void }) {
  const dir = path.replace(/\.excalidraw$/, "/");
  const children = maps.filter((m) => m.startsWith(dir) && !m.slice(dir.length).replace(/\.excalidraw$/, "").includes("/"));
  const [open, setOpen] = useState(depth === 0);
  return (
    <>
      <div className="flex w-full items-center gap-1 pr-4 hover:bg-stone-50" style={{ paddingLeft: 8 + depth * 22 }} data-map-row={path}>
        {children.length > 0
          ? <button aria-label={open ? "Collapse" : "Expand"} onClick={() => setOpen((o) => !o)} className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100"><ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} /></button>
          : <span className="size-7" />}
        <button onClick={() => onOpen(path)} data-map={path} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left [&_svg]:size-4 [&_svg]:text-stone-400">
          <MapIcon /><span className="truncate font-medium">{mapTitleFromPath(path)}</span>
          {children.length > 0 && <span className="ml-auto shrink-0 pl-4 text-[12.5px] text-stone-500">{children.length} submap{children.length > 1 ? "s" : ""}</span>}
        </button>
      </div>
      {open && children.sort().map((c) => <MapRow key={c} path={c} maps={maps} depth={depth + 1} onOpen={onOpen} />)}
    </>
  );
}

