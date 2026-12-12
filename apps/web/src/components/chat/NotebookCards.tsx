// Notebook cards in the chat (spec 13 §Stage 2 §Chat records). The tutor's `start_notebook` call carries a job card:
// while the build runs it shows the title, status, progress, elapsed time and cost, with the log and Cancel; once
// done it becomes the notebook, as an attachment that opens it. `edit_notebook` carries a notebook card: the notebook
// with what was changed. The stored card is a snapshot; a job card follows the job live (`job` events by job_id).
import { useState } from "react";
import { ChevronRight, SquareCode } from "lucide-react";
import type { ToolLine } from "@/lib/chat";
import { chat } from "@/lib/chat";
import { openTarget } from "@/lib/open";
import { cancelJob, elapsed, isLive, money, notebookPath, notebookTitleFromPath, STATUS_LABEL, useJob, useTick, type Job, type JobStatus } from "@/lib/notebooks";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { coarse } from "@/lib/host";
import { cn } from "@/lib/utils";
import { JobIcon, JobLog } from "../JobsPanel";

export interface JobCardData {
  type: "job"; job_id: string; kind?: string; title: string; status: JobStatus; progress?: string | null; cost_usd?: number; cost_cap_usd?: number | null;
  error?: string | null; created?: string; finished?: string | null; notebook?: string; link?: string; ok?: boolean;
}
export interface NotebookCardData { type: "notebook"; path: string; link?: string; edits?: string[]; applied?: boolean; ok?: boolean }
export type NbCard = JobCardData | NotebookCardData;

/** The adapter: a tool record's card, when it is one of ours (anything else, e.g. a pronounce player, is not). */
export function nbCard(c: ToolLine): NbCard | null {
  const k = c.card as Record<string, unknown> | undefined;
  if (!k || typeof k !== "object") return null;
  if (k.type === "job" && typeof k.job_id === "string") return k as unknown as JobCardData;
  if (k.type === "notebook" && typeof k.path === "string") return k as unknown as NotebookCardData;
  return null;
}

export function NbCardView({ card, title }: { card: NbCard; title: (path: string) => string | undefined }) {
  return card.type === "job" ? <JobCard card={card} title={title} /> : <NotebookCard card={card} title={title} />;
}

/** The job's state now: the live job when the store has it, else the card's snapshot. */
function merged(card: JobCardData, j: Job | null) {
  if (!j) return { status: card.status, progress: card.progress ?? null, cost: card.cost_usd ?? 0, error: card.error ?? null, ok: card.ok, times: { created: card.created ?? new Date().toISOString(), started: null, finished: card.finished ?? null } };
  return { status: j.status, progress: j.progress, cost: j.cost_usd, error: j.error, ok: j.result?.ok ?? card.ok, times: j };
}

function JobCard({ card, title }: { card: JobCardData; title: (path: string) => string | undefined }) {
  const project = useStore(chat, (s) => s.project);
  const j = useJob(project, card.job_id);
  const m = merged(card, j);
  const [log, setLog] = useState(false);
  useTick(isLive({ status: m.status }));
  const path = card.notebook ? notebookPath(card.notebook) : null;
  if (m.status === "done" && path) return <Attachment path={path} title={title(path)} data={{ "data-job-card": card.job_id, "data-job-status": "done" }}
    sub={m.ok === false ? "Built, but some cells still fail" : "Notebook"} warn={m.ok === false} />;
  const line = m.status === "running" ? m.progress ?? STATUS_LABEL.running : m.status === "failed" ? m.error ?? STATUS_LABEL.failed : STATUS_LABEL[m.status];
  return (
    <div data-job-card={card.job_id} data-job-status={m.status} className="my-2 overflow-hidden rounded-xl border border-stone-200 bg-white">
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        <span className="mt-[3px]"><JobIcon status={m.status} /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui font-medium text-stone-900">{card.title}</div>
          <div className={cn("truncate text-meta", m.status === "failed" ? "text-red-700" : "text-stone-500")} data-job-line>
            {[line, elapsed(m.times), m.cost ? money(m.cost) : ""].filter(Boolean).join(" · ")}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1 border-t border-stone-100 px-1.5 py-1">
        <button data-job-card-log aria-expanded={log} onClick={() => setLog((o) => !o)}
          className={cn("flex items-center gap-1 rounded-md px-2 text-meta text-stone-600 hover:bg-stone-100 hover:text-stone-900", coarse ? "min-h-10" : "min-h-7")}>
          <ChevronRight className={cn("size-3 transition-transform", log && "rotate-90")} />Log
        </button>
        {path && m.status !== "queued" && m.status !== "running" && (
          <button data-job-card-open onClick={() => openTarget({ kind: "notebook", path })}
            className={cn("rounded-md px-2 text-meta text-stone-600 hover:bg-stone-100 hover:text-stone-900", coarse ? "min-h-10" : "min-h-7")}>Open notebook</button>
        )}
        <div className="flex-1" />
        {isLive({ status: m.status }) && project && (
          <button data-job-card-cancel onClick={() => cancelJob(project, card.job_id).catch((e) => toast(`Could not cancel: ${(e as Error).message}`))}
            className={cn("rounded-md px-2 text-meta text-stone-600 hover:bg-stone-100 hover:text-red-700", coarse ? "min-h-10" : "min-h-7")}>Cancel</button>
        )}
      </div>
      {log && project && <div className="px-2 pb-2"><JobLog project={project} id={card.job_id} /></div>}
    </div>
  );
}

function NotebookCard({ card, title }: { card: NotebookCardData; title: (path: string) => string | undefined }) {
  const path = notebookPath(card.path);
  const edits = card.edits ?? [];
  const sub = card.applied === false ? "Your open edits were kept; this change is not in the notebook"
    : [edits.length ? edits.slice(0, 2).join(", ") + (edits.length > 2 ? ` and ${edits.length - 2} more` : "") : "Edited", card.ok === false ? "some cells fail" : ""].filter(Boolean).join(" · ");
  return <Attachment path={path} title={title(path)} sub={sub} warn={card.applied === false || card.ok === false} data={{ "data-nb-card": path, ...(card.applied === false ? { "data-applied": "false" } : {}) }} />;
}

/** A notebook as an attachment: its icon, title and one line; opens its tab. */
function Attachment({ path, title, sub, warn, data }: { path: string; title?: string; sub: string; warn?: boolean; data: Record<string, string> }) {
  return (
    <button {...data} data-nb-attachment={path} onClick={() => openTarget({ kind: "notebook", path })}
      className="my-2 flex w-full items-center gap-3 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-left transition-colors hover:border-stone-300 hover:bg-stone-50">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><SquareCode className="size-[18px]" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium text-stone-900">{title ?? notebookTitleFromPath(path)}</span>
        <span className={cn("block truncate text-meta", warn ? "text-amber-700" : "text-stone-500")}>{sub}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-stone-400" />
    </button>
  );
}
