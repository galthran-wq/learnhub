// The jobs panel (spec 13): the project's background jobs, the same ones the tutor sees (notebook builds, headless
// runs): running and recent, each with its status, progress, elapsed time and cost; a job opens to its live log and
// can be cancelled. Opened from ⌘K ("Jobs") or the indicator in the tab bar while something runs; Esc closes it.
import { useEffect, useRef } from "react";
import { Ban, Check, ChevronRight, CircleAlert, Clock, X } from "lucide-react";
import { openTarget } from "@/lib/open";
import { cancelJob, closeJobs, elapsed, isLive, jobs, money, notebookPath, setJobFocus, STATUS_LABEL, useJobLog, useTick, type Job } from "@/lib/notebooks";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { coarse } from "@/lib/host";
import { cn } from "@/lib/utils";
import { Button, Spinner } from "./ui";

export function JobIcon({ status, className }: { status: Job["status"]; className?: string }) {
  const c = cn("size-3.5 shrink-0", className);
  if (status === "running") return <Spinner className={cn("size-3.5", className)} />;
  if (status === "queued") return <Clock className={cn(c, "text-stone-500")} />;
  if (status === "done") return <Check className={cn(c, "text-emerald-600")} />;
  if (status === "failed") return <CircleAlert className={cn(c, "text-red-600")} />;
  return <Ban className={cn(c, "text-stone-500")} />;
}

/** The notebook a job made or ran (a build's result, a run's params), if any. */
export function jobNotebook(j: Job): string | null {
  const r = j.result ?? {};
  if (typeof r.notebook === "string") return notebookPath(r.notebook);
  const nb = (j.params as { notebook?: unknown })?.notebook;
  return typeof nb === "string" && nb ? notebookPath(nb) : null;
}

export function JobsPanel() {
  const { open, list, focus, project } = useStore(jobs);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); closeJobs(); } };
    const off = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!box.current?.contains(t) && !t.closest?.("[data-jobs-indicator],[data-palette]")) closeJobs(); };
    addEventListener("keydown", esc);
    const tm = setTimeout(() => addEventListener("pointerdown", off), 0);
    return () => { removeEventListener("keydown", esc); clearTimeout(tm); removeEventListener("pointerdown", off); };
  }, [open]);
  if (!open || !project) return null;
  const shown = (list ?? []).slice(0, 30);
  return (
    <div ref={box} data-jobs-panel role="dialog" aria-label="Jobs"
      className="card-in fixed right-3 top-[52px] z-[70] flex max-h-[min(72vh,640px)] w-[min(440px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl bg-white shadow-[var(--sh-lg)]">
      <div className="flex items-center gap-2 border-b border-stone-100 px-3.5 py-2.5">
        <h2 className="flex-1 text-ui font-semibold text-stone-900">Jobs</h2>
        <button aria-label="Close" data-jobs-close onClick={closeJobs} className={cn("flex items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-900", coarse ? "size-10" : "size-7")}><X className="size-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {list === null ? <div className="flex justify-center p-6"><Spinner /></div>
          : !shown.length ? <p className="px-3 py-6 text-center text-meta text-stone-500">No jobs yet. The tutor starts them when it builds a notebook for you.</p>
            : shown.map((j) => <JobRow key={j.id} job={j} project={project} open={focus === j.id} />)}
      </div>
    </div>
  );
}

function JobRow({ job: j, project, open }: { job: Job; project: string; open: boolean }) {
  useTick(isLive(j));
  const nb = jobNotebook(j);
  const sub = [j.status === "running" ? j.progress ?? STATUS_LABEL.running : STATUS_LABEL[j.status], elapsed(j), j.cost_usd ? money(j.cost_usd) : ""].filter(Boolean).join(" · ");
  return (
    <div data-job={j.id} data-job-status={j.status} className={cn("rounded-lg", open && "bg-stone-50")}>
      <button className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 text-left hover:bg-stone-900/[.04]", coarse ? "min-h-12 py-2" : "py-2")}
        aria-expanded={open} onClick={() => setJobFocus(open ? null : j.id)}>
        <JobIcon status={j.status} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui text-stone-900">{j.title}</span>
          <span className="block truncate text-meta text-stone-500" data-job-sub>{sub}</span>
        </span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-stone-400 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="px-2.5 pb-2.5">
          {j.error && <p className="mb-1.5 text-meta text-red-700" data-job-error>{j.error}</p>}
          <JobLog project={project} id={j.id} />
          <div className="mt-2 flex items-center gap-2">
            {nb && j.status === "done" && <Button size="sm" variant="outline" data-job-open onClick={() => openTarget({ kind: "notebook", path: nb })}>Open notebook</Button>}
            <div className="flex-1" />
            {isLive(j) && <Button size="sm" variant="ghost" data-job-cancel onClick={() => cancelJob(project, j.id).catch((e) => toast(`Could not cancel: ${(e as Error).message}`))}>Cancel</Button>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The job's log, following new lines while at the bottom. */
export function JobLog({ project, id, className }: { project: string; id: string; className?: string }) {
  const lines = useJobLog(project, id);
  const el = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => { const e = el.current; if (e && stick.current) e.scrollTop = e.scrollHeight; }, [lines]);
  return (
    <div ref={el} data-job-log onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 24; }}
      className={cn("max-h-56 overflow-y-auto overscroll-contain rounded-md bg-stone-900/[.035] px-2.5 py-2 font-mono text-[11.5px] leading-[1.55] text-stone-700", className)}>
      {lines === null ? <Spinner /> : !lines.length ? <span className="text-stone-500">Nothing logged yet.</span>
        : lines.map((l) => <div key={l.n} data-log-line={l.n} className={cn("whitespace-pre-wrap break-words", l.level === "error" && "text-red-700")}>{l.msg}</div>)}
    </div>
  );
}
