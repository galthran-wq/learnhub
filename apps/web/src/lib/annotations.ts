// annotations/<source>.jsonl: one W3C-style annotation per line (spec 02 §Anchor and annotation).
import type { Rect } from "./glyphs";
import type { Quote } from "./normalize";
import { appendLine, readText, writeText } from "./workspace";

export interface Annotation {
  id: string;
  source: string;
  author: "user" | "ai";
  kind: "highlight" | "comment" | "question";
  color: string;
  target: { page: number; quote: Quote; position?: { start: number; end: number }; rects?: Rect[] };
  body?: string;
  created: string;
}

const path = (source: string) => `annotations/${source}.jsonl`;

export async function loadAnnotations(source: string): Promise<Annotation[]> {
  const t = await readText(path(source));
  if (!t) return [];
  return t.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

let seq = 0;
export function newId() {
  return `ann_${Date.now().toString(36)}${(seq++).toString(36).padStart(3, "0")}`;
}

/** Keys in a fixed order so lines diff cleanly. */
export function annotationLine(a: Annotation): string {
  const { id, source, author, kind, color, target, body, created } = a;
  const t = { page: target.page, quote: { exact: target.quote.exact, prefix: target.quote.prefix ?? "", suffix: target.quote.suffix ?? "" }, position: target.position, rects: target.rects };
  return JSON.stringify({ id, source, author, kind, color, target: t, ...(body ? { body } : {}), created });
}

export async function addAnnotation(a: Annotation) {
  await appendLine(path(a.source), annotationLine(a));
}

export async function removeAnnotation(source: string, id: string) {
  const all = await loadAnnotations(source);
  await writeText(path(source), all.filter((a) => a.id !== id).map(annotationLine).join("\n") + (all.length > 1 ? "\n" : ""));
}
