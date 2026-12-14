// A notebook tab (spec 13): marimo's own editor from the notebook's live session in the sandbox, embedded from the
// notebook host (its own origin, so nothing in a notebook can reach the app's api). Opening the tab starts the
// session (or joins the running one); nothing runs until the learner runs a cell, and the last outputs show until
// then. The tab heartbeats while it is open (also when hidden: a running cell must not be stopped as idle) and leaves
// the session when it closes; the session stops when no other tab or device has it.
// GPU notebooks (spec 14): a notebook whose header asks for a GPU opens on a calm choice, "Open (CPU)" or "Open on
// GPU · ~$X/h"; a GPU session starts its pod in the background (~1 min, with the time and cost so far), then shows the
// same editor with a small cost meter in its lower left corner ("Stop GPU" in its menu).
import { useEffect, useRef, useState } from "react";
import { Cpu, RotateCcw, Square, Zap } from "lucide-react";
import { ApiError } from "@/lib/api";
import { useLive } from "@/lib/data";
import { clock, gpuName, meterMoney, nbApi, notebookSlug, podCost, useTick, type Compute, type GpuOffer, type NbSession } from "@/lib/notebooks";
import { useProject, viewTitle } from "@/lib/project";
import { setFocus, sideOf, type Pane } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import { Gone } from "./Gone";
import { PaneBar } from "./PaneBar";
import { Button, Empty, Menu, Spinner } from "./ui";

const HEARTBEAT_MS = 30_000;

/** What the iframe may do: scripts and its own origin (marimo's api and WebSocket; it is not the app's origin, so it
 *  can't reach the app), downloads, popups (links in outputs), forms and dialogs (marimo's UI elements). Never top
 *  navigation. */
export const NB_SANDBOX = "allow-scripts allow-same-origin allow-downloads allow-popups allow-forms allow-modals";

type Phase =
  | { kind: "loading" }
  | { kind: "choose" }
  | { kind: "starting" }
  | { kind: "gpu-starting"; session: NbSession }
  | { kind: "ready"; url: string; session: NbSession }
  | { kind: "ended"; reason: string | null }
  | { kind: "error"; status: number; message: string };

const reasonText = (r: string | null) =>
  !r || r === "stopped" ? "The notebook was closed." : r === "idle" ? "The notebook stopped after a while without use." :
    r.startsWith("memory limit") ? "The notebook used more than its 2 GB of memory and was stopped." :
      r === "the sandbox restarted" ? "The notebook sandbox restarted. Edits since the last save may be lost." :
        r.startsWith("marimo exited") ? "The notebook's kernel exited." :
          r.startsWith("GPU cost cap") ? `The GPU stopped at its cost cap (${r.replace(/^GPU cost cap reached /, "")}). Your edits are saved.` :
            /monthly GPU budget/.test(r) ? "This month's GPU budget is used up. Your edits are saved." :
              r.startsWith("GPU: ") ? `The GPU could not start: ${r.slice(5)}` : `The notebook stopped (${r}).`;

export function NotebookView({ pane, project, path, active }: { pane: Pane; project: string; path: string; active: boolean }) {
  const d = useProject();
  const slug = notebookSlug(path);
  const info = d.notebooks?.find((n) => n.path === path);
  const wantsGpu = !!info?.gpu?.length;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [compute, setCompute] = useState<Compute | null>(null); // null: not chosen yet (a GPU notebook)
  const [attempt, setAttempt] = useState(0);
  const sid = useRef<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const exists = d.notebooks === null || d.notebooks.some((n) => n.path === path);
  const listed = d.notebooks !== null;

  // what to open on: a CPU notebook at once; a GPU notebook joins its running session, else the learner chooses
  useEffect(() => {
    if (!listed || !exists || compute) return;
    if (!wantsGpu) { setCompute("cpu"); return; }
    let alive = true;
    nbApi.session(project, slug).then((s) => {
      if (!alive) return;
      if (s && s.state !== "stopped") setCompute(s.compute ?? "cpu");
      else setPhase({ kind: "choose" });
    }).catch(() => { if (alive) setPhase({ kind: "choose" }); });
    return () => { alive = false; };
  }, [listed, exists, wantsGpu, compute, project, slug, attempt]);

  // open: start or join the session, then a one-time link to the editor on the notebook host
  useEffect(() => {
    if (!exists || !compute) return;
    let alive = true;
    setPhase({ kind: "starting" });
    (async () => {
      try {
        const s = await nbApi.start(project, slug, pane.id, compute);
        if (!alive) return;
        sid.current = s.session;
        if (s.state === "starting") { setPhase({ kind: "gpu-starting", session: s }); return; }
        const e = await nbApi.embed(project, slug);
        if (!alive) return;
        setPhase({ kind: "ready", url: e.url, session: s });
      } catch (err) {
        if (!alive) return;
        const st = err instanceof ApiError ? err.status : 0;
        setPhase({ kind: "error", status: st, message: (err as Error).message });
      }
    })();
    return () => { alive = false; };
  }, [project, slug, pane.id, attempt, exists, compute]);

  // a GPU session starting: follow it (events, and a poll in case one is missed) until it runs or fails
  const starting = phase.kind === "gpu-starting";
  useEffect(() => {
    if (!starting) return;
    let alive = true;
    const check = async () => {
      const s = await nbApi.session(project, slug).catch(() => undefined);
      if (!alive || s === undefined) return;
      if (!s || s.session !== sid.current || s.state === "stopped") return; // the stopped event brings the reason
      if (s.state === "starting") { setPhase((p) => (p.kind === "gpu-starting" ? { kind: "gpu-starting", session: s } : p)); return; }
      const e = await nbApi.embed(project, slug);
      if (alive) setPhase({ kind: "ready", url: e.url, session: s });
    };
    const t = setInterval(() => void check(), 3000);
    return () => { alive = false; clearInterval(t); };
  }, [starting, project, slug]);

  // heartbeat while the tab is open (also while a GPU starts); a 404 means the session ended (its reason comes as
  // notebook_session)
  const live = phase.kind === "ready" || phase.kind === "gpu-starting";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => {
      nbApi.heartbeat(project, slug, pane.id).then((s) => {
        if (!s) setPhase((p) => (p.kind === "ready" || p.kind === "gpu-starting" ? { kind: "ended", reason: null } : p));
        else setPhase((p) => (p.kind === "ready" && p.session.session === s.session ? { ...p, session: s } : p));
      }).catch(() => {});
    }, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [live, project, slug, pane.id]);

  // the tab closed (or the workspace went away): leave the session
  useEffect(() => () => { void nbApi.leave(project, slug, pane.id); }, [project, slug, pane.id]);

  useLive(project, "notebook_session", (p: { session: NbSession }) => {
    const s = p?.session;
    if (!s || s.session !== sid.current) return;
    if (s.state === "stopped") setPhase({ kind: "ended", reason: s.reason });
    else if (s.state === "starting") setPhase((ph) => (ph.kind === "gpu-starting" ? { kind: "gpu-starting", session: s } : ph));
    else if (s.state === "running") {
      setPhase((ph) => {
        if (ph.kind === "ready") return { ...ph, session: s };
        if (ph.kind === "gpu-starting") void nbApi.embed(project, slug).then((e) => setPhase((x) => (x.kind === "gpu-starting" ? { kind: "ready", url: e.url, session: s } : x))).catch(() => {});
        return ph;
      });
    }
  });

  // a tap or click in the editor focuses this side of a split (the iframe's events never reach the page)
  useEffect(() => {
    const blur = () => setTimeout(() => { if (document.activeElement === frame.current) { const s = sideOf(pane.id); if (s >= 0) setFocus(s); } }, 0);
    addEventListener("blur", blur);
    return () => removeEventListener("blur", blur);
  }, [pane.id]);

  const again = () => { sid.current = null; if (wantsGpu) setCompute(null); setAttempt((a) => a + 1); };
  const choose = (c: Compute) => { setCompute(c); setAttempt((a) => a + 1); };
  const stopGpu = () => { void nbApi.stop(project, slug); };

  if (!exists) return <Gone pane={pane} name={viewTitle(d, { kind: "notebook", path })} />;
  const title = viewTitle(d, { kind: "notebook", path });
  const ended = phase.kind === "ended" || phase.kind === "error";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-notebook={path} data-nb-phase={phase.kind} data-nb-compute={compute ?? undefined}>
      <PaneBar pane={pane} />
      {phase.kind === "ready" ? (
        <>
          <iframe ref={frame} key={phase.url} data-nb-frame src={phase.url} title={title} sandbox={NB_SANDBOX}
            allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer"
            className="min-h-0 w-full flex-1 border-0 bg-white" data-active={active ? "" : undefined} />
          {phase.session.compute === "gpu" && phase.session.gpu && <GpuMeter session={phase.session} onStop={stopGpu} />}
        </>
      ) : phase.kind === "choose" ? (
        <Choice project={project} slug={slug} title={title} onChoose={choose} />
      ) : phase.kind === "gpu-starting" ? (
        <GpuStarting session={phase.session} onCancel={stopGpu} />
      ) : phase.kind === "starting" || phase.kind === "loading" ? (
        <Empty><span className="flex items-center gap-2 text-stone-600"><Spinner />Opening {title}…</span></Empty>
      ) : (
        <Empty>
          <div className="flex max-w-sm flex-col items-center gap-3 text-center" data-nb-message>
            <p className="text-ui text-stone-700">{phase.kind === "ended" ? reasonText(phase.reason) : errorText(phase.status, phase.message)}</p>
            {ended && wantsGpu && !(phase.kind === "error" && phase.status === 404) ? (
              <Choice project={project} slug={slug} title={title} onChoose={choose} bare />
            ) : !(phase.kind === "error" && phase.status === 404) && (
              <Button variant="outline" data-nb-restart onClick={again}><RotateCcw />Open again</Button>
            )}
          </div>
        </Empty>
      )}
    </div>
  );
}

/** "Open (CPU)" or "Open on GPU · ~$0.17/h": the price is the first wanted GPU in stock (the deploy may land on a
 *  later one); unavailable says why. */
function Choice({ project, slug, title, onChoose, bare }: { project: string; slug: string; title: string; onChoose: (c: Compute) => void; bare?: boolean }) {
  const [offer, setOffer] = useState<GpuOffer | null>(null);
  useEffect(() => {
    let alive = true;
    nbApi.gpuOffer(project, slug).then((o) => { if (alive) setOffer(o); }).catch(() => { if (alive) setOffer({ wanted: null, available: false, gpu: null, cloud: null, price_per_hr: null, reason: "GPUs are not reachable right now", session_cap_usd: 0, idle_seconds: 0 }); });
    return () => { alive = false; };
  }, [project, slug]);
  const buttons = (
    <div className="flex flex-wrap items-center justify-center gap-2" data-nb-choice>
      <Button variant="outline" data-nb-open-cpu onClick={() => onChoose("cpu")}><Cpu />Open (CPU)</Button>
      <Button data-nb-open-gpu disabled={!offer?.available} onClick={() => onChoose("gpu")}>
        <Zap />{offer === null ? "Open on GPU" : offer.available ? `Open on GPU · ~$${offer.price_per_hr!.toFixed(2)}/h` : "Open on GPU"}
      </Button>
    </div>
  );
  const note = offer && !offer.available && offer.reason
    ? <p className="text-meta text-stone-500" data-nb-gpu-reason>{offer.reason.replace(/^./, (c) => c.toUpperCase())}.</p>
    : offer?.available ? <p className="text-meta text-stone-500">{gpuName(offer.gpu)} · stops after {Math.round(offer.idle_seconds / 60)} min unused or at ${offer.session_cap_usd.toFixed(2)}</p> : null;
  if (bare) return <div className="flex flex-col items-center gap-2">{buttons}{note}</div>;
  return (
    <Empty>
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <p className="text-ui text-stone-700">{title} trains on a GPU. Its saved results open on the CPU for free.</p>
        {buttons}
        {note}
      </div>
    </Empty>
  );
}

function GpuStarting({ session, onCancel }: { session: NbSession; onCancel: () => void }) {
  useTick(true);
  const g = session.gpu;
  const what = g?.gpu ? `${gpuName(g.gpu)} · ` : "";
  return (
    <Empty>
      <div className="flex flex-col items-center gap-2 text-center" data-gpu-starting>
        <span className="flex items-center gap-2 text-ui text-stone-700"><Spinner />Starting a GPU…</span>
        <span className="text-meta tabular-nums text-stone-500" data-gpu-starting-meter>
          {what}{clock(g?.created ?? session.started)}{g ? ` · ${meterMoney(podCost(g))}` : ""}
        </span>
        <span className="text-meta text-stone-400">{g?.status === "booting" ? "installing the notebook's packages" : "finding a GPU in stock"} · about a minute</span>
        <Button size="sm" variant="ghost" data-gpu-cancel onClick={onCancel}>Cancel</Button>
      </div>
    </Empty>
  );
}

/** The cost so far, ticking; amber past 75 % of the cap. Its menu stops the GPU. */
function GpuMeter({ session, onStop }: { session: NbSession; onStop: () => void }) {
  useTick(true);
  const g = session.gpu!;
  const cost = podCost(g);
  const hot = g.cap_usd > 0 && cost >= 0.75 * g.cap_usd;
  return (
    <div className="pointer-events-auto absolute bottom-[42px] left-3 z-10" data-gpu-meter data-gpu-hot={hot ? "" : undefined}>
      <Menu align="start" side="top" width={260} label="GPU" items={[
        { heading: `${gpuName(g.gpu)} · $${g.cost_per_hr.toFixed(2)}/h · stops at $${g.cap_usd.toFixed(2)} or after ${Math.round(session.idle_timeout_seconds / 60)} min unused` },
        { label: "Stop GPU", icon: <Square />, id: "gpu-stop", danger: true, onSelect: onStop },
      ]} trigger={
        <button className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-meta tabular-nums shadow-[var(--sh-sm)]", hot ? "bg-amber-50 text-amber-800" : "bg-white/90 text-stone-600 hover:text-stone-900")}>
          <Zap className="size-3" />GPU · {gpuName(g.gpu)} · <span data-gpu-cost>{meterMoney(cost)}</span>
        </button>
      } />
    </div>
  );
}

function errorText(status: number, message: string) {
  if (status === 429) return "Three notebooks are open already. Close one of them to open this one.";
  if (status === 503) return /NOTEBOOK_ORIGIN/.test(message) ? "Notebooks are not set up on this server (no notebook host)." : /GPU/.test(message) ? message : "The notebook sandbox is not available right now.";
  if (status === 403) return message;
  if (status === 409) return message;
  if (status === 404) return "This notebook isn't here any more.";
  if (status === 502) return "The notebook could not start.";
  return message || "The notebook could not be opened.";
}
