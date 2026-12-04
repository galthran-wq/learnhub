// Creating and moving notes (whole-file writes with version checks; a move is create + delete).
import { api, Conflict } from "./api";
import { assetsDir, inkPaths, newNotePath, newNoteText, type NoteAnchor } from "./notes";

export async function createNote(project: string, existing: Set<string>, opts: { folder?: string; title: string; anchor?: NoteAnchor; body?: string }) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const path = newNotePath(existing, opts.folder ?? "", opts.title);
    try {
      await api.write(project, path, newNoteText(opts.title, { anchor: opts.anchor, body: opts.body }), null, "text/markdown");
      return path;
    } catch (e) {
      if (e instanceof Conflict) { existing = new Set([...existing, path]); continue; }
      throw e;
    }
  }
  throw new Error("could not find a free note name");
}

export async function createFolder(project: string, folder: string) {
  try { await api.write(project, `notes/${folder}/.keep`, "", null, "text/plain"); } catch (e) { if (!(e instanceof Conflict)) throw e; }
}

/** Move a note (with its assets and ink) into another folder. Returns the new path. */
export async function moveNote(project: string, path: string, folder: string, existing: Set<string>) {
  const slug = path.split("/").pop()!;
  let target = `notes/${folder ? folder + "/" : ""}${slug}`;
  if (target === path) return path;
  for (let i = 2; existing.has(target); i++) target = `notes/${folder ? folder + "/" : ""}${slug.replace(/\.md$/, "")}-${i}.md`;
  const cur = await api.read(project, path);
  if (!cur) throw new Error("note not found");
  // binary companions first (assets dir, ink files), then the note, then remove the old files
  const companions = (await api.tree(project, assetsDir(path) + "/")).map((e) => e.path);
  const ink = inkPaths(path);
  for (const extra of [ink.png, ink.json, path.replace(/\.md$/, ".pkdrawing")]) companions.push(extra);
  const moved: { from: string; sha: string }[] = [];
  for (const from of companions) {
    const b = await api.readBlob(project, from);
    if (!b) continue;
    const to = target.replace(/\.md$/, "") + from.slice(path.replace(/\.md$/, "").length);
    await api.write(project, to, b.blob, null).catch((e) => { if (!(e instanceof Conflict)) throw e; });
    moved.push({ from, sha: b.sha });
  }
  const oldSlug = slug.replace(/\.md$/, ""), newSlug = target.split("/").pop()!.replace(/\.md$/, "");
  const text = oldSlug === newSlug ? cur.text : cur.text.split(`](${oldSlug}.assets/`).join(`](${newSlug}.assets/`);
  await api.write(project, target, text, null, "text/markdown");
  await api.remove(project, path, cur.sha);
  for (const m of moved) await api.remove(project, m.from, m.sha).catch(() => {});
  return target;
}
