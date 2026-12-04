import type { ReactNode } from "react";
import type { InkStroke } from "@/components/editor/InkOverlay";
export type Color = "yellow" | "green" | "blue" | "pink";
export type Rect = [number, number, number, number]; // x, y, w, h as fractions of the page
export type Highlight = { id: string; page: number; rects: Rect[]; color: Color; note: string; text: string; author: "you" | "tutor"; created: number };
export type Note = { id: string; title: string; meta: string; html: string; page?: number; markerY?: number; mine?: boolean; excerpt?: string; kind?: "note" | "walkthrough" | "notebook"; chapter?: string; ink?: InkStroke[] };
export type ChatItem = { id: string; role: "user" | "tutor" | "action" | "step"; content: ReactNode; quotes?: Quote[]; undo?: () => void; undone?: boolean };
export type Quote = { text: string; page: number };

// AI drawing on a page, in page fractions
export type Drawing =
  | { id: string; page: number; kind: "circle"; rect: Rect; label?: string }
  | { id: string; page: number; kind: "arrow"; from: [number, number]; to: [number, number]; label?: string };

// the one card the tutor shows in the margin next to a passage
export type Card = {
  id: string;
  kind: "ask" | "answer" | "step";
  page: number;
  y: number; // fraction of page height
  quotes?: Quote[];
  title?: string;
  body?: ReactNode;
  suggestions?: string[];
  actions?: { label: string; run: () => void; primary?: boolean }[];
  busy?: boolean;
};

export type View = "home" | "book" | "note" | "map" | "notebook";
export type Place = { view: View; ref?: string; title: string };

export const COLOR_BG: Record<Color, string> = { yellow: "var(--color-hl-yellow)", green: "var(--color-hl-green)", blue: "var(--color-hl-blue)", pink: "var(--color-hl-pink)" };
export const COLOR_SWATCH: Record<Color, string> = { yellow: "#facc15", green: "#4ade80", blue: "#60a5fa", pink: "#f472b6" };
