import type { ReactNode } from "react";
import type { InkStroke } from "@/components/editor/InkOverlay";
export type Color = "yellow" | "green" | "blue" | "pink";
export type Rect = [number, number, number, number]; // x, y, w, h as fractions of the page
export type Highlight = { id: string; page: number; rects: Rect[]; color: Color; note: string; text: string; author: "you" | "tutor"; created: number };

// A note: one block document. It can be anchored to a spot in the book (a passage or just a place in the margin)
// and lives in a folder.
export type Anchor = { book: string; page: number; y: number; quote?: string; rects?: Rect[] };
export type Note = { id: string; title: string; html: string; ink?: InkStroke[]; folder: string | null; anchor: Anchor | null; author: "you" | "tutor"; created: number };
export type Folder = { id: string; name: string; parent: string | null };

export type Quote = { text: string; page: number };
export type ChatItem = { id: string; role: "user" | "tutor" | "action" | "step"; content?: ReactNode; quotes?: Quote[]; undo?: () => void; undone?: boolean; step?: number; suggestions?: string[] };
export type Chat = { id: string; title: string; created: number; items: ChatItem[] };

// AI annotations refer to text only; the reader computes the geometry from the text layer.
export type QuoteRef = { page: number; text: string };
export type Ann =
  | { id: string; kind: "arrow"; from: QuoteRef; to: QuoteRef; label?: string }
  | { id: string; kind: "bracket"; at: QuoteRef; through?: string; label?: string }
  | { id: string; kind: "underline"; at: QuoteRef }
  | { id: string; kind: "margin"; at: QuoteRef; text: string };

type DOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type AnnSpec = DOmit<Ann, "id">;

export type View = "home" | "book" | "note" | "map";
export type Place = { view: View; ref?: string; title: string };

export const COLOR_BG: Record<Color, string> = { yellow: "var(--color-hl-yellow)", green: "var(--color-hl-green)", blue: "var(--color-hl-blue)", pink: "var(--color-hl-pink)" };
export const COLOR_SWATCH: Record<Color, string> = { yellow: "#facc15", green: "#4ade80", blue: "#60a5fa", pink: "#f472b6" };
