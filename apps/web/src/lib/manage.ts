// Rename and delete for books, notes, maps, folders, chats and projects (ui-v4 ⋯ menus). Deletes are one commit on the
// server, so Undo restores exactly what was deleted (POST /restore); renames are small edits.
import { api, ApiError } from "./api";
import { assetsDir, inkPaths, parseNote, serializeNote } from "./notes";
import { device } from "./host";
import { toast } from "./toast";

const P = (p: string) => `/api/p/${encodeURIComponent(p)}`;
async function call<T>(method: string, url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method, credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Device": device }, body: JSON.stringify(body) });
  if (!r.ok) {
    let msg = `${method} ${url}: ${r.status}`;
    try { const d = await r.json(); if (typeof d?.detail === "string") msg = d.detail; } catch { /* not json */ }
    throw new ApiError(r.status, msg);
  }
  return (await r.json()) as T;
}

export const trash = (project: string, paths: string[]) => call<{ commit: string; files: string[] }>("POST", `${P(project)}/trash`, { paths });
export const restore = (project: string, commit: string) => call<{ commit: string; files: string[] }>("POST", `${P(project)}/restore`, { commit });
export const move = (project: string, from: string, to: string) => call<{ commit: string }>("POST", `${P(project)}/move`, { from, to });

/** Delete with an Undo toast. `paths`: files, or folders ending in "/". */
export async function deleteWithUndo(project: string, paths: string[], label: string, after?: () => void) {
  try {
    const r = await trash(project, paths);
    after?.();
    toast(`Deleted “${label}”`, {
      action: { label: "Undo", run: () => { restore(project, r.commit).then(() => toast(`Restored “${label}”`)).catch((e) => toast(`Could not restore: ${(e as Error).message}`)); } },
    });
  } catch (e) { toast(`Could not delete “${label}”: ${(e as Error).message}`); }
}

export const bookPaths = (id: string) => [`sources/${id}/`, `annotations/${id}.jsonl`, `ink/${id}/`, `bookmarks/${id}.json`];
export function notePaths(path: string) {
  const ink = inkPaths(path);
  return [path, assetsDir(path) + "/", ink.png, ink.json, path.replace(/\.md$/, ".pkdrawing")];
}

export async function renameBook(project: string, id: string, title: string) {
  await call("PATCH", `${P(project)}/sources/${encodeURIComponent(id)}`, { title });
}
// Book folders on Home: a `folder` field in source.json (files never move); sources/folders.json keeps empty ones.
/** Move a book into a folder ("" = the top level). */
export async function moveBook(project: string, id: string, folder: string) {
  await call("PATCH", `${P(project)}/sources/${encodeURIComponent(id)}`, { folder: folder || null });
}
export async function bookFolders(project: string) {
  const r = await fetch(`${P(project)}/book-folders`, { credentials: "same-origin" });
  if (!r.ok) throw new ApiError(r.status, `book folders: ${r.status}`);
  return ((await r.json()) as { folders: string[] }).folders;
}
export const createBookFolder = (project: string, name: string) => call<{ name: string; folders: string[] }>("POST", `${P(project)}/book-folders`, { name });
export const renameBookFolder = (project: string, name: string, to: string) => call<{ name: string; folders: string[] }>("PATCH", `${P(project)}/book-folders/${encodeURIComponent(name)}`, { name: to });
export async function deleteBookFolder(project: string, name: string) {
  const r = await fetch(`${P(project)}/book-folders/${encodeURIComponent(name)}`, { method: "DELETE", credentials: "same-origin", headers: { "X-Device": device } });
  if (r.ok) return;
  let msg = `could not delete (${r.status})`;
  try { const d = await r.json(); if (typeof d?.detail === "string") msg = d.detail; } catch { /* not json */ }
  throw new ApiError(r.status, msg);
}
// A book's language (the pronunciations of its highlights): `lang` in source.json; unset, the server guesses it.
/** Set the book's language ("" = guess it from the text again). */
export async function setBookLang(project: string, id: string, lang: string) {
  await call("PATCH", `${P(project)}/sources/${encodeURIComponent(id)}`, { lang: lang || null });
}
export async function bookLang(project: string, id: string) {
  const r = await fetch(`${P(project)}/sources/${encodeURIComponent(id)}/lang`, { credentials: "same-origin" });
  if (!r.ok) throw new ApiError(r.status, `book language: ${r.status}`);
  return (await r.json()) as { lang: string; guessed: boolean };
}
export async function renameProject(project: string, title: string) {
  await call("PATCH", `/api/projects/${encodeURIComponent(project)}`, { title });
}
export async function renameChat(project: string, id: string, title: string) {
  await call("PATCH", `${P(project)}/chats/${encodeURIComponent(id)}`, { title });
}
/** A note's title lives in its frontmatter (the file name stays, so links to it keep working). */
export async function renameNote(project: string, path: string, title: string) {
  for (let i = 0; i < 3; i++) {
    const cur = await api.read(project, path);
    if (!cur) throw new Error("note not found");
    const doc = parseNote(cur.text);
    try { await api.write(project, path, serializeNote({ ...doc, meta: { ...doc.meta, title } }), cur.sha, "text/markdown"); return; } catch (e) { if (i === 2) throw e; }
  }
}
/** A map's title lives in its `lh.title` (the file name stays). */
export async function renameMap(project: string, path: string, title: string) {
  for (let i = 0; i < 3; i++) {
    const cur = await api.read(project, path);
    if (!cur) throw new Error("map not found");
    const j = JSON.parse(cur.text);
    j.lh = { ...(j.lh ?? {}), title };
    try { await api.write(project, path, JSON.stringify(j), cur.sha, "application/json"); return; } catch (e) { if (i === 2) throw e; }
  }
}
