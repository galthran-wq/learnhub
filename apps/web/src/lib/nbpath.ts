// Notebook paths (no imports: the router and lh:// links use these).
/** "notebooks/x.py" from "notebooks/x.py", "x.py" or "x" (links and tool records use the full path). */
export function notebookPath(s: string) {
  const n = s.replace(/^\/+/, "").replace(/^notebooks\//, "").replace(/\.py$/, "");
  return `notebooks/${n}.py`;
}
export const notebookSlug = (path: string) => path.replace(/^notebooks\//, "").replace(/\.py$/, "");
/** "Graph intro" from a slug, until the list has its real title. */
export const notebookTitleFromPath = (path: string) => { const s = notebookSlug(path).replace(/[_-]+/g, " ").trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
