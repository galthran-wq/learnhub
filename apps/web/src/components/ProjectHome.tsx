// Project home (ui-v4, Goodnotes style): the project's name as a menu, one "+ New", a "Continue reading" card, then
// books (folders and covers), notes (folders and note cards), maps and collections. Every item has a ⋯ menu:
// Open beside, Rename, Move, Delete (with Undo).
import { shell } from "@/lib/host";
import { native } from "@/lib/nativeBridge";
import { pageLabel } from "@/lib/labels";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowRight, BookOpen, ChevronDown, ChevronRight, Columns2, Ellipsis, FolderInput, FolderPlus, LayoutGrid, Library, LogOut, Pencil, Plus, Settings, Sparkles, SquareCode, SquarePen, Trash2, Waypoints } from "lucide-react";
import { nbApi, type NotebookInfo } from "@/lib/notebooks";
import { api, type SourceInfo } from "@/lib/api";
import { chat, loadChats, openChat, setChatOpen } from "@/lib/chat";
import { coverFor } from "@/lib/covers";
import { coarse } from "@/lib/host";
import { bookFolders, bookPaths, createBookFolder, deleteBookFolder, deleteWithUndo, moveBook, notePaths, renameBook, renameBookFolder, renameMap, renameNote, renameProject, trash } from "@/lib/manage";
import { useFileChanges } from "@/lib/data";
import { mapTitleFromPath, newMapText } from "@/lib/maps";
import { createFolder, createNote, moveNote } from "@/lib/noteOps";
import type { NoteEntry } from "@/lib/notes";
import { useProject, viewTitle } from "@/lib/project";
import { useTutorNotes } from "@/lib/tutorNotes";
import { go } from "@/lib/router";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { closeTab, openInTab, sideOf, useLayout, ws, type Pane, type View } from "@/lib/workspace";
import { cn, shortDate, slugify } from "@/lib/utils";
import { Button, Menu, Spinner, prompt, type MenuItem } from "./ui";

export function lastPage(project: string, source: string): number | null {
  const v = localStorage.getItem(`lh.page.${project}.${source}`);
  return v ? Number(v) : null;
}
/** The book read last in this project (the reader records it). */
export function lastRead(project: string): string | null {
  try { return JSON.parse(localStorage.getItem(`lh.lastRead.${project}`) ?? "null")?.source ?? null; } catch { return null; }
}

/** The book card's line while the tutor reviews the book, or when the review stopped (the book guide, 0024). */
function reviewing(s: SourceInfo): string | null {
  const g = s.guide;
  if (!g || s.status !== "ready") return null;
  if (g.status === "queued") return "Tutor will review the book…";
  if (g.status === "running") return `Tutor is reviewing the book… ${g.done ?? 0}/${g.total ?? "?"} chapters`;
  if (g.status === "partial") return `Tutor's review stopped at ${g.done ?? 0}/${g.total ?? "?"} chapters`;
  return null;
}

/** The drag type of a book card dragged onto a book folder. */
const BOOK_DRAG = "application/x-lh-book";

/** The book folders (sources/folders.json plus the folders books are in), kept fresh. */
function useBookFolders(project: string, sources: SourceInfo[] | null) {
  const [folders, setFolders] = useState<string[] | null>(null);
  const reload = useCallback(() => { bookFolders(project).then(setFolders).catch(() => setFolders([])); }, [project]);
  useEffect(() => { reload(); }, [reload, sources]);
  useFileChanges(project, (p) => p === "sources/folders.json", reload);
  return { folders, reload };
}

const folderOf = (path: string) => path.split("/").slice(1, -1).join("/");
const parentOf = (f: string) => f.split("/").slice(0, -1).join("/");

export function ProjectHome({ pane, onOpen }: { pane?: Pane; onOpen?: (v: View) => void }) {
  const d = useProject();
  const layout = useLayout();
  const open = onOpen ?? ((v: View) => openInTab(v, { side: Math.max(0, sideOf(pane!.id)) }));
  /** Open beside: in the other side of a split, or as a new split. */
  const beside = (v: View) => openInTab(v, { side: layout.sides.length === 2 ? 1 - Math.max(0, sideOf(pane!.id)) : 1 });
  const file = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<{ name: string; progress: number; error?: string }[]>([]);
  const [folder, setFolder] = useState("");
  const [bookFolder, setBookFolder] = useState(""); // the book folder open in Books ("" = the top level)
  const { folders: bookFolderList, reload: reloadBookFolders } = useBookFolders(d.project, d.sources);
  const [dropOn, setDropOn] = useState<string | null>(null); // the folder (or "" = Books) a dragged book is over
  useEffect(() => { if (bookFolder && bookFolderList && !bookFolderList.includes(bookFolder)) setBookFolder(""); }, [bookFolder, bookFolderList]);
  const tn = useTutorNotes(d.project);
  const [memOpen, setMemOpen] = useState(false);

  const upload = async (files: FileList | null) => {
    for (const f of [...(files ?? [])]) {
      setUploads((u) => [...u, { name: f.name, progress: 0 }]);
      try {
        const s = await api.upload(d.project, f, (p) => setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, progress: p } : x))), bookFolder || undefined);
        setUploads((u) => u.filter((x) => x.name !== f.name));
        if (s.existing) toast(`${s.title} is already in this project`);
        d.reloadSources();
      } catch (e) {
        setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, error: (e as Error).message } : x)));
      }
    }
    if (file.current) file.current.value = "";
  };
  const newNote = async () => open({ kind: "note", path: await createNote(d.project, d.notePaths, { title: "Untitled note", folder }) });
  const newMap = async () => {
    const name = await prompt({ title: "New map", placeholder: "Map name", ok: "Create" });
    if (!name) return;
    let path = `maps/${slugify(name, "map")}.excalidraw`;
    for (let i = 2; d.maps?.includes(path); i++) path = `maps/${slugify(name, "map")}-${i}.excalidraw`;
    try { await api.write(d.project, path, newMapText(name), null, "application/json"); } catch { /* exists */ }
    open({ kind: "map", path });
  };
  const newFolder = async () => {
    const name = await prompt({ title: "New note folder", placeholder: "Folder name", ok: "Create" });
    if (name) await createFolder(d.project, folder ? `${folder}/${name.replace(/\//g, "-")}` : name.replace(/\//g, "-"));
  };
  const newBookFolder = async (): Promise<string | null> => {
    const name = await prompt({ title: "New book folder", placeholder: "Folder name, e.g. French", ok: "Create" });
    if (!name) return null;
    try { const r = await createBookFolder(d.project, name); reloadBookFolders(); return r.name; }
    catch (e) { toast(`Could not create the folder: ${(e as Error).message}`); return null; }
  };
  const toBookFolder = async (s: SourceInfo, f: string) => {
    if ((s.folder ?? "") === f) return;
    try { await moveBook(d.project, s.id, f); d.reloadSources(); reloadBookFolders(); toast(f ? `Moved to ${f}` : "Moved out of the folder"); }
    catch (e) { toast(`Could not move: ${(e as Error).message}`); }
  };
  /** Drop targets for a dragged book card: a folder card, or the "Books" crumb (back to the top level). */
  const dropTarget = (f: string) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(BOOK_DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setDropOn(f); } },
    onDragLeave: () => setDropOn((cur) => (cur === f ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(BOOK_DRAG);
      setDropOn(null);
      const s = d.sources?.find((x) => x.id === id);
      if (s) { e.preventDefault(); void toBookFolder(s, f); }
    },
  });
  const closeTabsOf = (match: (v: View) => boolean) => { for (const t of ws.get().layout.tabs) if (match(t.view)) closeTab(t.id); };

  const continueId = lastRead(d.project);
  const cont = d.sources?.find((s) => s.id === continueId && s.status === "ready") ?? null;
  const notesHere = (d.notes ?? []).filter((n) => folderOf(n.path) === folder).sort((a, b) => (b.meta.updated ?? "").localeCompare(a.meta.updated ?? ""));
  const foldersHere = d.folders.filter((f) => parentOf(f) === folder);
  const topMaps = (d.maps ?? []).filter((m) => !(d.maps ?? []).some((o) => o !== m && m.startsWith(o.replace(/\.excalidraw$/, "/")))).sort();

  const bookMenu = (s: SourceInfo): MenuItem[] => [
    { label: "Open beside", icon: <Columns2 />, id: "open-beside", onSelect: () => beside({ kind: "source", source: s.id, page: lastPage(d.project, s.id) ?? undefined }) },
    { label: "Rename", icon: <Pencil />, id: "rename", onSelect: async () => { const t = await prompt({ title: "Rename book", value: s.title }); if (t && t !== s.title) { try { await renameBook(d.project, s.id, t); d.reloadSources(); } catch (e) { toast(`Could not rename: ${(e as Error).message}`); } } } },
    "-",
    { heading: "Move to folder" },
    ...(bookFolderList ?? []).filter((f) => f !== s.folder).map((f) => ({ label: f, icon: <FolderInput />, id: `book-move-to-${f}`, onSelect: () => void toBookFolder(s, f) })),
    ...(s.folder ? [{ label: "Top level", sub: "Out of the folder", icon: <FolderInput />, id: "book-move-to-root", onSelect: () => void toBookFolder(s, "") }] : []),
    { label: "New folder…", icon: <FolderPlus />, id: "book-move-to-new", onSelect: async () => { const f = await newBookFolder(); if (f) await toBookFolder(s, f); } },
    "-",
    { label: "Delete", icon: <Trash2 />, danger: true, id: "delete", onSelect: () => void deleteWithUndo(d.project, bookPaths(s.id), s.title, () => { closeTabsOf((v) => v.kind === "source" && v.source === s.id); d.reloadSources(); }) },
  ];
  const bookFolderMenu = (f: string, count: number): MenuItem[] => [
    { label: "Open", icon: <FolderInput />, id: "open", onSelect: () => setBookFolder(f) },
    { label: "Rename", icon: <Pencil />, id: "rename", onSelect: async () => {
      const t = await prompt({ title: "Rename folder", value: f });
      if (!t || t === f) return;
      try { const r = await renameBookFolder(d.project, f, t); if (bookFolder === f) setBookFolder(r.name); d.reloadSources(); reloadBookFolders(); }
      catch (e) { toast(`Could not rename: ${(e as Error).message}`); }
    } },
    "-",
    { label: count ? "Delete (move its books out first)" : "Delete", icon: <Trash2 />, danger: true, disabled: count > 0, id: "delete", onSelect: () => {
      deleteBookFolder(d.project, f).then(() => { reloadBookFolders(); toast(`Deleted the folder “${f}”`); }).catch((e) => toast((e as Error).message));
    } },
  ];
  const noteMenu = (n: NoteEntry): MenuItem[] => {
    const cur = folderOf(n.path);
    const targets = ["", ...d.folders].filter((f) => f !== cur);
    return [
      { label: "Open beside", icon: <Columns2 />, id: "open-beside", onSelect: () => beside({ kind: "note", path: n.path }) },
      { label: "Rename", icon: <Pencil />, id: "rename", onSelect: async () => { const t = await prompt({ title: "Rename note", value: n.meta.title }); if (t && t !== n.meta.title) await renameNote(d.project, n.path, t).catch((e) => toast(`Could not rename: ${(e as Error).message}`)); } },
      ...(d.folders.length ? ["-" as const, { heading: "Move to" }, ...targets.map((f) => ({
        label: f ? f.split("/").join(" / ") : "No folder", icon: <FolderInput />, id: `move-to-${f || "root"}`,
        onSelect: () => { moveNote(d.project, n.path, f, d.notePaths).then(() => toast(f ? `Moved to ${f}` : "Moved out of the folder")).catch((e) => toast(`Could not move: ${(e as Error).message}`)); },
      }))] : []),
      "-",
      { label: "Delete", icon: <Trash2 />, danger: true, id: "delete", onSelect: () => void deleteWithUndo(d.project, notePaths(n.path), n.meta.title, () => closeTabsOf((v) => v.kind === "note" && v.path === n.path)) },
    ];
  };
  const folderMenu = (f: string): MenuItem[] => {
    const empty = !(d.notes ?? []).some((n) => n.path.startsWith(`notes/${f}/`)) && !d.folders.some((x) => x.startsWith(f + "/"));
    return [
      { label: "Open", icon: <FolderInput />, onSelect: () => setFolder(f) },
      "-",
      { label: empty ? "Delete" : "Delete (move its notes out first)", icon: <Trash2 />, danger: true, disabled: !empty, id: "delete", onSelect: () => void trash(d.project, [`notes/${f}/`]).catch((e) => toast((e as Error).message)) },
    ];
  };
  const notebookMenu = (n: NotebookInfo): MenuItem[] => [
    { label: "Open beside", icon: <Columns2 />, id: "open-beside", onSelect: () => beside({ kind: "notebook", path: n.path }) },
    "-",
    { label: "Delete", icon: <Trash2 />, danger: true, id: "delete", onSelect: () => void deleteWithUndo(d.project, [n.path, `notebooks/__marimo__/session/${n.notebook}.py.json`, `notebooks/${n.notebook}.artifacts.json`], n.title, () => closeTabsOf((v) => v.kind === "notebook" && v.path === n.path)) },
  ];
  const mapMenu = (m: string): MenuItem[] => [
    { label: "Open beside", icon: <Columns2 />, id: "open-beside", onSelect: () => beside({ kind: "map", path: m }) },
    { label: "Rename", icon: <Pencil />, id: "rename", onSelect: async () => { const cur = viewTitle(d, { kind: "map", path: m }); const t = await prompt({ title: "Rename map", value: cur }); if (t && t !== cur) await renameMap(d.project, m, t).catch((e) => toast(`Could not rename: ${(e as Error).message}`)); } },
    "-",
    { label: "Delete", icon: <Trash2 />, danger: true, id: "delete", onSelect: () => void deleteWithUndo(d.project, [m], viewTitle(d, { kind: "map", path: m }), () => closeTabsOf((v) => v.kind === "map" && v.path === m)) },
  ];

  const newItems: MenuItem[] = [
    { label: "Add book", sub: "Upload a PDF", icon: <BookOpen />, id: "add-book", onSelect: () => file.current?.click() },
    { label: "New note", icon: <SquarePen />, id: "new-note", onSelect: () => void newNote() },
    { label: "New map", icon: <Waypoints />, id: "new-map", onSelect: () => void newMap() },
    { label: "New notebook", sub: "Python, marimo", icon: <SquareCode />, id: "new-notebook", onSelect: () => void newNotebook(open) },
    { label: "New book folder", icon: <FolderPlus />, id: "new-book-folder", onSelect: () => void newBookFolder() },
    { label: "New note folder", icon: <FolderPlus />, id: "new-folder", onSelect: () => void newFolder() },
  ];
  const booksHere = (d.sources ?? []).filter((s) => (s.folder ?? "") === bookFolder);
  if (bookFolder) booksHere.sort((a, b) => (b.added ?? "").localeCompare(a.added ?? "") || b.id.localeCompare(a.id)); // a folder: newest first
  const bookFoldersHere = bookFolder ? [] : (bookFolderList ?? []);

  return (
    <div className="h-full overflow-auto bg-[#fbfaf8]" id="project-home">
      <input ref={file} type="file" accept="application/pdf,.pdf" multiple className="hidden" id="upload-input" onChange={(e) => upload(e.target.files)} />
      <div className={cn("mx-auto max-w-[1120px] pb-20", coarse ? "px-6 pt-7" : "px-8 pt-9 md:px-12")}>
        <div className="mb-7 flex items-center gap-3">
          <ProjectMenu />
          <div className="flex-1" />
          <Menu align="end" label="New" items={newItems} trigger={<Button variant="outline" id="home-new"><Plus />New</Button>} />
        </div>

        {cont && <ContinueCard s={cont} onOpen={() => open({ kind: "source", source: cont.id, page: lastPage(d.project, cont.id) ?? undefined })} />}

        <SecHead title={bookFolder ? <span className="flex items-center gap-1.5"><button {...dropTarget("")} className={cn("rounded-md font-semibold text-stone-500 hover:text-stone-900", dropOn === "" && "bg-accent-soft text-accent", coarse && "-my-2 min-h-11 px-1")} data-book-crumb-up onClick={() => setBookFolder("")}>Books</button><ChevronRight className="size-4 text-stone-500" /><span data-book-folder-title>{bookFolder}</span></span> : "Books"}
          count={bookFolder ? booksHere.length : d.sources?.length} />
        {d.sources === null ? <Spinner /> : (
          <Grid>
            {bookFoldersHere.map((f) => {
              const n = d.sources!.filter((s) => s.folder === f).length;
              return (
                <Item key={`folder:${f}`} data={{ "data-book-folder": f, ...(dropOn === f ? { "data-drop": "" } : {}) }} dnd={dropTarget(f)} name={f} sub="Folder" menu={bookFolderMenu(f, n)} onOpen={() => setBookFolder(f)} bare>
                  <div className="flex aspect-[3/4] items-end">
                    <div className={cn("relative aspect-[5/4] w-full rounded-[2px_8px_8px_8px]", dropOn === f && "ring-2 ring-accent ring-offset-2")}>
                      <div className="absolute left-0 top-0 h-[14%] w-2/5 rounded-t-md bg-[#d6cfc2]" />
                      <div className="absolute inset-x-0 bottom-0 top-[10%] rounded-[2px_8px_8px_8px] bg-gradient-to-b from-[#e9e1d2] to-[#ddd3c1] shadow-[var(--sh-sm)]" />
                      <BookOpen className="absolute bottom-3 right-3 size-4 text-stone-500" />
                      <span className="absolute bottom-2.5 left-3 text-meta text-stone-700" data-book-count>{n} book{n === 1 ? "" : "s"}</span>
                    </div>
                  </div>
                </Item>
              );
            })}
            {booksHere.map((s) => {
              const lp = lastPage(d.project, s.id);
              const pct = lp && s.pages ? Math.round((lp / s.pages) * 100) : 0;
              return (
                <Item key={s.id} data={{ "data-source": s.id, "data-status": s.status, ...(s.guide?.status ? { "data-guide": s.guide.status } : {}) }} name={s.title}
                  sub={s.status === "processing" ? "Preparing…" : s.status === "error" ? "Could not read this PDF" : lp ? `p. ${pageLabel(s.id, lp)} · ${pct}%` : `${s.pages ?? "?"} pages`}
                  note={reviewing(s)}
                  menu={s.status === "processing" ? undefined : bookMenu(s)}
                  dnd={s.status === "processing" ? undefined : { draggable: true, onDragStart: (e) => { e.dataTransfer.setData(BOOK_DRAG, s.id); e.dataTransfer.effectAllowed = "move"; }, onDragEnd: () => setDropOn(null) }}
                  onOpen={() => open({ kind: "source", source: s.id, page: lp ?? undefined })}>
                  <Cover s={s} progress={pct} />
                </Item>
              );
            })}
            {uploads.map((u) => (
              <div key={u.name} className="min-w-0" data-uploading={u.name}>
                <div className="flex aspect-[3/4] flex-col items-center justify-center gap-3 rounded-md border-[1.5px] border-dashed border-stone-300 px-4 text-stone-500">
                  {u.error ? <AlertCircle className="size-6 text-red-600" /> : <Spinner className="size-5" />}
                  {!u.error && <div className="h-1 w-full rounded-full bg-stone-200"><div className="h-full rounded-full bg-accent" style={{ width: `${u.progress * 100}%` }} /></div>}
                </div>
                <div className="mt-2.5 truncate text-ui font-medium">{u.name}</div>
                <div className={cn("truncate text-meta", u.error ? "text-red-700" : "text-stone-500")}>{u.error ?? "Uploading…"}</div>
              </div>
            ))}
            <button id="upload-btn" onClick={() => file.current?.click()} className="group min-w-0 text-left">
              <div className="flex aspect-[3/4] items-center justify-center rounded-md border-[1.5px] border-dashed border-stone-300 text-stone-500 transition-colors group-hover:border-accent group-hover:text-accent"><Plus className="size-6" /></div>
              <div className="mt-2.5 text-ui font-medium">Add book</div>
              <div className="text-meta text-stone-500">{bookFolder ? `PDF, in ${bookFolder}` : "PDF"}</div>
            </button>
          </Grid>
        )}

        {!folder && tn.visible && <>
          <SecHead title={memOpen ? <span className="flex items-center gap-1.5"><button className="font-semibold text-stone-500 hover:text-stone-900" data-crumb-tutor onClick={() => setMemOpen(false)}>Tutor notes</button><ChevronRight className="size-4 text-stone-500" />Memory</span> : "Tutor notes"} count={memOpen ? tn.memories.length + 1 : tn.top.length} />
          <Grid>
            {(memOpen ? [...tn.top.filter((n) => n.kind === "memory-index"), ...tn.memories] : tn.top).map((n) => (
              n.kind === "memory-index" && !memOpen ? (
                <Item key={n.path} data={{ "data-tutor-note": n.path }} name="Memory" sub={`${tn.memories.length} memor${tn.memories.length === 1 ? "y" : "ies"}`} onOpen={() => setMemOpen(true)} bare>
                  <div className="flex aspect-[3/4] items-end">
                    <div className="relative aspect-[5/4] w-full">
                      <div className="absolute left-0 top-0 h-[14%] w-2/5 rounded-t-md bg-[#ddd3e6]" />
                      <div className="absolute inset-x-0 bottom-0 top-[10%] rounded-[2px_8px_8px_8px] bg-gradient-to-b from-[#ebe4f0] to-[#e0d7e8] shadow-[var(--sh-sm)]" />
                      <Sparkles className="absolute bottom-3 right-3 size-4 text-stone-500" />
                    </div>
                  </div>
                </Item>
              ) : (
                <Item key={n.path} data={{ "data-tutor-note": n.path, "data-kind": n.kind }} name={n.kind === "memory-index" ? "Index" : n.title} sub={n.sub} onOpen={() => open({ kind: "note", path: n.path })}>
                  <div className="flex h-full flex-col bg-[#fdfbff] bg-[linear-gradient(transparent_23px,rgba(120,113,108,.08)_24px)] bg-[length:100%_24px] bg-[position:0_40px] p-3.5">
                    <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-accent"><Sparkles className="size-3" />Tutor</span>
                    <b className="mt-1 font-serif text-ui font-semibold leading-tight text-stone-900">{n.kind === "memory-index" ? "Memory index" : n.title}</b>
                    <p className="mt-1 line-clamp-5 text-meta leading-6 text-stone-700">{n.excerpt}</p>
                  </div>
                </Item>
              )
            ))}
          </Grid>
        </>}

        <SecHead title={folder ? <span className="flex items-center gap-1.5"><button className="font-semibold text-stone-500 hover:text-stone-900" data-crumb-up onClick={() => setFolder(parentOf(folder))}>Notes</button><ChevronRight className="size-4 text-stone-500" />{folder.split("/").join(" / ")}</span> : "Notes"} count={folder ? notesHere.length : d.notes?.length} />
        <Grid>
          {foldersHere.map((f) => {
            const n = (d.notes ?? []).filter((x) => x.path.startsWith(`notes/${f}/`)).length;
            return (
              <Item key={f} data={{ "data-folder": f }} name={f.split("/").pop()!} sub="Folder" menu={folderMenu(f)} onOpen={() => setFolder(f)} bare>
                <div className="flex aspect-[3/4] items-end">
                  <div className="relative aspect-[5/4] w-full">
                    <div className="absolute left-0 top-0 h-[14%] w-2/5 rounded-t-md bg-[#d9d4cc]" />
                    <div className="absolute inset-x-0 bottom-0 top-[10%] rounded-[2px_8px_8px_8px] bg-gradient-to-b from-[#e7e2da] to-[#ddd7ce] shadow-[var(--sh-sm)]" />
                    <span className="absolute bottom-2.5 left-3 text-meta text-stone-700">{n} note{n === 1 ? "" : "s"}</span>
                  </div>
                </div>
              </Item>
            );
          })}
          {notesHere.map((n) => (
            <Item key={n.path} data={{ "data-open-note": n.path }} name={n.meta.title}
              sub={[n.meta.anchor ? `p. ${pageLabel(n.meta.anchor.source, n.meta.anchor.page)}` : "", n.meta.updated ? shortDate(Date.parse(n.meta.updated)) : ""].filter(Boolean).join(" · ") || "Note"}
              menu={noteMenu(n)} onOpen={() => open({ kind: "note", path: n.path })}>
              <div className="flex h-full flex-col gap-1.5 bg-[#fffefc] bg-[linear-gradient(transparent_23px,rgba(120,113,108,.08)_24px)] bg-[length:100%_24px] bg-[position:0_40px] p-3.5">
                <b className="font-serif text-ui font-semibold leading-tight text-stone-900">{n.meta.title}</b>
                <p className="line-clamp-5 text-meta leading-6 text-stone-700">{n.excerpt}</p>
              </div>
            </Item>
          ))}
          <button id="home-new-note" onClick={() => void newNote()} className="group min-w-0 text-left">
            <div className="flex aspect-[3/4] items-center justify-center rounded-md border-[1.5px] border-dashed border-stone-300 text-stone-500 transition-colors group-hover:border-accent group-hover:text-accent"><Plus className="size-6" /></div>
            <div className="mt-2.5 text-ui font-medium">New note</div>
            <div className="text-meta text-stone-500">{folder ? `In ${folder.split("/").pop()}` : "Markdown"}</div>
          </button>
        </Grid>

        {!folder && (topMaps.length > 0 ? <>
          <SecHead title="Maps" count={topMaps.length} />
          <Grid>
            {topMaps.map((m, i) => {
              const subs = (d.maps ?? []).filter((x) => x !== m && x.startsWith(m.replace(/\.excalidraw$/, "/"))).length;
              return (
                <Item key={m} data={{ "data-map": m }} name={d.mapTitles.get(m) ?? mapTitleFromPath(m)} sub={subs ? `${subs} submap${subs > 1 ? "s" : ""}` : "Map"} menu={mapMenu(m)} onOpen={() => open({ kind: "map", path: m })}>
                  <div className="grid h-full place-items-center bg-[#fcfcfb]"><MapThumb i={i} /></div>
                </Item>
              );
            })}
          </Grid>
        </> : <SecHead title="Maps" count={0} action={<Button size="sm" variant="ghost" id="new-map" onClick={() => void newMap()}><Plus />New map</Button>} />)}

        {!folder && <>
          <SecHead title="Notebooks" count={d.notebooks?.length} action={d.notebooks?.length ? undefined : <Button size="sm" variant="ghost" id="new-notebook" onClick={() => void newNotebook(open)}><Plus />New notebook</Button>} />
          {(d.notebooks ?? []).length > 0 && (
            <Grid>
              {d.notebooks!.map((n) => (
                <Item key={n.path} data={{ "data-notebook": n.path, ...(n.session ? { "data-open": "" } : {}) }} name={n.title} sub={notebookSub(n)} menu={notebookMenu(n)} onOpen={() => open({ kind: "notebook", path: n.path })}>
                  <NotebookThumb n={n} />
                </Item>
              ))}
              <button id="home-new-notebook" onClick={() => void newNotebook(open)} className="group min-w-0 text-left">
                <div className="flex aspect-[3/4] items-center justify-center rounded-md border-[1.5px] border-dashed border-stone-300 text-stone-500 transition-colors group-hover:border-accent group-hover:text-accent"><Plus className="size-6" /></div>
                <div className="mt-2.5 text-ui font-medium">New notebook</div>
                <div className="text-meta text-stone-500">Python</div>
              </button>
            </Grid>
          )}
        </>}

        {!folder && (d.collections ?? []).length > 0 && <>
          <SecHead title="Collections" count={d.collections!.length} />
          <Grid>
            {d.collections!.map((c) => (
              <Item key={c} data={{ "data-collection": c }} name={viewTitle(d, { kind: "collection", name: c })} sub="Collection" onOpen={() => open({ kind: "collection", name: c })}>
                <div className="flex h-full items-center justify-center bg-[#fffdf7] text-stone-500"><Library className="size-8" strokeWidth={1.3} /></div>
              </Item>
            ))}
          </Grid>
        </>}
      </div>
    </div>
  );
}

function SecHead({ title, count, action }: { title: React.ReactNode; count?: number; action?: React.ReactNode }) {
  return (
    <div className="mb-3.5 flex items-baseline gap-2.5">
      <h3 className="text-body font-semibold text-stone-900">{title}</h3>
      {count !== undefined && <span className="text-meta text-stone-500">{count}</span>}
      {action && <div className="ml-auto self-center">{action}</div>}
    </div>
  );
}
const Grid = ({ children }: { children: React.ReactNode }) => <div className="mb-11 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-start gap-x-6 gap-y-7">{children}</div>;

/** A card on Home: a thumbnail (cover, note page, folder, map), the name, a subline and the ⋯ menu. */
function Item({ name, sub, note, menu, onOpen, children, data, bare, dnd }: { name: string; sub: string; note?: string | null; menu?: MenuItem[]; onOpen: () => void; children: React.ReactNode; data?: Record<string, string>; bare?: boolean; dnd?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean } }) {
  return (
    <div className="group relative min-w-0" {...data} {...dnd}>
      <button className="block w-full text-left" onClick={onOpen} aria-label={name}>
        <div className={cn("relative aspect-[3/4] overflow-hidden transition-[transform,box-shadow] duration-150 group-hover:-translate-y-0.5", bare ? "" : "rounded-md bg-white shadow-[var(--sh-sm)] group-hover:shadow-[var(--sh)]")}>{children}</div>
        <div className="mt-2.5 truncate pr-7 text-ui font-medium text-stone-900">{name}</div>
        <div className="truncate pr-7 text-meta text-stone-500">{sub}</div>
        {note && <div className="mt-0.5 flex items-start gap-1 pr-2 text-meta leading-snug text-accent" data-guide-progress><Sparkles className="mt-[3px] size-3 shrink-0" /><span>{note}</span></div>}
      </button>
      {menu && (
        <Menu align="end" label={`${name}: more`} items={menu} trigger={
          <button aria-label="More" data-more className={cn("absolute -right-1 bottom-1.5 flex items-center justify-center rounded-md text-stone-500 hover:bg-stone-900/5 hover:text-stone-900 data-[state=open]:opacity-100",
            coarse ? "size-11 opacity-100" : "size-7 opacity-0 focus-visible:opacity-100 group-hover:opacity-100")}><Ellipsis className="size-4" /></button>
        } />
      )}
    </div>
  );
}

function Cover({ s, progress, className }: { s: SourceInfo; progress?: number; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (s.status !== "ready") return;
    let alive = true;
    coverFor(s).then((u) => { if (alive) setUrl(u); }).catch(() => {});
    return () => { alive = false; };
  }, [s]);
  return (
    <div className={cn("relative h-full w-full bg-stone-100", className)} data-cover-img={url ? "" : undefined}>
      {url ? <img src={url} alt="" className="block size-full object-cover" draggable={false} />
        : <div className="flex size-full items-center justify-center text-stone-500">{s.status === "processing" ? <Spinner className="size-5" /> : s.status === "error" ? <AlertCircle className="size-7 text-red-600" /> : <BookOpen className="size-8" strokeWidth={1.2} />}</div>}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(0,0,0,.08),rgba(255,255,255,.08)_3%,transparent_6%)]" />
      {!!progress && <div className="absolute inset-x-0 bottom-0 h-[3px] bg-black/10"><div className="h-full bg-accent" style={{ width: `${Math.max(4, progress)}%` }} /></div>}
    </div>
  );
}

function ContinueCard({ s, onOpen }: { s: SourceInfo; onOpen: () => void }) {
  const d = useProject();
  const lp = lastPage(d.project, s.id) ?? 1;
  const chats = useStore(chat, (c) => c.chats);
  useEffect(() => { if (!chats) void loadChats(); }, [chats]);
  const last = (chats ?? []).find((c) => c.source === s.id) ?? (chats ?? [])[0];
  const where = useMemo(() => {
    const toc = (s.toc ?? []).filter((t) => t.page != null && t.page <= lp);
    const ch = [...toc].reverse().find((t) => t.level === 1), sec = [...toc].reverse().find((t) => t.level > 1 && (!ch || t.page! >= ch.page!));
    return [ch?.title, sec?.title].filter(Boolean).join(" — ");
  }, [s.toc, lp]);
  const pct = s.pages ? Math.max(3, Math.round((lp / s.pages) * 100)) : 3;
  return (
    <div data-continue={s.id} onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}
      className={cn("mb-11 flex cursor-pointer items-center rounded-[18px] bg-white shadow-[var(--sh-sm)] transition-shadow hover:shadow-[var(--sh)]", coarse ? "gap-5 p-5" : "gap-7 p-[22px]")}>
      <div className="w-[108px] shrink-0 overflow-hidden rounded-[4px_6px_6px_4px] shadow-[var(--sh)]"><div className="aspect-[3/4]"><Cover s={s} /></div></div>
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 text-meta font-semibold text-accent">Continue reading</div>
        <h2 className="mb-1 truncate text-section font-semibold text-stone-900">{s.title}</h2>
        <div className="truncate text-ui text-stone-700">{where ? `${where} · ` : ""}p. {pageLabel(s.id, lp)}</div>
        <div className="my-3.5 h-1 max-w-[360px] overflow-hidden rounded bg-stone-200"><div className="h-full rounded bg-accent" style={{ width: `${pct}%` }} /></div>
        {last && <div className="flex items-center gap-1.5 truncate text-meta text-stone-500"><Sparkles className="size-3 shrink-0" />Last chat: “{last.title}”{last.updated ? ` · ${shortDate(Date.parse(last.updated))}` : ""}</div>}
      </div>
      <div className="flex shrink-0 flex-col items-stretch gap-2">
        <Button variant="accent" id="continue-btn" onClick={(e) => { e.stopPropagation(); onOpen(); }}>Continue<ArrowRight /></Button>
        {last && <Button variant="outline" id="resume-chat" onClick={(e) => { e.stopPropagation(); onOpen(); setChatOpen(true); void openChat(last.id); }}><Sparkles />Resume chat</Button>}
      </div>
    </div>
  );
}

/** The project's name as a menu: other projects, All projects, New project, Rename, Settings, Log out. */
export function ProjectMenu() {
  const d = useProject();
  const [projects, setProjects] = useState<{ id: string; title: string }[] | null>(null);
  useEffect(() => { api.projects().then(setProjects).catch(() => {}); }, [d.info]);
  const title = d.info?.title ?? d.project;
  const items = (): MenuItem[] => [
    { heading: "Projects" },
    ...(projects ?? []).map((p) => ({ label: p.title, checked: p.id === d.project, onSelect: () => { if (p.id !== d.project) go({ name: "project", project: p.id }); } })),
    { label: "All projects", icon: <LayoutGrid />, id: "all-projects", onSelect: () => go({ name: "projects" }) },
    { label: "New project…", icon: <Plus />, id: "new-project", onSelect: async () => { const t = await prompt({ title: "New project", placeholder: "Name, e.g. Python from the start", ok: "Create" }); if (t) { const p = await api.createProject(t); go({ name: "project", project: p.id }); } } },
    "-",
    { label: "Rename project…", icon: <Pencil />, id: "rename-project", onSelect: async () => { const t = await prompt({ title: "Rename project", value: title }); if (t && t !== title) { try { await renameProject(d.project, t); d.reloadInfo(); } catch (e) { toast(`Could not rename: ${(e as Error).message}`); } } } },
    { label: "Settings", icon: <Settings />, keys: "Mod+,", id: "settings", onSelect: () => openSettings() },
    { label: "Log out", icon: <LogOut />, id: "logout", onSelect: () => void logout() },
  ];
  return (
    <Menu label="Project" width={280} items={items} trigger={
      <button id="project-menu" className="-ml-1.5 flex min-w-0 items-center gap-2.5 rounded-[10px] py-1.5 pl-1.5 pr-2.5 hover:bg-stone-900/5">
        <span className="grid size-[34px] shrink-0 place-items-center rounded-[9px] bg-accent font-serif text-[15px] font-semibold text-white">{title.trim()[0]?.toUpperCase() ?? "?"}</span>
        <h1 className="truncate font-serif text-title font-semibold tracking-[-0.01em] text-stone-900">{title}</h1>
        <ChevronDown className="size-[18px] shrink-0 text-stone-500" />
      </button>
    } />
  );
}

export async function logout() {
  await api.logout().catch(() => {});
  if (shell && native.available) native.send("auth_required", { logout: true }); // the iPad app shows its own login
  else location.href = "/login";
}
/** Settings (⌘,). */
export function openSettings() { go("/settings"); }

function MapThumb({ i }: { i: number }) {
  const boxes = i % 2 === 0 ? [[10, 40], [70, 20], [130, 20], [70, 62], [130, 62]] : [[20, 20], [90, 20], [55, 55], [20, 90], [90, 90]];
  return (
    <svg width="100%" height="100%" viewBox="0 0 180 130" aria-hidden>
      {boxes.slice(1).map(([x, y], k) => <path key={k} d={`M${boxes[0][0] + 38} ${boxes[0][1] + 9} L${x} ${y + 9}`} stroke="#a8a29e" strokeWidth={1.2} fill="none" />)}
      {boxes.map(([x, y], k) => <rect key={k} x={x} y={y} width={38} height={18} rx={4} fill={k === 0 ? "var(--accent-soft)" : "#fff"} stroke={k === 0 ? "var(--accent)" : "#a8a29e"} strokeWidth={1.2} />)}
    </svg>
  );
}


/** Home's notebook card line: open now, or when it last ran / changed. */
function notebookSub(n: NotebookInfo) {
  if (n.session) return "Open";
  const t = n.outputs_updated ?? n.updated;
  return t ? `${n.outputs ? "Ran" : "Edited"} ${shortDate(Date.parse(t))}` : "Notebook";
}

function NotebookThumb({ n }: { n: NotebookInfo }) {
  return (
    <div className="flex h-full flex-col gap-1.5 bg-[#fbfcfd] p-3.5">
      <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-stone-500"><SquareCode className="size-3" />Notebook</span>
      <b className="font-serif text-ui font-semibold leading-tight text-stone-900">{n.title}</b>
      <div className="mt-1 space-y-1.5" aria-hidden>
        {[70, 45, 85, 55].map((w, i) => <div key={i} className={cn("h-2 rounded-sm", i % 2 ? "bg-stone-100" : "bg-accent-soft")} style={{ width: `${w}%` }} />)}
      </div>
    </div>
  );
}

/** Create a notebook (asks for its title) and open it. */
export async function newNotebook(open?: (v: View) => void) {
  const project = ws.get().project;
  if (!project) return;
  const title = await prompt({ title: "New notebook", placeholder: "Title, e.g. Graph basics", ok: "Create" });
  if (!title) return;
  try {
    const r = await nbApi.create(project, title);
    (open ?? ((v: View) => openInTab(v)))({ kind: "notebook", path: r.path });
  } catch (e) { toast(`Could not create the notebook: ${(e as Error).message}`); }
}
