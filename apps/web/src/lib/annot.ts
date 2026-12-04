// Geometry for the tutor's page annotations. The tutor only names passages; the reader resolves them to glyph
// rects (pt, [x1, y1, x2, y2]) and these helpers turn them into pixel shapes at the current zoom.
import type { Rect } from "./glyphs";

export type Box = { l: number; t: number; r: number; b: number; cx: number; cy: number };

export function bbox(rects: Rect[], zoom: number, padX = 4, padY = 2, dx = 0, dy = 0): Box {
  let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
  for (const [x1, y1, x2, y2] of rects) { l = Math.min(l, x1); t = Math.min(t, y1); r = Math.max(r, x2); b = Math.max(b, y2); }
  const box = { l: l * zoom - padX + dx, t: t * zoom - padY + dy, r: r * zoom + padX + dx, b: b * zoom + padY + dy };
  return { ...box, cx: (box.l + box.r) / 2, cy: (box.t + box.b) / 2 };
}

/** An arrow from the right edge of box a to the right edge of box b, curving through the right margin. */
export function marginArrow(a: Box, b: Box, edge: number) {
  // start and end at the text column's edge (not across the rest of the line), unless the passage reaches it
  const sx = Math.max(a.r + 2, edge - 6), sy = a.cy, ex = Math.max(b.r + 3, edge - 10), ey = b.cy;
  const dy = Math.abs(ey - sy);
  const x0 = Math.max(a.r, b.r, edge) + 4;
  const k = Math.min(56, 14 + dy * 0.08) / 0.75;
  const f = (n: number) => n.toFixed(1);
  const d = `M ${f(sx)} ${f(sy)} L ${f(x0)} ${f(sy)} C ${f(x0 + k)} ${f(sy)}, ${f(x0 + k)} ${f(ey)}, ${f(x0)} ${f(ey)} L ${f(ex)} ${f(ey)}`;
  return { d, apex: { x: x0 + 0.75 * k, y: (sy + ey) / 2 } };
}

/** An arrow between passages on the two pages of a spread: straight across the gutter, arching a little. */
export function gutterArrow(a: Box, b: Box) {
  const ltr = a.cx < b.cx;
  const sx = ltr ? a.r + 2 : a.l - 2, ex = ltr ? b.l - 3 : b.r + 3, sy = a.cy, ey = b.cy;
  const lift = Math.min(64, 18 + Math.abs(ex - sx) * 0.1);
  const top = Math.min(sy, ey) - lift;
  const f = (n: number) => n.toFixed(1);
  const d = `M ${f(sx)} ${f(sy)} C ${f(sx + (ex - sx) * 0.3)} ${f(top)}, ${f(sx + (ex - sx) * 0.7)} ${f(top)}, ${f(ex)} ${f(ey)}`;
  return { d, apex: { x: (sx + ex) / 2, y: 0.125 * (sy + ey) + 0.75 * top } };
}

/** A brace on the left of the lines it spans (or on their right, mirrored, when its label goes there). */
export function bracePath(box: Box, side: "left" | "right" = "left") {
  const s = side === "left" ? 1 : -1;
  const x = side === "left" ? box.l - 6 : box.r + 6, t = box.t, b = box.b, m = (t + b) / 2, k = Math.min(6, (b - t) / 4);
  return { d: `M ${x + 6 * s} ${t} Q ${x} ${t} ${x} ${t + k} L ${x} ${m - k} Q ${x} ${m} ${x - 6 * s} ${m} Q ${x} ${m} ${x} ${m + k} L ${x} ${b - k} Q ${x} ${b} ${x + 6 * s} ${b}`, tip: { x: x - 6 * s, y: m } };
}

/** A label beside a mark: where it goes, which way it runs, and its lines (wrapped to the room there). */
export type LabelSpot = { x: number; anchor: "start" | "end"; lines: string[]; side: "left" | "right" };
/** One side a label can go: `x` is where the label starts (right side) or ends (left side); `room` the width free. */
export type LabelSide = { x: number; room: number };

let mctx: CanvasRenderingContext2D | null | undefined;
export const labelFont = (size: number) => `italic ${size}px Inter, sans-serif`;
export function textWidth(s: string, font: string) {
  if (mctx === undefined) mctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!mctx) return s.length * 7;
  mctx.font = font;
  return mctx.measureText(s).width;
}

/** Greedy word wrap to `max` px (a word longer than that keeps a line of its own). */
export function wrapText(text: string, max: number, font: string): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && textWidth(next, font) > max) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

const MIN_ROOM = 64, MAX_LINES = 3;
/**
 * Place a label so it stays on screen (the viewer can't scroll past the content's left edge, and in a spread the
 * other page is right next to this one): one line on the preferred side if it fits, else wrapped there (up to
 * 3 lines), else the same on the other side, else wrapped on the roomier side.
 */
export function fitLabel(text: string, font: string, pref: "left" | "right", sides: { left: LabelSide; right: LabelSide }): LabelSpot {
  const order: ("left" | "right")[] = pref === "left" ? ["left", "right"] : ["right", "left"];
  const spot = (side: "left" | "right", lines: string[]): LabelSpot => ({ x: sides[side].x, anchor: side === "left" ? "end" : "start", lines, side });
  const w = textWidth(text, font);
  const fits = (side: "left" | "right") => {
    const room = sides[side].room;
    if (w <= room) return [text];
    if (room < MIN_ROOM) return null;
    const lines = wrapText(text, room, font);
    return lines.length <= MAX_LINES && lines.every((l) => textWidth(l, font) <= room) ? lines : null;
  };
  for (const side of order) { const l = fits(side); if (l) return spot(side, l); }
  const best = sides.left.room > sides.right.room ? "left" : "right";
  return spot(best, wrapText(text, Math.max(sides[best].room, MIN_ROOM), font));
}

/** A slightly hand-drawn underline under each line. */
export function underlinePaths(rects: Rect[], zoom: number) {
  return rects.map(([x1, , x2, y2]) => {
    const l = x1 * zoom, r = x2 * zoom, b = y2 * zoom + 1.5;
    return `M ${l.toFixed(1)} ${b.toFixed(1)} Q ${((l + r) / 2).toFixed(1)} ${(b + 2.2).toFixed(1)} ${r.toFixed(1)} ${(b + 0.4).toFixed(1)}`;
  });
}
