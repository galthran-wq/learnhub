import type { ReactNode } from "react";
export type Color = "yellow" | "green" | "blue" | "pink";
export type Rect = [number, number, number, number]; // x, y, w, h as fractions of the page
export type Highlight = { id: string; page: number; rects: Rect[]; color: Color; note: string; text: string; author: "you" | "tutor" };
export type Note = { id: string; title: string; meta: string; body: ReactNode; page?: number; markerY?: number; mine?: boolean };
export type Tab = { id: string; kind: "book" | "note" | "map"; title: string; ref?: string };
export type ChatItem = { id: string; role: "user" | "tutor" | "action"; content: ReactNode; quote?: { text: string; page: number }; undo?: () => void; undone?: boolean };
export const COLOR_BG: Record<Color, string> = { yellow: "var(--color-hl-yellow)", green: "var(--color-hl-green)", blue: "var(--color-hl-blue)", pink: "var(--color-hl-pink)" };
export const COLOR_SWATCH: Record<Color, string> = { yellow: "#facc15", green: "#4ade80", blue: "#60a5fa", pink: "#f472b6" };
