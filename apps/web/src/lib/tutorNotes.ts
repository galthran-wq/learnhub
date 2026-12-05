// The tutor's own notes (decision 0024), shown on Home as "Tutor notes" and opened in the note editor like any note:
// PROJECT.md (the project goal), plans/<source>.md (study plans), guides/<source>.md (book guides) and memory/
// (MEMORY.md, the index, and one file per memory). Edits are plain file edits; the tutor reads the edited version.
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { useTree } from "./data";
import { excerpt, noteTitleFromPath, parseNote } from "./notes";

export type TutorNoteKind = "project" | "plan" | "guide" | "memory-index" | "memory";
export interface TutorNote { path: string; kind: TutorNoteKind; title: string; sub: string; excerpt: string; source?: string; type?: string }

const cache = new Map<string, TutorNote | null>(); // project:path:sha

function kindOf(path: string): TutorNoteKind | null {
  if (path === "PROJECT.md") return "project";
  if (/^plans\/[^/]+\.md$/.test(path)) return "plan";
  if (/^guides\/[^/]+\.md$/.test(path)) return "guide";
  if (path === "memory/MEMORY.md") return "memory-index";
  if (/^memory\/[^/]+\.md$/.test(path) && !path.startsWith("memory/legacy-")) return "memory";
  return null;
}

function describe(path: string, kind: TutorNoteKind, text: string): TutorNote {
  const d = parseNote(text, noteTitleFromPath(path));
  const m = d.meta as Record<string, unknown>;
  const str = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : undefined);
  const h1 = /^#\s+(.+)$/m.exec(d.body)?.[1]?.trim();
  if (kind === "project") return { path, kind, title: "Project goal", sub: "PROJECT.md", excerpt: excerpt(d.body.replace(/^#\s+.+$/m, "")) };
  if (kind === "memory-index") return { path, kind, title: "Memory", sub: "Index", excerpt: excerpt(d.body.replace(/^#\s+.+$/m, "")) };
  if (kind === "memory") {
    const name = str("title") && str("title") !== noteTitleFromPath(path) ? str("title")! : noteTitleFromPath(path);
    return { path, kind, title: name, sub: str("type") ?? "memory", excerpt: str("description") ?? excerpt(d.body), type: str("type") };
  }
  const source = str("source");
  const title = str("title") ?? h1 ?? noteTitleFromPath(path);
  const sub = kind === "plan" ? "Study plan" : str("status") === "partial" ? "Book guide (partial)" : "Book guide";
  return { path, kind, title, sub, excerpt: excerpt(d.body.replace(/^#\s+.+$/m, "")), source };
}

/** The tutor's notes of a project, kept fresh live. `memories` are the files behind the memory index. */
export function useTutorNotes(project: string | undefined) {
  const { entries: plans } = useTree(project, "plans/");
  const { entries: guides } = useTree(project, "guides/");
  const { entries: mem } = useTree(project, "memory/");
  const { entries: root } = useTree(project, "PROJECT.md");
  const all = useMemo(() => [...(root ?? []), ...(plans ?? []), ...(guides ?? []), ...(mem ?? [])].filter((e) => kindOf(e.path)), [root, plans, guides, mem]);
  const [notes, setNotes] = useState<TutorNote[] | null>(null);
  useEffect(() => {
    if (!project) return;
    let alive = true;
    void Promise.all(all.map(async (e) => {
      const k = `${project}:${e.path}:${e.sha}`;
      if (!cache.has(k)) {
        const r = await api.read(project, e.path).catch(() => null);
        cache.set(k, r ? describe(e.path, kindOf(e.path)!, r.text) : null);
      }
      return cache.get(k) ?? null;
    })).then((list) => { if (alive) setNotes(list.filter((x): x is TutorNote => !!x)); });
    return () => { alive = false; };
  }, [project, all]);
  return useMemo(() => {
    const order: TutorNoteKind[] = ["project", "plan", "guide", "memory-index"];
    const top = (notes ?? []).filter((n) => n.kind !== "memory").sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.title.localeCompare(b.title));
    const memories = (notes ?? []).filter((n) => n.kind === "memory").sort((a, b) => (a.type ?? "").localeCompare(b.type ?? "") || a.title.localeCompare(b.title));
    // a new project's empty PROJECT.md and empty memory index alone don't make a section
    const visible = memories.length > 0 || top.some((n) => n.kind === "plan" || n.kind === "guide" || (n.kind === "project" && !!n.excerpt));
    return { loading: notes === null, top, memories, visible };
  }, [notes]);
}
