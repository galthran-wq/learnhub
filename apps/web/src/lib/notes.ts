// Notes (contract §Notes, 0017): notes/<folder…>/<slug>.md, Markdown with YAML frontmatter
// {title, created, updated, author: you|ai, anchor?: {source, page, quote, prefix?, suffix?}}.
import { useEffect, useMemo, useState } from "react";
import YAML from "yaml";
import { api } from "./api";
import { useTree } from "./data";
import { clean, nowIso, slugify } from "./utils";

export interface NoteAnchor { source: string; page: number; quote?: string; prefix?: string; suffix?: string }
export interface NoteMeta { title: string; created?: string; updated?: string; author?: "you" | "ai"; anchor?: NoteAnchor; [k: string]: unknown }
export interface NoteDoc { meta: NoteMeta; body: string }

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function parseNote(text: string, fallbackTitle = "Untitled"): NoteDoc {
  const m = FM.exec(text);
  let meta: NoteMeta = { title: fallbackTitle };
  let body = text;
  if (m) {
    try { const y = YAML.parse(m[1]); if (y && typeof y === "object") meta = { ...meta, ...(y as object) } as NoteMeta; } catch { /* keep defaults */ }
    body = text.slice(m[0].length);
  }
  if (typeof meta.title !== "string" || !meta.title.trim()) meta.title = fallbackTitle;
  if (meta.anchor && (typeof meta.anchor !== "object" || !meta.anchor.source)) delete meta.anchor;
  if (meta.anchor) meta.anchor = { ...meta.anchor, page: Number(meta.anchor.page) || 1 };
  return { meta, body };
}

const ORDER = ["title", "created", "updated", "author", "anchor"];
export function serializeNote(doc: NoteDoc): string {
  const keys = [...ORDER.filter((k) => doc.meta[k] !== undefined), ...Object.keys(doc.meta).filter((k) => !ORDER.includes(k) && doc.meta[k] !== undefined)];
  const meta: Record<string, unknown> = {};
  for (const k of keys) meta[k] = doc.meta[k];
  if (meta.anchor) {
    const a = meta.anchor as NoteAnchor;
    meta.anchor = Object.fromEntries(Object.entries({ source: a.source, page: a.page, quote: a.quote, prefix: a.prefix, suffix: a.suffix }).filter(([, v]) => v !== undefined && v !== ""));
  }
  const y = YAML.stringify(meta, { lineWidth: 0 }).trimEnd();
  const body = doc.body.replace(/^\n+/, "").replace(/\s+$/, "");
  return `---\n${y}\n---\n\n${body}\n`;
}

export const noteTitleFromPath = (path: string) => path.split("/").pop()!.replace(/\.md$/, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
export const noteFolder = (path: string) => path.split("/").slice(1, -1).join("/"); // "" = top level
export const noteSlug = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");
export const assetsDir = (path: string) => path.replace(/\.md$/, ".assets");
export const inkPaths = (path: string) => { const b = path.replace(/\.md$/, ""); return { png: `${b}.ink.png`, json: `${b}.ink.json` }; };

/** A free path for a new note in a folder ("" = notes/). */
export function newNotePath(existing: Set<string>, folder: string, title: string) {
  const base = `notes/${folder ? folder.replace(/^\/|\/$/g, "") + "/" : ""}${slugify(title)}`;
  let p = `${base}.md`;
  for (let i = 2; existing.has(p); i++) p = `${base}-${i}.md`;
  return p;
}

export function newNoteText(title: string, opts: { anchor?: NoteAnchor; body?: string; author?: "you" | "ai" } = {}) {
  const t = nowIso();
  return serializeNote({ meta: { title, created: t, updated: t, author: opts.author ?? "you", ...(opts.anchor ? { anchor: opts.anchor } : {}) }, body: opts.body ?? "" });
}

/** The first line of a note for a margin card: its first own paragraph, else the quote. */
export function excerpt(body: string) {
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  const own = lines.find((l) => !l.startsWith(">") && !l.startsWith("#") && !l.startsWith("$$") && !l.startsWith("![") && !l.startsWith("```"));
  const s = own ?? lines[0] ?? "";
  return clean(s.replace(/^>\s?/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, ""));
}

export interface NoteEntry { path: string; sha: string; meta: NoteMeta; excerpt: string }
const metaCache = new Map<string, NoteEntry>(); // key: project + sha

/** All notes of a project with their frontmatter (cached by blob sha; refreshed live). */
export function useNotes(project: string | undefined) {
  const { entries } = useTree(project, "notes/");
  const [notes, setNotes] = useState<NoteEntry[] | null>(null);
  const mds = useMemo(() => entries?.filter((e) => e.path.endsWith(".md")) ?? null, [entries]);
  useEffect(() => {
    if (!project || !mds) return;
    let cancelled = false;
    (async () => {
      const out = await Promise.all(mds.map(async (e) => {
        const k = `${project}:${e.path}:${e.sha}`;
        const hit = metaCache.get(k);
        if (hit) return hit;
        const r = await api.read(project, e.path).catch(() => null);
        if (!r) return null;
        const d = parseNote(r.text, noteTitleFromPath(e.path));
        const entry = { path: e.path, sha: e.sha, meta: d.meta, excerpt: excerpt(d.body) };
        metaCache.set(k, entry);
        return entry;
      }));
      if (!cancelled) setNotes(out.filter(Boolean) as NoteEntry[]);
    })();
    return () => { cancelled = true; };
  }, [project, mds]);
  // folders: directories under notes/ (empty folders hold a .keep file)
  const folders = useMemo(() => {
    const s = new Set<string>();
    for (const e of entries ?? []) {
      const parts = e.path.split("/").slice(1, -1);
      for (let i = 1; i <= parts.length; i++) if (!parts[i - 1].endsWith(".assets")) s.add(parts.slice(0, i).join("/")); else break;
    }
    return [...s].sort();
  }, [entries]);
  return { notes, folders, paths: useMemo(() => new Set(mds?.map((e) => e.path) ?? []), [mds]) };
}
