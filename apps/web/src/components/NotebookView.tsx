// A notebook tab (spec 13): marimo's own editor from the notebook's live session in the sandbox, embedded from the
// notebook host (its own origin, so nothing in a notebook can reach the app's api). Opening the tab starts the
// session (or joins the running one); nothing runs until the learner runs a cell, and the last outputs show until
// then. The tab heartbeats while it is open (also when hidden: a running cell must not be stopped as idle) and leaves
// the session when it closes; the session stops when no other tab or device has it.
import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { ApiError } from "@/lib/api";
import { useLive } from "@/lib/data";
import { nbApi, notebookSlug, type NbSession } from "@/lib/notebooks";
import { useProject, viewTitle } from "@/lib/project";
import { setFocus, sideOf, type Pane } from "@/lib/workspace";
import { Gone } from "./Gone";
import { PaneBar } from "./PaneBar";
import { Button, Empty, Spinner } from "./ui";

const HEARTBEAT_MS = 30_000;

/** What the iframe may do: scripts and its own origin (marimo's api and WebSocket; it is not the app's origin, so it
 *  can't reach the app), downloads, popups (links in outputs), forms and dialogs (marimo's UI elements). Never top
 *  navigation. */
export const NB_SANDBOX = "allow-scripts allow-same-origin allow-downloads allow-popups allow-forms allow-modals";

type Phase =
  | { kind: "starting" }
  | { kind: "ready"; url: string; session: NbSession }
  | { kind: "ended"; reason: string | null }
  | { kind: "error"; status: number; message: string };

const reasonText = (r: string | null) =>
  !r || r === "stopped" ? "The notebook was closed." : r === "idle" ? "The notebook stopped after 15 minutes without use." :
    r.startsWith("memory limit") ? "The notebook used more than its 2 GB of memory and was stopped." :
      r === "the sandbox restarted" ? "The notebook sandbox restarted. Edits since the last save may be lost." :
        r.startsWith("marimo exited") ? "The notebook's kernel exited." : `The notebook stopped (${r}).`;

export function NotebookView({ pane, project, path, active }: { pane: Pane; project: string; path: string; active: boolean }) {
  const d = useProject();
  const slug = notebookSlug(path);
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [attempt, setAttempt] = useState(0);
  const sid = useRef<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const exists = d.notebooks === null || d.notebooks.some((n) => n.path === path);

  // open: start or join the session, then a one-time link to the editor on the notebook host
  useEffect(() => {
    if (!exists) return;
    let alive = true;
    setPhase({ kind: "starting" });
    (async () => {
      try {
        const s = await nbApi.start(project, slug, pane.id);
        const e = await nbApi.embed(project, slug);
        if (!alive) return;
        sid.current = s.session;
        setPhase({ kind: "ready", url: e.url, session: s });
      } catch (err) {
        if (!alive) return;
        const st = err instanceof ApiError ? err.status : 0;
        setPhase({ kind: "error", status: st, message: (err as Error).message });
      }
    })();
    return () => { alive = false; };
  }, [project, slug, pane.id, attempt, exists]);

  // heartbeat while the tab is open; a 404 means the session ended (its reason comes as notebook_session)
  const running = phase.kind === "ready";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      nbApi.heartbeat(project, slug, pane.id).then((s) => { if (!s) setPhase((p) => (p.kind === "ready" ? { kind: "ended", reason: null } : p)); }).catch(() => {});
    }, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [running, project, slug, pane.id]);

  // the tab closed (or the workspace went away): leave the session
  useEffect(() => () => { void nbApi.leave(project, slug, pane.id); }, [project, slug, pane.id]);

  useLive(project, "notebook_session", (p: { session: NbSession }) => {
    const s = p?.session;
    if (s && s.session === sid.current && s.state === "stopped") setPhase({ kind: "ended", reason: s.reason });
  });

  // a tap or click in the editor focuses this side of a split (the iframe's events never reach the page)
  useEffect(() => {
    const blur = () => setTimeout(() => { if (document.activeElement === frame.current) { const s = sideOf(pane.id); if (s >= 0) setFocus(s); } }, 0);
    addEventListener("blur", blur);
    return () => removeEventListener("blur", blur);
  }, [pane.id]);

  if (!exists) return <Gone pane={pane} name={viewTitle(d, { kind: "notebook", path })} />;
  const title = viewTitle(d, { kind: "notebook", path });
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-notebook={path} data-nb-phase={phase.kind}>
      <PaneBar pane={pane} />
      {phase.kind === "ready" ? (
        <iframe ref={frame} key={phase.url} data-nb-frame src={phase.url} title={title} sandbox={NB_SANDBOX}
          allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 border-0 bg-white" data-active={active ? "" : undefined} />
      ) : phase.kind === "starting" ? (
        <Empty><span className="flex items-center gap-2 text-stone-600"><Spinner />Opening {title}…</span></Empty>
      ) : (
        <Empty>
          <div className="flex max-w-sm flex-col items-center gap-3 text-center" data-nb-message>
            <p className="text-ui text-stone-700">{phase.kind === "ended" ? reasonText(phase.reason) : errorText(phase.status, phase.message)}</p>
            {!(phase.kind === "error" && phase.status === 404) && (
              <Button variant="outline" data-nb-restart onClick={() => setAttempt((a) => a + 1)}><RotateCcw />Open again</Button>
            )}
          </div>
        </Empty>
      )}
    </div>
  );
}

function errorText(status: number, message: string) {
  if (status === 429) return "Three notebooks are open already. Close one of them to open this one.";
  if (status === 503) return /NOTEBOOK_ORIGIN/.test(message) ? "Notebooks are not set up on this server (no notebook host)." : "The notebook sandbox is not available right now.";
  if (status === 404) return "This notebook isn't here any more.";
  if (status === 502) return "The notebook could not start.";
  return message || "The notebook could not be opened.";
}
