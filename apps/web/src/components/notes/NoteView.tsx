// A note (0017, contract §Notes): Markdown + frontmatter in notes/…/<slug>.md, edited in TipTap on a fixed
// 720 px column scaled to fit; the iPad's ink PNG is shown on top (view-only on the PC). Saves are versioned
// PUTs with If-Match; on 412 we reload and reapply a title-only edit, or show a small conflict notice.
// In the iPad shell with native note ink (`lhHost.noteInk`) the note is the whole document instead: a 720 px
// viewport that WebKit scales to fit, the column at the document origin and no PNG (the shell draws the ink).
import { pageLabel } from "@/lib/labels";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Folder as FolderIcon } from "lucide-react";
import { api, Conflict, fileUrl } from "@/lib/api";
import { useFile, useLive } from "@/lib/data";
import { isIpad, noteInkHost } from "@/lib/host";
import { lhSource } from "@/lib/lhlink";
import { native } from "@/lib/nativeBridge";
import { assetsDir, inkPaths, noteTitleFromPath, parseNote, serializeNote, type NoteDoc } from "@/lib/notes";
import { moveNote } from "@/lib/noteOps";
import { openTarget, openUrl } from "@/lib/open";
import { useProject } from "@/lib/project";
import { toast } from "@/lib/toast";
import { nowIso, slugify } from "@/lib/utils";
import { setTabView, type Pane } from "@/lib/workspace";
import { PaneBar } from "../PaneBar";
import { Empty, Spinner } from "../ui";
import { Gone } from "../Gone";
import { folderLabel, folderOf, MoveMenu } from "./Folders";
import { NoteEditor, type NoteEditorHandle } from "./NoteEditor";

export const COLUMN = 720;
/** Blank room the iPad keeps below the last text or ink, so there is always space to write (spike S8). */
export const WRITING_ROOM = 480;
const ABS = /^(?:[a-z]+:|\/)/i;

export function NoteView({ pane, project, path, bare }: { pane?: Pane; project: string; path: string; bare?: boolean }) {
  const d = useProject();
  const [doc, setDoc] = useState<NoteDoc | null>(null);
  const [missing, setMissing] = useState(false);
  const [conflict, setConflict] = useState<null | { text: string; sha: string }>(null);
  const [saving, setSaving] = useState<"idle" | "dirty" | "saving" | "error">("idle");
  const [zoom, setZoom] = useState(1);
  const [paneW, setPaneW] = useState(0);
  const sha = useRef<string | null>(null);
  const base = useRef<NoteDoc | null>(null); // the version our edits are based on
  const editor = useRef<NoteEditorHandle>(null);
  const titleRef = useRef("");
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const outer = useRef<HTMLDivElement>(null);
  const [editorKey, setEditorKey] = useState(0);
  const remoteNewer = useRef(false); // another device saved while we had unsaved (maybe empty) edits
  const latestMd = useRef<string | null>(null); // kept so a save after unmount still has the text
  const loadedMd = useRef<string | null>(null); // the editor's own serialization of what we loaded
  useEffect(() => { loadedMd.current = null; latestMd.current = null; const t = setTimeout(() => { loadedMd.current = editor.current?.getMarkdown().trim() ?? null; }, 0); return () => clearTimeout(t); }, [editorKey]);

  const dir = path.split("/").slice(0, -1).join("/");
  const resolveSrc = useCallback((src: string) => (ABS.test(src) ? src : fileUrl(project, `${dir}/${src}`)), [project, dir]);

  const load = useCallback(async () => {
    const r = await api.read(project, path).catch(() => null);
    if (!r) { setMissing(true); return; }
    const parsed = parseNote(r.text, noteTitleFromPath(path));
    sha.current = r.sha;
    remoteNewer.current = false;
    base.current = parsed;
    titleRef.current = parsed.meta.title;
    setDoc(parsed);
    setMissing(false);
    setEditorKey((k) => k + 1);
  }, [project, path]);
  useEffect(() => { void load(); }, [load]);

  // live: someone else changed this note; reload when we have nothing unsaved (otherwise the save will 412).
  // Our own saves echo back as file_changed, often before the PUT's response: wait for a save in flight, then
  // ignore any version we wrote ourselves, so saving never reloads (remounts) the editor under the caret.
  const inflight = useRef<Promise<unknown> | null>(null);
  const ownShas = useRef(new Set<string>());
  useLive(project, "file_changed", async (p: { path: string; sha: string | null }) => {
    if (p.path !== path) return;
    while (inflight.current) await inflight.current;
    if (p.sha === sha.current || (p.sha && ownShas.current.has(p.sha))) return;
    if (p.sha === null) { setMissing(true); return; }
    if (!dirty.current) void load();
    else remoteNewer.current = true; // handled by the pending save (no real change → reload; a change → 412)
  });

  const compose = useCallback((): string => {
    const cur = base.current!;
    const md = editor.current?.getMarkdown() ?? latestMd.current ?? cur.body;
    return serializeNote({ meta: { ...cur.meta, title: titleRef.current.trim() || cur.meta.title, updated: nowIso() }, body: md });
  }, []);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    // one save at a time: a second PUT with the old sha would 412 against our own first one (typing during a slow save)
    while (inflight.current) await inflight.current;
    if (!dirty.current || !base.current) return;
    dirty.current = false;
    // nothing really changed (e.g. the editor normalized the document on load): don't write
    const md = (editor.current?.getMarkdown() ?? latestMd.current ?? base.current.body).trim();
    if ((md === base.current.body.trim() || md === loadedMd.current) && (titleRef.current.trim() || base.current.meta.title) === base.current.meta.title) {
      setSaving("idle");
      if (remoteNewer.current) { remoteNewer.current = false; void load(); }
      return;
    }
    setSaving("saving");
    const text = compose();
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    inflight.current = gate;
    try {
      const r = await api.write(project, path, text, sha.current, "text/markdown");
      ownShas.current.add(r.sha);
      sha.current = r.sha;
      base.current = parseNote(text, base.current.meta.title);
      loadedMd.current = md;
      setSaving(dirty.current ? "dirty" : "idle");
    } catch (e) {
      if (e instanceof Conflict && e.current !== null) {
        const theirs = parseNote(e.current, base.current.meta.title);
        const mineBody = editor.current?.getMarkdown() ?? "";
        // only the title changed here: reapply it on top of their version
        if (mineBody.trim() === base.current.body.trim()) {
          base.current = theirs;
          sha.current = e.sha;
          editor.current?.setMarkdown(theirs.body);
          dirty.current = titleRef.current !== theirs.meta.title;
          if (dirty.current) return save();
          setSaving("idle");
          return;
        }
        setConflict({ text: e.current, sha: e.sha! });
        setSaving("error");
      } else if (e instanceof Conflict) { setMissing(true); }
      else { dirty.current = true; setSaving("error"); timer.current = setTimeout(() => void save(), 4000); }
    } finally {
      if (inflight.current === gate) inflight.current = null;
      release();
    }
  }, [compose, project, path]);

  const changed = useCallback(() => {
    if (editor.current) latestMd.current = editor.current.getMarkdown();
    dirty.current = true;
    setSaving("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 700);
  }, [save]);

  // flush on leave
  useEffect(() => {
    const flush = () => { if (dirty.current) void save(); };
    addEventListener("pagehide", flush);
    return () => { removeEventListener("pagehide", flush); flush(); };
  }, [save]);

  const uploadImage = useCallback(async (file: File) => {
    const ext = (file.name.split(".").pop() || file.type.split("/")[1] || "png").toLowerCase().replace(/[^a-z0-9]/g, "");
    const name = `${slugify(file.name.replace(/\.[^.]+$/, ""), "image")}-${Date.now().toString(36)}.${ext}`;
    const rel = `${assetsDir(path).split("/").pop()}/${name}`;
    try { await api.write(project, `${dir}/${rel}`, file, null, file.type || "application/octet-stream"); }
    catch (e) { toast(`Could not upload the image: ${(e as Error).message}`); throw e; }
    return rel;
  }, [project, path, dir]);

  const openLink = useCallback((href: string) => openUrl(href, pane?.id), [pane?.id]);

  // the 720 px column, scaled to fit the pane (never above 1.25)
  useLayoutEffect(() => {
    const el = outer.current;
    if (!el || noteInkHost) return;
    const ro = new ResizeObserver(() => { const w = el.clientWidth; if (w > 0) { setPaneW(w); setZoom(Math.min(1.25, (w - (w > COLUMN + 48 ? 48 : 0)) / COLUMN)); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // iPad: insert a quote from the native reader at the cursor
  useEffect(() => {
    if (!isIpad) return;
    return native.on("insert_quote", (q) => { editor.current?.insertQuote({ page: q.page, quote: q.quote, href: lhSource(q.source, q.page, q.quote) }); return { ok: true }; });
  }, []);

  // iPad with native ink: the note is the document (720 px viewport, column at the origin); tell the shell which
  // note is on screen so it can put its ink layer over it, and grow the note to hold the shell's ink.
  const [inkExtent, setInkExtent] = useState(0);
  useNoteInkHost();
  useEffect(() => {
    if (!noteInkHost) return;
    return native.on("ink_extent", (p) => { setInkExtent(Math.max(0, Number(p?.h) || 0)); return { ok: true }; });
  }, []);
  useEffect(() => {
    if (!noteInkHost || !doc) return;
    native.send("note_view", { path, column: COLUMN });
  }, [path, doc === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const ink = useInk(project, noteInkHost ? null : path);
  // narrower than the column: the text reflows at its normal size, unless the note has ink (which needs the fixed
  // 720 px column, scaled, to stay over its words)
  const reflow = !noteInkHost && !ink && paneW > 0 && paneW < COLUMN + 48;
  const anchor = doc?.meta.anchor;
  const anchorSource = anchor ? d.sources?.find((s) => s.id === anchor.source) : undefined;
  const folder = folderOf(path);

  const meta = doc && (
    <div className="mb-6 mt-1 flex h-7 items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-ui text-stone-500" data-note-meta>
      {!isIpad && (
        <MoveMenu folders={d.folders} current={folder} align="start" onMove={async (f) => {
          await save();
          try { const np = await moveNote(project, path, f, d.notePaths); if (pane) setTabView(pane.id, { kind: "note", path: np }); toast(`Moved to ${folderLabel(f)}`); }
          catch (e) { toast(`Could not move: ${(e as Error).message}`); }
        }} trigger={<button id="note-folder" className="flex items-center gap-1 rounded px-1 hover:bg-stone-100 hover:text-stone-800"><FolderIcon className="size-3.5" />{folderLabel(folder)}</button>} />
      )}
      {!isIpad && <span className="text-stone-500">·</span>}
      {anchor
        ? <button id="note-anchor" onClick={() => openTarget({ kind: "source", source: anchor.source, page: anchor.page, quote: anchor.quote }, pane?.id)} className="flex min-w-0 items-center gap-1 truncate rounded px-1 text-accent hover:bg-stone-100">
            <BookOpen className="size-3.5" />Pinned to p. {pageLabel(anchor.source, anchor.page)}{anchorSource ? ` in ${anchorSource.title}` : ""}
          </button>
        : <span>Not pinned to a passage</span>}
      {/* fixed width, always present: the state changing never reflows the meta line or moves the text below */}
      <span className="ml-auto w-32 shrink-0 select-none whitespace-nowrap text-right text-meta text-stone-500" data-save-state={saving} aria-live="polite">
        <span className={saving === "idle" ? "opacity-0 transition-opacity delay-1000 duration-700" : "opacity-100"}>
          {saving === "saving" ? "Saving…" : saving === "dirty" ? "Edited" : saving === "error" ? (conflict ? "" : "Not saved, retrying") : "Saved"}
        </span>
      </span>
    </div>
  );

  const body = missing ? (pane ? <Gone pane={pane} name={titleRef.current || undefined} /> : <Empty>This note no longer exists.</Empty>) : !doc ? <Empty><Spinner /></Empty> : (
    <div ref={outer} className={noteInkHost ? "bg-white" : "min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-white"} id="note-view" data-note={path} data-ink-host={noteInkHost ? "" : undefined}>
      {/* a zero-height holder: the notice never pushes the column (and so the ink) down */}
      {conflict && (
        <div className={noteInkHost ? "fixed inset-x-0 top-0 z-20" : "sticky top-0 z-20 h-0 overflow-visible"}>
        <div className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-ui text-amber-900" id="note-conflict">
          This note was changed elsewhere while you were editing.
          <div className="flex-1" />
          <button className="font-medium hover:underline" id="conflict-theirs" onClick={() => { setConflict(null); dirty.current = false; setSaving("idle"); void load(); }}>Load their version</button>
          <button className="font-medium hover:underline" id="conflict-mine" onClick={() => { sha.current = conflict.sha; setConflict(null); dirty.current = true; void save(); }}>Keep mine</button>
        </div>
        </div>
      )}
      <div style={noteInkHost ? undefined : reflow ? { width: "100%" } : { width: COLUMN * zoom, margin: "0 auto" }}>
        <article id="note" data-note-column data-reflow={reflow ? "" : undefined} style={noteInkHost ? { minHeight: inkExtent + WRITING_ROOM } : reflow ? { width: "100%", padding: "28px 20px 120px" } : { zoom, minHeight: ink ? ink.h + 160 : undefined }}>
          <input id="note-title" defaultValue={doc.meta.title} key={`t${editorKey}`} aria-label="Title" readOnly={false}
            onChange={(e) => { titleRef.current = e.target.value; changed(); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); editor.current?.editor?.commands.focus("start"); } }}
            className="w-full bg-transparent text-title font-semibold leading-[36px] tracking-tight text-stone-900 outline-none" />
          {meta}
          <NoteEditor key={editorKey} ref={editor} markdown={doc.body} onChange={changed} resolveSrc={resolveSrc} openLink={openLink} uploadImage={uploadImage} />
          {ink && <img id="note-ink" src={ink.url} alt="" draggable={false} className="pointer-events-none absolute left-0 top-0 z-10 select-none" style={{ width: ink.w, height: ink.h }} />}
        </article>
      </div>
    </div>
  );

  if (noteInkHost) return body;
  if (bare || !pane) return <div className="flex h-full min-h-0 flex-col">{body}</div>;
  return <div className="flex min-h-0 flex-1 flex-col"><PaneBar pane={pane} />{body}</div>;
}

/** The note's ink layer from the iPad: <slug>.ink.png + .ink.json ({w, h, scale} or S1's {size: {w, h}}). */
function useInk(project: string, path: string | null) {
  const p = useMemo(() => (path ? inkPaths(path) : null), [path]);
  const { file: json } = useFile(project, p?.json ?? null);
  return useMemo(() => {
    if (!json) return null;
    try {
      const j = JSON.parse(json.text);
      const w = Number(j.w ?? j.size?.w), h = Number(j.h ?? j.size?.h);
      if (!(w > 0 && h > 0)) return null;
      return { url: fileUrl(project, p!.png, json.sha), w, h };
    } catch { return null; }
  }, [json, project, p]);
}

/** Ink mode only: a 720 px viewport (WebKit scales it to the pane's width; pinch zooms) and document scrolling
 *  (html.note-ink-host). Restored when the note closes, and the shell is told no note is on screen. */
function useNoteInkHost() {
  useEffect(() => {
    if (!noteInkHost) return;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const prev = meta?.getAttribute("content") ?? null;
    meta?.setAttribute("content", `width=${COLUMN}, maximum-scale=6`);
    document.documentElement.classList.add("note-ink-host");
    return () => {
      if (meta && prev !== null) meta.setAttribute("content", prev);
      document.documentElement.classList.remove("note-ink-host");
      native.send("note_view", { path: null });
    };
  }, []);
}
