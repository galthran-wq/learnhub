// Project-wide lists (sources, notes, maps, collections), loaded once per project and kept fresh live.
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { SourceInfo } from "./api";
import { useSources, useTree } from "./data";
import { useNotes, type NoteEntry } from "./notes";
import { mapTitleFromPath } from "./maps";
import type { View } from "./workspace";

export interface ProjectData {
  project: string;
  sources: SourceInfo[] | null;
  notes: NoteEntry[] | null;
  folders: string[];
  notePaths: Set<string>;
  maps: string[] | null; // maps/…/*.excalidraw
  mapFolders: string[];
  collections: string[] | null; // names
  reloadSources: () => void;
}

const Ctx = createContext<ProjectData | null>(null);

export function ProjectProvider({ project, children }: { project: string; children: ReactNode }) {
  const { sources, reload } = useSources(project);
  const { notes, folders, paths } = useNotes(project);
  const { entries: mapEntries } = useTree(project, "maps/");
  const { entries: colEntries } = useTree(project, "collections/");
  const maps = useMemo(() => mapEntries?.filter((e) => e.path.endsWith(".excalidraw")).map((e) => e.path) ?? null, [mapEntries]);
  const mapFolders = useMemo(() => {
    const s = new Set<string>();
    for (const e of mapEntries ?? []) { const parts = e.path.split("/").slice(1, -1); for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join("/")); }
    return [...s].sort();
  }, [mapEntries]);
  const collections = useMemo(() => colEntries?.filter((e) => e.path.endsWith(".jsonl")).map((e) => e.path.slice("collections/".length, -".jsonl".length)) ?? null, [colEntries]);
  const value = useMemo(() => ({ project, sources, notes, folders, notePaths: paths, maps, mapFolders, collections, reloadSources: reload }), [project, sources, notes, folders, paths, maps, mapFolders, collections, reload]);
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
    case "map": return mapTitleFromPath(v.path);
    case "collection": return v.name.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  }
}
