// Printed page labels (pdf.js getPageLabels: "xii", "17"). Everything internal (URLs, anchors, the tutor's tools)
// keeps the PDF index; labels are converted at the display layer only. Cached per source (memory + localStorage),
// so chips and the back pill can show "p. 17" even before the book is open again.
import { createStore, useStore } from "./store";

export const pageLabels = createStore<Record<string, string[] | null>>({});
const KEY = (id: string) => `lh.labels.${id}`;

export function setLabels(source: string, labels: string[] | null) {
  const clean = labels && labels.some((l, i) => l !== String(i + 1)) ? labels : null; // identity labels: nothing to show
  pageLabels.set((m) => ({ ...m, [source]: clean }));
  try { if (clean) localStorage.setItem(KEY(source), JSON.stringify(clean)); else localStorage.removeItem(KEY(source)); } catch { /* full */ }
}
function get(source: string): string[] | null {
  const m = pageLabels.get();
  if (source in m) return m[source];
  let v: string[] | null = null;
  try { v = JSON.parse(localStorage.getItem(KEY(source)) ?? "null"); } catch { /* bad */ }
  m[source] = Array.isArray(v) ? v : null;
  return m[source];
}

/** The printed label of PDF page n ("17", "xii"), or the index when the book has none. */
export function pageLabel(source: string | undefined, n: number): string {
  if (!source) return String(n);
  const l = get(source)?.[n - 1];
  return l && l.trim() ? l : String(n);
}
/** True when the printed label differs from the index (then the index is shown beside it). */
export const hasLabel = (source: string, n: number) => pageLabel(source, n) !== String(n);

/** The PDF index for what was typed in the page field: a printed label first ("17", "xii"), else an index. */
export function fromLabel(source: string, text: string, numPages: number): number | null {
  const t = text.trim().replace(/^p\.?\s*/i, "");
  if (!t) return null;
  const ls = get(source);
  if (ls) {
    const i = ls.findIndex((l) => l.toLowerCase() === t.toLowerCase());
    if (i >= 0) return i + 1;
  }
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, numPages) : null;
}

/** Re-render when labels arrive. */
export const useLabels = (source: string | undefined) => useStore(pageLabels, (m) => (source ? m[source] : undefined));
