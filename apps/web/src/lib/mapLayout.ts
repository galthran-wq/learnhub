// Placement for AI-added map elements: existing elements never move; a new box goes to the nearest
// free spot (with a margin) around a target point, searched on rings of growing radius.
export const GAP = 16; // min free space between boxes

export interface Box { x: number; y: number; w: number; h: number }
export const boxesHit = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Grid of buckets so each candidate checks only nearby boxes. */
export class BoxIndex {
  private cells = new Map<string, Box[]>();
  constructor(boxes: Box[] = [], private cell = 256) { boxes.forEach((b) => this.add(b)); }
  private keys(b: Box) {
    const ks: string[] = [];
    for (let i = Math.floor((b.x - GAP) / this.cell); i <= Math.floor((b.x + b.w + GAP) / this.cell); i++)
      for (let j = Math.floor((b.y - GAP) / this.cell); j <= Math.floor((b.y + b.h + GAP) / this.cell); j++) ks.push(`${i},${j}`);
    return ks;
  }
  add(b: Box) { for (const k of this.keys(b)) (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(b); }
  free(b: Box) { for (const k of this.keys(b)) for (const o of this.cells.get(k) ?? []) if (boxesHit(b, o, GAP)) return false; return true; }
}

/** Free top-left position for a w x h box whose centre is as close as possible to (cx, cy). */
export function findSpot(index: BoxIndex, w: number, h: number, cx: number, cy: number) {
  const step = 20;
  for (let r = 0; r < 500; r++) {
    const cands: [number, number][] = [];
    if (r === 0) cands.push([0, 0]);
    else for (let i = -r; i <= r; i++) cands.push([i, -r], [i, r], [-r, i], [r, i]);
    cands.sort((a, b) => Math.hypot(a[0], a[1] * 1.3) - Math.hypot(b[0], b[1] * 1.3));
    for (const [i, j] of cands) {
      const b = { x: Math.round(cx - w / 2 + i * step), y: Math.round(cy - h / 2 + j * step), w, h };
      if (index.free(b)) return { x: b.x, y: b.y };
    }
  }
  throw new Error("no free spot");
}

export function overlapsAmong(boxes: (Box & { id: string })[], ids: Set<string>): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    if (!ids.has(boxes[i].id) && !ids.has(boxes[j].id)) continue;
    if (boxesHit(boxes[i], boxes[j], -0.001)) out.push([boxes[i].id, boxes[j].id]);
  }
  return out;
}
