// Geometry for AI annotations. The AI only names passages; these helpers turn the passages'
// text-layer rects (fractions of the page) into pixel shapes at the current zoom.
import type { Rect } from "@/types";

export type Box = { l: number; t: number; r: number; b: number; cx: number; cy: number };

export function bbox(rects: Rect[], w: number, h: number, padX = 4, padY = 2, dx = 0, dy = 0): Box {
  let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
  for (const [x, y, rw, rh] of rects) { l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x + rw); b = Math.max(b, y + rh); }
  const box = { l: l * w - padX + dx, t: t * h - padY + dy, r: r * w + padX + dx, b: b * h + padY + dy };
  return { ...box, cx: (box.l + box.r) / 2, cy: (box.t + box.b) / 2 };
}

// An arrow from the right edge of box a to the right edge of box b: straight out to the text column's edge,
// a curve through the right margin, then straight in to b. `edge` is the x of the column's right edge.
export function marginArrow(a: Box, b: Box, edge: number) {
  const sx = a.r + 2, sy = a.cy, ex = b.r + 3, ey = b.cy;
  const dy = Math.abs(ey - sy);
  const x0 = Math.max(a.r, b.r, edge) + 4;
  const k = Math.min(56, 14 + dy * 0.08) / 0.75; // control offset; the curve's apex sits at x0 + 0.75k
  const f = (n: number) => n.toFixed(1);
  const d = `M ${f(sx)} ${f(sy)} L ${f(x0)} ${f(sy)} C ${f(x0 + k)} ${f(sy)}, ${f(x0 + k)} ${f(ey)}, ${f(x0)} ${f(ey)} L ${f(ex)} ${f(ey)}`;
  return { d, apex: { x: x0 + 0.75 * k, y: (sy + ey) / 2 } };
}

// A brace on the left of the lines it spans.
export function bracePath(box: Box) {
  const x = box.l - 6, t = box.t, b = box.b, m = (t + b) / 2, k = Math.min(6, (b - t) / 4);
  return { d: `M ${x + 6} ${t} Q ${x} ${t} ${x} ${t + k} L ${x} ${m - k} Q ${x} ${m} ${x - 6} ${m} Q ${x} ${m} ${x} ${m + k} L ${x} ${b - k} Q ${x} ${b} ${x + 6} ${b}`, tip: { x: x - 6, y: m } };
}

// A slightly hand-drawn underline under each line.
export function underlinePaths(rects: Rect[], w: number, h: number) {
  return rects.map(([x, y, rw, rh]) => {
    const l = x * w, r = (x + rw) * w, b = (y + rh) * h + 1.5;
    return `M ${l.toFixed(1)} ${b.toFixed(1)} Q ${((l + r) / 2).toFixed(1)} ${(b + 2.2).toFixed(1)} ${r.toFixed(1)} ${(b + 0.4).toFixed(1)}`;
  });
}
