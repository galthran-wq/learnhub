// Notebooks and background jobs (docs/spec/13-notebooks-contract.md). A notebook (notebooks/<slug>.py, marimo) opens
// as a tab with marimo's own editor from a live session in the sandbox, served by the notebook host (its own origin:
// the app mints a one-time link, `embed`). Jobs are the background work the tutor also sees (builds, headless runs):
// one store per project, kept fresh by the hub's `job` events; logs stream as `job_log`.
import { useCallback, useEffect, useRef, useState } from "react";
import { json, req } from "./api";
import { useFileChanges, useLive } from "./data";
import { live } from "./live";
import { createStore, useStore } from "./store";

export interface NbSession {
  session: string; project: string; notebook: string; path: string; url: string;
  state: "running" | "stopped"; reason: string | null; started: string; last_seen: string; idle_timeout_seconds: number; clients: number;
  conflicts: { path: string; at: string; kept: string; discarded_sha: string | null; message: string }[];
}
export interface NotebookInfo { notebook: string; path: string; title: string; sha: string; updated: string; outputs: boolean; outputs_updated?: string | null; session: NbSession | null }
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export interface Job {
  id: string; project: string; kind: string; title: string; status: JobStatus; chat_id: string | null; params: Record<string, unknown>;
  created: string; started: string | null; finished: string | null; cost_usd: number; cost_cap_usd: number | null;
  progress: string | null; result: { paths?: string[]; notebook?: string; link?: string; title?: string; ok?: boolean; summary?: string; [k: string]: unknown } | null;
  error: string | null; log_lines: number;
}
export interface LogLine { n: number; t: string; level: "info" | "error"; msg: string }
export interface Embed { url: string; origin: string; session: string; expires_in: number }

const P = (p: string) => `/api/p/${encodeURIComponent(p)}`;
const N = (p: string, slug: string) => `${P(p)}/notebooks/${encodeURIComponent(slug)}`;

export const nbApi = {
  async list(p: string) { return json<NotebookInfo[]>(await req("GET", `${P(p)}/notebooks`)); },
  async create(p: string, title: string) { return json<{ notebook: string; path: string; title: string }>(await req("POST", `${P(p)}/notebooks`, { json: { title } })); },
  /** Start the notebook's session (or join the running one) as this tab. */
  async start(p: string, slug: string, client: string) { return json<NbSession>(await req("POST", `${N(p, slug)}/session`, { json: { client } })); },
  /** null: no running session any more. */
  async heartbeat(p: string, slug: string, client: string) {
    const r = await req("POST", `${N(p, slug)}/session/heartbeat`, { json: { client }, allow: [404] });
    return r.ok ? json<NbSession>(r) : null;
  },
  /** The tab closed: the session stops unless another tab or device still has it open. */
  leave(p: string, slug: string, client: string) {
    // keepalive: also when the page is going away
    return fetch(`${N(p, slug)}/session?client=${encodeURIComponent(client)}`, { method: "DELETE", credentials: "same-origin", keepalive: true, headers: { "X-Device": "web" } }).catch(() => null);
  },
  /** A one-time link (60 s) to the editor on the notebook host. */
  async embed(p: string, slug: string) { return json<Embed>(await req("POST", `${N(p, slug)}/session/embed`)); },
  async run(p: string, slug: string) { return json<Job>(await req("POST", `${N(p, slug)}/run`)); },

  async jobs(p: string, limit = 50) { return json<Job[]>(await req("GET", `${P(p)}/jobs?limit=${limit}`)); },
  async job(p: string, id: string) { return json<Job>(await req("GET", `${P(p)}/jobs/${encodeURIComponent(id)}`)); },
  async log(p: string, id: string, q: { after?: number; tail?: number }) {
    const qs = q.after ? `after=${q.after}` : `tail=${q.tail ?? 200}`;
    return json<{ job_id: string; status: JobStatus; lines: LogLine[]; last: number }>(await req("GET", `${P(p)}/jobs/${encodeURIComponent(id)}/log?${qs}`));
  },
  async cancel(p: string, id: string) { return json<Job>(await req("POST", `${P(p)}/jobs/${encodeURIComponent(id)}/cancel`)); },
};

export { notebookPath, notebookSlug, notebookTitleFromPath } from "./nbpath";

/** The project's notebooks, kept fresh (files under notebooks/, sessions starting and ending). */
export function useNotebooks(project: string | undefined) {
  const [list, setList] = useState<NotebookInfo[] | null>(null);
  const load = useCallback(() => { if (project) nbApi.list(project).then(setList).catch(() => setList([])); }, [project]);
  useEffect(() => { setList(null); load(); }, [load]);
  useFileChanges(project, (p) => /^notebooks\/[^/]+\.py$/.test(p) || p.startsWith("notebooks/__marimo__/session/"), load, 300);
  useLive(project, "notebook_session", load);
  useLive(project, "_open", load);
  return list;
}

// ------------------------------------------------------------------------------------------------ jobs
interface JobsState { project: string | null; list: Job[] | null; open: boolean; focus: string | null }
export const jobs = createStore<JobsState>({ project: null, list: null, open: false, focus: null });
export const isLive = (j: Pick<Job, "status">) => j.status === "running" || j.status === "queued";
export const liveJobs = (s: JobsState) => (s.list ?? []).filter(isLive);

function upsert(j: Job) {
  if (!j?.id) return;
  jobs.set((s) => {
    if (s.project !== j.project) return s;
    const list = s.list ?? [];
    const i = list.findIndex((x) => x.id === j.id);
    const next = i >= 0 ? list.map((x) => (x.id === j.id ? j : x)) : [j, ...list];
    return { ...s, list: next.sort((a, b) => b.id.localeCompare(a.id)) };
  });
}
let unwatch: (() => void) | null = null;
/** Follow a project's jobs (the workspace calls this on entering the project). */
export function watchJobs(project: string) {
  if (jobs.get().project === project && unwatch) return;
  unwatch?.();
  jobs.set({ project, list: null, open: false, focus: null });
  const load = () => nbApi.jobs(project).then((list) => jobs.set((s) => (s.project === project ? { ...s, list } : s))).catch(() => jobs.set((s) => (s.project === project ? { ...s, list: s.list ?? [] } : s)));
  void load();
  const l = live(project);
  const offs = [l.on("job", (p: { job: Job }) => upsert(p.job)), l.on("_open", load)];
  unwatch = () => offs.forEach((f) => f());
}
export const openJobs = (focus: string | null = null) => jobs.set((s) => ({ ...s, open: true, focus: focus ?? s.focus }));
export const closeJobs = () => jobs.set((s) => ({ ...s, open: false }));
export const toggleJobs = () => jobs.set((s) => ({ ...s, open: !s.open }));
export const setJobFocus = (focus: string | null) => jobs.set((s) => ({ ...s, focus }));
export async function cancelJob(project: string, id: string) { upsert(await nbApi.cancel(project, id)); }

/** A job by id: from the store, fetched once when the store doesn't have it (an old one in a chat card). */
export function useJob(project: string | null, id: string | undefined): Job | null {
  const j = useStore(jobs, (s) => (id ? s.list?.find((x) => x.id === id) ?? null : null));
  const asked = useRef<string | null>(null);
  const listed = useStore(jobs, (s) => s.list !== null && s.project === project);
  useEffect(() => {
    if (!project || !id || j || !listed || asked.current === id) return;
    asked.current = id;
    nbApi.job(project, id).then(upsert).catch(() => {});
  }, [project, id, j, listed]);
  return j;
}

/** A job's log: the last 200 lines, then live `job_log` lines; a reconnect fills the gap. */
export function useJobLog(project: string | null, id: string | null) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const last = useRef(0);
  useEffect(() => {
    if (!project || !id) return;
    let alive = true;
    last.current = 0;
    setLines(null);
    const add = (ls: LogLine[]) => {
      const fresh = ls.filter((x) => x.n > last.current);
      if (!fresh.length) return;
      last.current = fresh[fresh.length - 1].n;
      setLines((cur) => [...(cur ?? []), ...fresh].slice(-2000));
    };
    const fetchLog = (after?: number) => nbApi.log(project, id, after ? { after } : { tail: 200 }).then((r) => { if (alive) { if (!after) setLines([]); add(r.lines); } }).catch(() => { if (alive) setLines((c) => c ?? []); });
    void fetchLog();
    const l = live(project);
    const offs = [
      l.on("job_log", (p: { job_id: string; line: LogLine }) => { if (p.job_id === id && p.line) add([p.line]); }),
      l.on("_open", () => void fetchLog(last.current || undefined)),
    ];
    return () => { alive = false; offs.forEach((f) => f()); };
  }, [project, id]);
  return lines;
}

/** Re-render every `ms` while `on` (elapsed times). */
export function useTick(on: boolean, ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => { if (!on) return; const t = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(t); }, [on, ms]);
}
/** "12 s", "3 min 05 s", "1 h 02 min": from start (or creation) to finish (or now). */
export function elapsed(j: Pick<Job, "created" | "started" | "finished">) {
  const a = Date.parse(j.started ?? j.created), b = j.finished ? Date.parse(j.finished) : Date.now();
  const s = Math.max(0, Math.round((b - a) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
}
export const money = (usd: number | null | undefined) => (usd == null ? "" : usd < 0.01 && usd > 0 ? "<$0.01" : `$${usd.toFixed(2)}`);
export const STATUS_LABEL: Record<JobStatus, string> = { queued: "Waiting", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };
