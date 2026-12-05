// Data hooks over the file API, kept fresh by the live channel (file_changed, source_status).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type GuideStatus, type RecordOp, type SourceInfo, type TreeEntry } from "./api";
import { live } from "./live";

export function useLive(project: string | undefined, type: string, fn: (payload: any) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!project) return;
    return live(project).on(type, (p) => ref.current(p));
  }, [project, type]);
}

/** Calls fn (debounced) when a file under one of the prefixes changes. */
export function useFileChanges(project: string | undefined, match: (path: string) => boolean, fn: (paths: string[]) => void, delay = 150) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const paths = useRef<string[]>([]);
  const m = useRef(match); m.current = match;
  const f = useRef(fn); f.current = fn;
  useLive(project, "file_changed", (p: { path: string }) => {
    if (!m.current(p.path)) return;
    paths.current.push(p.path);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { const ps = paths.current; paths.current = []; f.current(ps); }, delay);
  });
  useEffect(() => () => clearTimeout(timer.current), []);
}

export function useTree(project: string | undefined, prefix: string) {
  const [entries, setEntries] = useState<TreeEntry[] | null>(null);
  const load = useCallback(() => {
    if (!project) return;
    api.tree(project, prefix).then(setEntries).catch(() => setEntries([]));
  }, [project, prefix]);
  useEffect(() => { setEntries(null); load(); }, [load]);
  useFileChanges(project, (p) => p.startsWith(prefix), load, 250);
  useLive(project, "_open", load); // reconnected: catch up
  return { entries, reload: load };
}

export function useSources(project: string | undefined) {
  const [sources, setSources] = useState<SourceInfo[] | null>(null);
  const load = useCallback(() => { if (project) api.sources(project).then(setSources).catch(() => setSources([])); }, [project]);
  useEffect(() => { setSources(null); load(); }, [load]);
  useLive(project, "source_status", load);
  // the book guide's progress (decision 0024): patch the card's status in place
  useLive(project, "guide_progress", (g: { source: string } & GuideStatus) => {
    const { source, ...guide } = g;
    setSources((ss) => ss?.map((s) => (s.id === source ? { ...s, guide } : s)) ?? ss);
  });
  useFileChanges(project, (p) => /^sources\/[^/]+\/source\.json$/.test(p), load);
  return { sources, reload: load };
}

const sourceCache = new Map<string, Promise<SourceInfo>>();
export function useSource(project: string, id: string) {
  const [source, setSource] = useState<SourceInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback((fresh = false) => {
    const k = `${project}/${id}`;
    if (fresh || !sourceCache.has(k)) sourceCache.set(k, api.source(project, id));
    const p = sourceCache.get(k)!;
    p.then((s) => { setSource(s); setError(null); if (s.status === "processing") sourceCache.delete(k); })
      .catch((e) => { sourceCache.delete(k); setError(String(e.message || e)); });
  }, [project, id]);
  useEffect(() => { setSource(null); load(); }, [load]);
  useLive(project, "source_status", (p: { id: string }) => { if (p.id === id) load(true); });
  return { source, error };
}

// ------------------------------------------------------------------------------------------------ records (JSONL)
export function parseJsonl<T>(text: string | null | undefined): T[] {
  if (!text) return [];
  const out: T[] = [];
  for (const line of text.split("\n")) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* skip a bad line */ } }
  return out;
}
export function applyOps<T extends { id: string }>(list: T[], ops: RecordOp[]): T[] {
  let out = list;
  for (const o of ops) {
    if (o.op === "delete") out = out.filter((r) => r.id !== o.id);
    else if (o.op === "add") {
      const rec = { ...(o.record ?? {}), id: o.id } as unknown as T;
      out = out.some((r) => r.id === o.id) ? out.map((r) => (r.id === o.id ? rec : r)) : [...out, rec];
    } else if (o.op === "update") out = out.map((r) => (r.id === o.id ? { ...r, ...(o.record ?? {}), id: o.id } : r));
  }
  return out;
}

/** Records of annotations/<x>.jsonl or collections/<x>.jsonl, optimistic writes via record ops. */
export function useRecords<T extends { id: string }>(project: string | undefined, file: string | null) {
  const [records, setRecords] = useState<T[] | null>(null);
  const load = useCallback(() => {
    if (!project || !file) return;
    api.read(project, file).then((r) => setRecords(parseJsonl<T>(r?.text))).catch(() => setRecords([]));
  }, [project, file]);
  useEffect(() => { setRecords(null); load(); }, [load]);
  useLive(project, "file_changed", (p: { path: string; ops?: RecordOp[] }) => {
    if (p.path !== file) return;
    if (p.ops?.length) setRecords((cur) => applyOps(cur ?? [], p.ops!));
    else load();
  });
  useLive(project, "_open", load);
  const apply = useCallback(async (ops: RecordOp[]) => {
    if (!project || !file) return;
    setRecords((cur) => applyOps(cur ?? [], ops));
    try { await api.records(project, file, ops); } catch (e) { load(); throw e; }
  }, [project, file, load]);
  return { records, apply, reload: load };
}

/** A whole small file (text + version), kept fresh. */
export function useFile(project: string | undefined, path: string | null) {
  const [file, setFile] = useState<{ text: string; sha: string } | null | undefined>(undefined);
  const load = useCallback(() => {
    if (!project || !path) return;
    api.read(project, path).then(setFile).catch(() => setFile(null));
  }, [project, path]);
  useEffect(() => { setFile(undefined); load(); }, [load]);
  useFileChanges(project, (p) => p === path, load, 50);
  return { file, setFile, reload: load };
}
