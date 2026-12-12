// lh:// links (contract §Chat, §Maps): lh://source/<id>?page=N&q=<quote>, lh://note/<path>, lh://map/<path>,
// lh://notebook/notebooks/<slug>.py (also lh://notebook/<slug>.py and lh://notebook/<slug>; spec 13 §Stage 2).
// Paths are accepted relative to notes/ or maps/ or as full workspace paths, with or without the extension.
import { notebookPath } from "./nbpath";
import { mapPath, notePath } from "./router";

export type LhTarget =
  | { kind: "source"; source: string; page: number; quote?: string }
  | { kind: "note"; path: string }
  | { kind: "map"; path: string }
  | { kind: "notebook"; path: string };

export function parseLh(url: string | null | undefined): LhTarget | null {
  if (!url) return null;
  const m = /^lh:\/\/(source|note|map|notebook)\/([^?#]+)(?:\?([^#]*))?/.exec(url.trim());
  if (!m) return null;
  const rest = m[2].split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } }).join("/");
  if (m[1] === "source") {
    const q = new URLSearchParams(m[3] ?? "");
    const page = Math.max(1, parseInt(q.get("page") ?? "1", 10) || 1);
    return { kind: "source", source: rest, page, quote: q.get("q") || undefined };
  }
  if (m[1] === "note") return { kind: "note", path: notePath(rest) };
  if (m[1] === "notebook") return { kind: "notebook", path: notebookPath(rest) };
  return { kind: "map", path: mapPath(rest) };
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export function lhSource(source: string, page: number, quote?: string) {
  return `lh://source/${encodeURIComponent(source)}?page=${page}${quote ? `&q=${encodeURIComponent(quote)}` : ""}`;
}
export const lhNote = (path: string) => `lh://note/${encPath(path.replace(/^notes\//, ""))}`;
export const lhMap = (path: string) => `lh://map/${encPath(path.replace(/^maps\//, ""))}`;
export const lhNotebook = (path: string) => `lh://notebook/${encPath(notebookPath(path))}`;
export function lhFor(t: LhTarget) {
  return t.kind === "source" ? lhSource(t.source, t.page, t.quote) : t.kind === "note" ? lhNote(t.path) : t.kind === "notebook" ? lhNotebook(t.path) : lhMap(t.path);
}
