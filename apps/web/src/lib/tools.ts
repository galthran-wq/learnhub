// Client tools (11 §Client tools): server → client requests on the project WebSocket.
// Answered by the pdf.js reader, on the PC and in the iPad app alike.
import { api } from "./api";
import { annotationsFile, annRefs, type AnnItem } from "./annotations";
import { live, ToolError } from "./live";
import { openTarget } from "./open";
import { bumpMarks } from "./ui";
import { newId, nowIso } from "./utils";
import { activePane, readers, shownTabs, readerState, ws, type QuoteHints, type ReaderHandle } from "./workspace";

const TOOLS = ["get_view_state", "navigate", "highlight", "annotate", "clear_annotations"] as const;

async function readerFor(source: string, page?: number): Promise<ReaderHandle> {
  const has = () => [...readers.values()].find((r) => r.source === source);
  let r = has();
  if (r) return r;
  openTarget({ kind: "source", source, page: page ?? 1 });
  for (let i = 0; i < 100 && !(r = has()); i++) await new Promise((res) => setTimeout(res, 100));
  if (!r) throw new ToolError("no_reader", `could not open ${source}`);
  return r;
}

/** The reader of the focused tab, else the first one on screen. */
export function activeReader(): ReaderHandle | undefined {
  const a = activePane();
  return [...readers.values()].find((r) => r.paneId === a.id) ?? [...readers.values()][0];
}

/** map_mermaid (the tutor's map_add_mermaid): Mermaid → Excalidraw elements here, where there is a DOM and the
 *  map's fonts. The server places them, normalizes and writes the map in the turn's commit. Web and iPad panel. */
async function mapMermaid(p: { mermaid: string; id_prefix?: string }) {
  if (typeof p?.mermaid !== "string") throw new ToolError("bad_request", "map_mermaid needs mermaid");
  const { mermaidToElements, MermaidError } = await import("@/map/mermaid");
  try {
    return await mermaidToElements(p.mermaid, { idPrefix: p.id_prefix });
  } catch (e) {
    if (e instanceof MermaidError) throw new ToolError(e.code, e.message);
    throw e;
  }
}

export function registerClientTools(project: string): () => void {
  const l = live(project);
  const offs = [
    l.handle("map_mermaid", mapMermaid),

    l.handle("get_view_state", () => {
      const r = activeReader();
      if (!r) {
        const v = activePane().view;
        return { source: null, page: null, visible_pages: [], view: v.kind, ...(v.kind === "note" || v.kind === "map" || v.kind === "notebook" ? { path: v.path } : {}), ...notebookView() };
      }
      const sel = r.selection();
      return { ...readerView(r), ...notebookView(), ...(sel ? { selection: sel } : {}) };
    }),

    l.handle("navigate", async (p: { source: string; page: number; quote?: string } & QuoteHints) => {
      if (!p?.source) throw new ToolError("bad_request", "navigate needs a source");
      const r = await readerFor(p.source, p.page);
      const res = await r.navigate(p.page ?? 1, p.quote, { spot: true, prefix: p.prefix, suffix: p.suffix, rects: p.rects });
      if (res.rects?.length) bumpMarks();
      return { ok: true, page: res.page, ...(p.quote ? { found: !!res.rects?.length } : {}) };
    }),

    l.handle("highlight", async (p: { source: string; quote: string; page?: number; color?: string; note?: string } & QuoteHints) => {
      if (!p?.source || !p.quote) throw new ToolError("bad_request", "highlight needs source and quote");
      const r = await readerFor(p.source, p.page);
      const res = await r.resolve(p.page ?? r.currentPage(), p.quote, { prefix: p.prefix, suffix: p.suffix, rects: p.rects });
      if (res.page === null || !res.rects.length) return { ok: false, reason: res.status === "ambiguous" ? "ambiguous" : "not_found" };
      const id = newId("ann");
      const record = {
        kind: "ai", color: p.color ?? "violet",
        anchor: { page: res.page, quote: p.quote, ...(p.prefix ? { prefix: p.prefix } : {}), ...(p.suffix ? { suffix: p.suffix } : {}), rects: res.rects },
        ...(p.note ? { comment: p.note } : {}),
        created: nowIso(), author: "ai",
      };
      await api.records(project, annotationsFile(p.source), [{ op: "add", id, record }]);
      bumpMarks(id);
      return { ok: true, annotation_id: id };
    }),

    l.handle("annotate", async (p: { source: string; items: AnnItem[] }) => {
      if (!p?.source || !Array.isArray(p.items)) throw new ToolError("bad_request", "annotate needs source and items");
      const r = await readerFor(p.source, p.items[0] ? annRefs(p.items[0])[0]?.page : undefined);
      const missing: unknown[] = [];
      const ok: (AnnItem & { id: string })[] = [];
      const targets: { page: number; rects: [number, number, number, number][] }[] = [];
      for (const it of p.items) {
        const refs = annRefs(it).filter((x) => x && x.quote);
        if (!refs.length) { missing.push(it); continue; }
        let found = true;
        for (const ref of refs) {
          const res = await r.resolve(ref.page, ref.quote);
          if (res.page === null || !res.rects.length) { found = false; missing.push(ref); }
          else targets.push({ page: res.page, rects: res.rects });
        }
        if (found) ok.push({ ...it, id: newId("a") });
      }
      readerState.set((s) => ({ ...s, anns: { ...s.anns, [p.source]: [...(s.anns[p.source] ?? []), ...ok] } }));
      if (targets.length) { r.reveal(targets); bumpMarks(); }
      return { ok: true, ...(missing.length ? { missing } : {}) };
    }),

    l.handle("clear_annotations", (p: { source: string }) => {
      readerState.set((s) => ({ ...s, anns: { ...s.anns, [p.source]: [] }, spots: { ...s.spots, [p.source]: null } }));
      return { ok: true };
    }),
  ];
  return () => offs.forEach((f) => f());
}

/** Keep the server's view_state for this connection current (shown in devices; used by the tutor). */
export function reportViewState() {
  const r = activeReader();
  const project = ws.get().project;
  if (!project) return;
  live(project).setViewState(r ? { ...readerView(r), ...notebookView() } : { view: activePane().view.kind, ...notebookView() });
}

/** The notebook the learner has open (spec 13 §Stage 2): the focused tab's, else one on screen. The editor runs on
 *  another origin, so which cell they look at is not known here. */
function notebookView() {
  const a = activePane().view;
  const v = a.kind === "notebook" ? a : shownTabs().find((t) => t.view.kind === "notebook")?.view;
  return v?.kind === "notebook" ? { notebook: { path: v.path } } : {};
}

/** The reader part of get_view_state / view_state (contract 11): page, visible pages and regions, active highlight. */
function readerView(r: ReaderHandle) {
  const act = r.activeAnnotation();
  return {
    source: r.source, page: r.currentPage(), visible_pages: r.visiblePages(), visible: r.visibleRegions(),
    ...(act ? { active_annotation: { ...act, quote: act.quote.slice(0, 2000) } } : {}),
  };
}
