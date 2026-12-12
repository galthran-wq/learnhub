// A minimal history router for the contract's routes (11 §Web app routes).
import { useSyncExternalStore } from "react";
import { notebookPath, notebookSlug } from "./nbpath";

export type Route =
  | { name: "login" }
  | { name: "projects" }
  | { name: "settings" }
  | { name: "project"; project: string }
  | { name: "read"; project: string; source: string; page?: number }
  | { name: "note"; project: string; path: string }
  | { name: "map"; project: string; path: string }
  | { name: "notebook"; project: string; path: string }
  | { name: "collection"; project: string; collection: string }
  | { name: "chat"; project: string; chatId?: string };

const dec = (s: string) => s.split("/").map(decodeURIComponent).join("/");
const enc = (s: string) => s.split("/").map(encodeURIComponent).join("/");

export function parse(pathname: string, search = ""): Route {
  const q = new URLSearchParams(search);
  if (pathname === "/login") return { name: "login" };
  if (/^\/settings\/?$/.test(pathname)) return { name: "settings" };
  const m = /^\/p\/([^/]+)(?:\/(read|notes|maps|notebooks|collections|chat)(?:\/(.*))?)?\/?$/.exec(pathname);
  if (!m) return { name: "projects" };
  const project = decodeURIComponent(m[1]);
  const rest = m[3] ? dec(m[3]) : "";
  switch (m[2]) {
    case "read": return rest ? { name: "read", project, source: rest, page: q.get("page") ? Number(q.get("page")) : undefined } : { name: "project", project };
    case "notes": return rest ? { name: "note", project, path: notePath(rest) } : { name: "project", project };
    case "maps": return rest ? { name: "map", project, path: mapPath(rest) } : { name: "project", project };
    case "notebooks": return rest ? { name: "notebook", project, path: notebookPath(rest) } : { name: "project", project };
    case "collections": return rest ? { name: "collection", project, collection: rest } : { name: "project", project };
    case "chat": return { name: "chat", project, chatId: rest || undefined };
    default: return { name: "project", project };
  }
}

/** Workspace path of a note from a route or link path: "rec/base" | "rec/base.md" | "notes/rec/base.md" → "notes/rec/base.md". */
// the tutor's own notes (decision 0024) live outside notes/ and keep their path
const TUTOR_NOTE = /^(PROJECT\.md$|(plans|guides|memory)\/)/;
export function notePath(p: string) {
  const s = p.replace(/^\/+/, "");
  if (TUTOR_NOTE.test(s)) return s.endsWith(".md") ? s : s + ".md";
  const n = s.replace(/^notes\//, "");
  return "notes/" + (n.endsWith(".md") ? n : n + ".md");
}
export function mapPath(p: string) {
  const s = p.replace(/^\/+/, "").replace(/^maps\//, "");
  return "maps/" + (s.endsWith(".excalidraw") ? s : s + ".excalidraw");
}

export function href(r: Route): string {
  const p = (r as { project?: string }).project ? `/p/${encodeURIComponent((r as { project: string }).project)}` : "";
  switch (r.name) {
    case "login": return "/login";
    case "projects": return "/";
    case "settings": return "/settings";
    case "project": return p;
    case "read": return `${p}/read/${encodeURIComponent(r.source)}${r.page ? `?page=${r.page}` : ""}`;
    case "note": return `${p}/notes/${enc(r.path.replace(/^notes\//, ""))}`;
    case "map": return `${p}/maps/${enc(r.path.replace(/^maps\//, ""))}`;
    case "notebook": return `${p}/notebooks/${enc(notebookSlug(r.path))}`;
    case "collection": return `${p}/collections/${encodeURIComponent(r.collection)}`;
    case "chat": return `${p}/chat${r.chatId ? "/" + encodeURIComponent(r.chatId) : ""}`;
  }
}

const ls = new Set<() => void>();
let current = location.pathname + location.search;
addEventListener("popstate", () => { current = location.pathname + location.search; ls.forEach((l) => l()); });

export function go(to: Route | string, opts: { replace?: boolean } = {}) {
  const url = typeof to === "string" ? to : href(to);
  if (url === location.pathname + location.search) return;
  history[opts.replace ? "replaceState" : "pushState"](null, "", url);
  current = location.pathname + location.search;
  ls.forEach((l) => l());
}

export function useRoute(): Route {
  const url = useSyncExternalStore((l) => { ls.add(l); return () => { ls.delete(l); }; }, () => current);
  const [path, search] = [url.split("?")[0], url.includes("?") ? "?" + url.split("?")[1] : ""];
  return parse(path, search);
}
