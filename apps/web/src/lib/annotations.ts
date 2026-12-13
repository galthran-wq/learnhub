// annotations/<source>.jsonl (contract §Annotations): one record per line, written with record ops.
import type { Rect } from "./glyphs";

export type Color = "yellow" | "green" | "blue" | "pink";
export interface Annotation {
  id: string;
  kind: "highlight" | "ai";
  color: Color | string;
  anchor: { page: number; quote: string; prefix?: string; suffix?: string; rects?: Rect[] };
  comment?: string;
  note?: string;
  /** Played once: the highlight has a pronunciation (its quote read aloud in `lang`, the book's language then). */
  pronounce?: { lang?: string };
  created: string;
  author: "you" | "ai";
}
export const annotationsFile = (source: string) => `annotations/${source}.jsonl`;
export const COLORS: Color[] = ["yellow", "green", "blue", "pink"];
export const COLOR_BG: Record<string, string> = { yellow: "var(--color-hl-yellow)", green: "var(--color-hl-green)", blue: "var(--color-hl-blue)", pink: "var(--color-hl-pink)" };
export const COLOR_SWATCH: Record<string, string> = { yellow: "#facc15", green: "#4ade80", blue: "#60a5fa", pink: "#f472b6" };

/** Transient page annotations from the tutor (contract §Client tools, annotate). */
export type QuoteRef = { page: number; quote: string };
export type AnnItem =
  | { kind: "arrow"; from: QuoteRef; to: QuoteRef; label?: string }
  | { kind: "brace"; span: QuoteRef; label?: string }
  | { kind: "underline"; span: QuoteRef }
  | { kind: "margin_note"; at: QuoteRef; text: string };
export type Ann = AnnItem & { id: string };

export function annRefs(a: AnnItem): QuoteRef[] {
  switch (a.kind) {
    case "arrow": return [a.from, a.to];
    case "brace": case "underline": return [a.span];
    case "margin_note": return [a.at];
  }
}
