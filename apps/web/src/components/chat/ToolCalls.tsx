// The tutor's tool calls in the chat, as in a coding agent: consecutive calls form one collapsible line with a
// summary ("Read pages 65–67, searched 2×, looked at your page"); expanded, one specific line per call. Groups sit
// between the text segments where they happened (`offset` into the assistant text, contract 11).
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ToolLine } from "@/lib/chat";
import { blockMarkdown, blockSource } from "@/lib/pronounce";
import { cn, trunc } from "@/lib/utils";
import { Spinner } from "../ui";
import { nbCard, type NbCard } from "./NotebookCards";

export type Segment = { kind: "text"; text: string } | { kind: "tools"; calls: ToolLine[] } | { kind: "card"; call: ToolLine; card: NbCard };

/** Calls that are the tutor's own bookkeeping, not something it did for the learner: never shown. The mode switch,
 *  the quick replies (they show as chips) and the walkthrough's step marks (the step header and dividers show them). */
export const HIDDEN_TOOLS = new Set(["use_skill", "end_skill", "suggest_replies", "walkthrough_step", "walkthrough_end"]);

/** A `pronounce` call shows as its player (a ```pronounce block in the text), not as a tool line. */
const player = (c: ToolLine) => (c.name === "pronounce" && c.status === "done" && c.card?.text ? blockMarkdown(blockSource(c.card as { text: string; lang?: string; ipa?: string })) : null);

/** Split the (left-trimmed) text at the tool calls' offsets. Calls without an offset go first (older messages). */
export function interleave(text: string, tools: ToolLine[] = []): Segment[] {
  const t = text.replace(/^\s+/, "");
  const at = tools.filter((c) => !HIDDEN_TOOLS.has(c.name) && !(c.name === "pronounce" && c.status === "started")).map((c, i) => ({ c, i, at: Math.min(Math.max(0, c.offset ?? 0), t.length) })).sort((a, b) => a.at - b.at || a.i - b.i);
  const out: Segment[] = [];
  let pos = 0;
  for (const { c, at: p } of at) {
    if (p > pos) {
      if (t.slice(pos, p).trim()) out.push({ kind: "text", text: t.slice(pos, p) });
      pos = p;
    }
    const block = player(c);
    const card = nbCard(c);
    const last = out[out.length - 1];
    if (block) out.push({ kind: "text", text: block });
    else if (card) out.push({ kind: "card", call: c, card });
    else if (last?.kind === "tools") last.calls.push(c); else out.push({ kind: "tools", calls: [c] });
  }
  if (t.slice(pos).trim()) out.push({ kind: "text", text: t.slice(pos) });
  return out;
}

type Args = Record<string, any>;
const q = (s: unknown, n = 48) => `“${trunc(String(s ?? "").replace(/\s+/g, " ").trim(), n)}”`;
const pageIn = (s?: string) => { const m = /p\.\s?(\d+)/.exec(s ?? ""); return m ? Number(m[1]) : undefined; };
const countIn = (s: string | undefined, word: RegExp) => { const m = new RegExp(`(\\d+)\\s+${word.source}`).exec(s ?? ""); return m ? Number(m[1]) : undefined; };
const noteName = (p?: string) => String(p ?? "").replace(/^notes\//, "").replace(/\.md$/, "");
const nbName = (p?: string) => String(p ?? "").replace(/^notebooks\//, "").replace(/\.py$/, "");
const mapName = (p?: string) => String(p ?? "").replace(/^maps\//, "").replace(/\.excalidraw$/, "");
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const len = (v: unknown) => (Array.isArray(v) ? v.reduce((n: number, x) => n + (typeof x === "string" && /^… \d+ more$/.test(x) ? Number(x.match(/\d+/)![0]) : 1), 0) : 0);

/** One specific line for a call, from its args and the server's summary. */
export function describe(c: ToolLine, title: (source: string) => string | undefined): string {
  const a = (c.args && typeof c.args === "object" ? c.args : {}) as Args;
  const s = c.summary;
  const book = (src?: string) => (src ? title(src) ?? src : "the book");
  const of = (src?: string) => (src ? ` of ${book(src)}` : "");
  switch (c.name) {
    case "list_sources": { const n = countIn(s, /sources?/); return n !== undefined ? `Listed the books (${n})` : "Listed the books"; }
    case "outline": return `Read the contents${of(a.source)}`;
    case "read_pages": {
      const st = Number(a.start), en = Number(a.end ?? a.start);
      return st && en && en !== st ? `Read pages ${st}–${en}${of(a.source)}` : `Read page ${st || "?"}${of(a.source)}`;
    }
    case "search": {
      const n = countIn(s, /match(es)?/);
      return `Searched for ${q(a.query, 40)}${a.source ? ` in ${book(a.source)}` : ""}${n !== undefined ? ` (${plural(n, "hit")})` : ""}`;
    }
    case "list_files": return `Listed files in ${a.prefix ? a.prefix : "the project"}`;
    case "read_file": {
      const p = String(a.path ?? "");
      if (p.startsWith("notes/")) return `Opened note ${noteName(p)}`;
      if (p.startsWith("maps/")) return `Opened map ${mapName(p)}`;
      if (p.startsWith("collections/")) return `Opened collection ${p.replace(/^collections\//, "").replace(/\.jsonl$/, "")}`;
      return `Read ${p || "a file"}`;
    }
    case "locate_quote": { const p = pageIn(s) ?? a.page; return `Found ${q(a.quote)}${p ? ` on p. ${p}` : ""}`; }
    case "view_page": return `Looked at page ${a.page ?? "?"}${of(a.source)}${a.region ? " (zoomed in)" : ""}${/ink/.test(s ?? "") ? ", with your ink" : ""}`;
    case "get_view_state": { const p = pageIn(s); return p ? `Looked at your page (p. ${p})` : "Looked at your page"; }
    case "navigate": { const p = pageIn(s) ?? a.page; return a.quote ? `Showed ${q(a.quote)}${p ? ` on p. ${p}` : ""}` : p ? `Turned to p. ${p}${of(a.source)}` : "Moved the book"; }
    case "highlight": { const p = pageIn(s) ?? a.page; return `Highlighted ${q(a.quote, 36)}${p ? ` on p. ${p}` : ""}`; }
    case "annotate": { const n = countIn(s, /marks?/) ?? len(a.items); return n ? `Marked up the page (${plural(n, "mark")})` : "Marked up the page"; }
    case "clear_annotations": return "Cleared the marks on the page";
    case "create_note": return `Created note ${noteName(s && s.startsWith("notes/") ? s : [a.folder, a.title].filter(Boolean).join("/"))}`;
    case "edit_note": return `Edited note ${noteName(a.path)}`;
    case "map_read": return `Opened map ${mapName(a.path)}`;
    case "map_add": { const n = countIn(s, /nodes?/) ?? len(a.nodes); return `Added ${plural(n, "node")} to map ${mapName(a.path)}`; }
    case "map_add_mermaid": return `${/pending/.test(s ?? "") ? "Queued a diagram for" : "Drew a diagram on"} map ${mapName(a.path)}`;
    case "collection_upsert": { const n = len(a.items); return `Saved ${plural(n, "item")} to ${a.name ?? "a collection"}`; }
    case "collection_find": { const n = countIn(s, /items?/); return `${a.query ? `Looked up ${q(a.query, 30)} in` : "Opened"} ${a.name ?? "a collection"}${n !== undefined ? ` (${plural(n, "item")})` : ""}`; }
    case "memory_update": return `Updated memory: ${a.section ?? "notes"}`;
    case "bash": { const m = /exit (\d+)/.exec(s ?? ""); return `Ran ${trunc(String(a.cmd ?? "").split("\n")[0], 64)}${m && m[1] !== "0" ? ` (exit ${m[1]})` : ""}${/timed out/.test(s ?? "") ? ", timed out" : ""}`; }
    case "history": return "Looked at the history";
    case "undo": return s && c.status === "done" ? `Undid “${trunc(s, 60)}”` : "Undid the last change";
    case "use_skill": return `Switched to ${a.name ?? "a skill"}`;
    case "end_skill": return "Back to the default mode";
    case "walkthrough_step": return `Step ${a.step ?? "?"} of ${a.total ?? "?"}${a.title ? `: ${a.title}` : ""}`;
    case "walkthrough_end": return "Ended the walkthrough";
    case "suggest_replies": return "Suggested replies";
    case "pronounce": return `Pronounced ${q(a.text)}`;
    case "start_notebook": return `Started building notebook ${q(a.title ?? a.notebook, 40)}`;
    case "list_jobs": return "Listed the jobs";
    case "job_status": return "Checked a job";
    case "cancel_job": return "Cancelled a job";
    case "read_notebook": return `${a.run ? "Ran and read" : "Read"} notebook ${nbName(a.path)}`;
    case "view_notebook_output": return `Looked at cell ${a.cell ?? "?"} of notebook ${nbName(a.path)}`;
    case "edit_notebook": return `Edited notebook ${nbName(a.path)}`;
    default: {
      const n = c.name.replace(/_/g, " ");
      return n.charAt(0).toUpperCase() + n.slice(1) + (s && c.status === "done" ? ` (${trunc(s, 60)})` : "");
    }
  }
}

// short phrases for the group's summary line, by tool
const SHORT: Record<string, string> = {
  list_sources: "listed the books", outline: "read the contents", search: "searched", list_files: "listed files", read_file: "opened a file",
  locate_quote: "found a passage", view_page: "looked at a page", get_view_state: "looked at your page", navigate: "turned the page",
  highlight: "highlighted a passage", annotate: "marked up the page", clear_annotations: "cleared the marks", create_note: "created a note",
  edit_note: "edited a note", map_read: "opened a map", map_add: "added to a map", map_add_mermaid: "drew a diagram", collection_upsert: "saved to a collection",
  collection_find: "looked up a collection", memory_update: "updated memory", bash: "ran a command", history: "looked at the history",
  undo: "undid a change", use_skill: "switched mode", end_skill: "ended the mode", walkthrough_step: "walkthrough step",
  walkthrough_end: "ended the walkthrough", suggest_replies: "suggested replies", pronounce: "pronounced",
  start_notebook: "started a notebook build", list_jobs: "listed the jobs", job_status: "checked a job", cancel_job: "cancelled a job",
  read_notebook: "read a notebook", view_notebook_output: "looked at a notebook's output", edit_notebook: "edited a notebook",
};

export function summarize(calls: ToolLine[]): string {
  const parts: string[] = [];
  const seen = new Map<string, number>();
  const order: string[] = [];
  for (const c of calls) { if (!seen.has(c.name)) order.push(c.name); seen.set(c.name, (seen.get(c.name) ?? 0) + 1); }
  for (const name of order) {
    const n = seen.get(name)!;
    if (name === "read_pages") {
      const ps = calls.filter((c) => c.name === name).flatMap((c) => { const a = (c.args ?? {}) as Args; const st = Number(a.start), en = Number(a.end ?? a.start); return st ? [st, en || st] : []; });
      const lo = Math.min(...ps), hi = Math.max(...ps);
      parts.push(ps.length ? (lo === hi ? `read page ${lo}` : `read pages ${lo}–${hi}`) : "read pages");
      continue;
    }
    if (name === "navigate" || name === "highlight") { // as results: "showed p. 39", "highlighted 2 passages on p. 39"
      const done = calls.filter((c) => c.name === name && c.status !== "error");
      const pages = [...new Set(done.map((c) => pageIn(c.summary) ?? Number((c.args as Args | undefined)?.page)).filter((p) => p > 0))];
      if (name === "navigate") parts.push(pages.length === 1 ? `showed p. ${pages[0]}` : n > 1 ? `turned the page ${n}×` : "turned the page");
      else parts.push(done.length ? `highlighted ${plural(done.length, "passage")}${pages.length === 1 ? ` on p. ${pages[0]}` : ""}` : "tried to highlight");
      continue;
    }
    const base = SHORT[name] ?? name.replace(/_/g, " ");
    parts.push(n > 1 ? `${base} ${n}×` : base);
  }
  const s = parts.join(", ");
  const failed = calls.filter((c) => c.status === "error").length;
  return s.charAt(0).toUpperCase() + s.slice(1) + (failed ? ` (${failed} failed)` : "");
}

/** One group of consecutive calls: collapsed summary line with a chevron; expanded, one line per call. */
export function ToolGroup({ calls, title }: { calls: ToolLine[]; title: (source: string) => string | undefined }) {
  const [open, setOpen] = useState(false);
  const live = calls.some((c) => c.status === "started");
  return (
    <div data-tool-group data-expanded={open ? "1" : undefined} className="my-1.5 text-meta leading-snug text-stone-500">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-tool-summary
        className="group flex max-w-full items-center gap-1.5 rounded py-0.5 text-left hover:text-stone-700">
        {live ? <Spinner className="size-3 shrink-0" /> : <ChevronRight className={cn("size-3.5 shrink-0 text-stone-500 transition-transform group-hover:text-stone-600", open && "rotate-90")} />}
        <span className="min-w-0 truncate">{summarize(calls)}</span>
      </button>
      {open && (
        <ul className="mb-1 ml-[7px] mt-0.5 space-y-0.5 border-l border-stone-200 pl-3">
          {calls.map((c, i) => (
            <li key={i} data-tool={c.name} data-status={c.status} className={cn("break-words", c.status === "error" && "text-red-600")}>
              {describe(c, title)}{c.status === "started" ? "…" : ""}
              {c.status === "error" && c.summary ? <span className="text-red-600">: {c.summary}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
