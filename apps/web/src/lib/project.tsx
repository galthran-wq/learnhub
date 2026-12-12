// Project-wide lists (sources, notes, maps, collections), loaded once per project and kept fresh live.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type Project, type SourceInfo } from "./api";
import { useSources, useTree } from "./data";
import { useNotes, type NoteEntry } from "./notes";
import { mapTitleFromPath } from "./maps";
import { notebookTitleFromPath, useNotebooks, type NotebookInfo } from "./notebooks";
import type { View } from "./workspace";

export interface ProjectData {
  project: string;
  /** The project's id and title; undefined while loading, null when there is no such project. */
  info: Project | null | undefined;
  reloadInfo: () => void;
  sources: SourceInfo[] | null;
  notes: NoteEntry[] | null;
  folders: string[];
  notePaths: Set<string>;
  maps: string[] | null; // maps/…/*.excalidraw
  mapFolders: string[];
  collections: string[] | null; // names
  notebooks: NotebookInfo[] | null; // notebooks/*.py, with their live sessions
  /** Map titles from each map's `lh.title` (by path); missing ones fall back to the file name. */
  mapTitles: Map<string, string>;
  reloadSources: () => void;
}

const mapTitleCache = new Map<string, string | null>(); // project:path:sha -> title

const Ctx = createContext<ProjectData | null>(null);

export function ProjectProvider({ project, children }: { project: string; children: ReactNode }) {
  const { sources, reload } = useSources(project);
  const [info, setInfo] = useState<Project | null | undefined>(undefined);
  const reloadInfo = useCallback(() => { api.projects().then((ps) => setInfo(ps.find((p) => p.id === project) ?? null)).catch(() => {}); }, [project]);
  useEffect(() => { setInfo(undefined); reloadInfo(); }, [reloadInfo]);
  const { notes, folders, paths } = useNotes(project);
  const { entries: mapEntries } = useTree(project, "maps/");
  const { entries: colEntries } = useTree(project, "collections/");
  const maps = useMemo(() => mapEntries?.filter((e) => e.path.endsWith(".excalidraw")).map((e) => e.path) ?? null, [mapEntries]);
  const mapFolders = useMemo(() => {
    const s = new Set<string>();
    for (const e of mapEntries ?? []) { const parts = e.path.split("/").slice(1, -1); for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join("/")); }
    return [...s].sort();
  }, [mapEntries]);
  const [mapTitles, setMapTitles] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    const list = (mapEntries ?? []).filter((e) => e.path.endsWith(".excalidraw"));
    void Promise.all(list.map(async (e) => {
      const k = `${project}:${e.path}:${e.sha}`;
      if (!mapTitleCache.has(k)) {
        const r = await api.read(project, e.path).catch(() => null);
        let t: string | null = null;
        try { t = r ? (JSON.parse(r.text)?.lh?.title ?? null) : null; } catch { /* not json */ }
        mapTitleCache.set(k, typeof t === "string" && t.trim() ? t.trim() : null);
      }
      return [e.path, mapTitleCache.get(k)] as const;
    })).then((pairs) => { if (!cancelled) setMapTitles(new Map(pairs.filter((x): x is readonly [string, string] => !!x[1]))); });
    return () => { cancelled = true; };
  }, [project, mapEntries]);
  const collections = useMemo(() => colEntries?.filter((e) => e.path.endsWith(".jsonl")).map((e) => e.path.slice("collections/".length, -".jsonl".length)) ?? null, [colEntries]);
  const notebooks = useNotebooks(project);
  const value = useMemo(() => ({ project, info, reloadInfo, sources, notes, folders, notePaths: paths, maps, mapFolders, collections, notebooks, mapTitles, reloadSources: reload }), [project, info, reloadInfo, sources, notes, folders, paths, maps, mapFolders, collections, notebooks, mapTitles, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useProject(): ProjectData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useProject outside ProjectProvider");
  return v;
}

export function viewTitle(d: ProjectData, v: View): string {
  switch (v.kind) {
    case "home": return "Home";
    case "source": return d.sources?.find((s) => s.id === v.source)?.title ?? v.source;
    case "note": return d.notes?.find((n) => n.path === v.path)?.meta.title ?? v.path.split("/").pop()!.replace(/\.md$/, "");
    case "map": return d.mapTitles.get(v.path) ?? mapTitleFromPath(v.path);
    case "notebook": return d.notebooks?.find((n) => n.path === v.path)?.title ?? notebookTitleFromPath(v.path);
    case "collection": return v.name.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  }
}
