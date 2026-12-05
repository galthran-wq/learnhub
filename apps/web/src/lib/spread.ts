// Reader layout: one page per row (single) or book spreads (two-up), scrolled or flipped a row at a time.
// Pure geometry, shared by the reader and its tests. Sizes are display page space in pt; results in CSS px.
import type { PageSize } from "./doc";

export type LayoutMode = "auto" | "single" | "two";
export type NavMode = "scroll" | "pages";
export interface ViewPrefs { layout: LayoutMode; cover: boolean; nav: NavMode }

export const GAP = 14; // px between rows
export const SPREAD_GAP = 20; // px between the two pages of a spread
export const PAD_TOP = 20;
export const PAD_X = 28;
export const GUTTER = 320; // the margin column for note cards (single page, wide panes)
export const MEASURE = 780; // fit width never makes a single page wider than this (a comfortable reading measure)
export const SIDE = 300; // each outer margin of a spread when cards fit beside it
const NARROW_SIDE = 60; // the room kept for compact cards when a spread's outer margins are narrow
const AUTO_MIN = 0.9; // Auto goes two-up only if each page still gets ≥ 0.9× its natural size
const HYST = 24; // px of hysteresis around the Auto threshold (scrollbars come and go)

const key = (project: string, source: string) => `lh.view.${project}.${source}`;

const DEFAULTS = "lh.readerDefaults";
/** The reader defaults from Settings (for books opened the first time). */
export function loadDefaults(): { layout: LayoutMode; nav: NavMode } {
  try { const d = JSON.parse(localStorage.getItem(DEFAULTS) ?? "null"); return { layout: d?.layout === "single" || d?.layout === "two" ? d.layout : "auto", nav: d?.nav === "pages" ? "pages" : "scroll" }; } catch { return { layout: "auto", nav: "scroll" }; }
}
export function saveDefaults(d: { layout: LayoutMode; nav: NavMode }) { try { localStorage.setItem(DEFAULTS, JSON.stringify(d)); } catch { /* private mode */ } }

export function loadPrefs(project: string, source: string, numPages: number): ViewPrefs {
  const dflt: ViewPrefs = { ...loadDefaults(), cover: numPages >= 40 };
  try {
    const p = JSON.parse(localStorage.getItem(key(project, source)) ?? "null") as Partial<ViewPrefs> | null;
    if (!p) return dflt;
    return {
      layout: p.layout === "single" || p.layout === "two" ? p.layout : "auto",
      cover: typeof p.cover === "boolean" ? p.cover : dflt.cover,
      nav: p.nav === "pages" ? "pages" : "scroll",
    };
  } catch { return dflt; }
}
export function savePrefs(project: string, source: string, p: ViewPrefs) {
  try { localStorage.setItem(key(project, source), JSON.stringify(p)); } catch { /* private mode */ }
}

/** Typical page size (the median), so one odd page doesn't decide the layout. */
export function typical(sizes: PageSize[]): PageSize {
  if (!sizes.length) return { w: 612, h: 792 };
  const ws = sizes.map((s) => s.w).sort((a, b) => a - b), hs = sizes.map((s) => s.h).sort((a, b) => a - b);
  return { w: ws[ws.length >> 1], h: hs[hs.length >> 1] };
}
export const isLandscape = (sizes: PageSize[]) => { const t = typical(sizes); return t.w > t.h * 1.05; };

/** Width a pane needs for Auto to pick two-up. */
export function autoThreshold(sizes: PageSize[]) {
  return Math.round(AUTO_MIN * 2 * typical(sizes).w + 2 * PAD_X + SPREAD_GAP + 2 * NARROW_SIDE);
}
/** Auto: two-up when each page of a spread still renders at about ≥ 0.9× in this pane; never for slides. */
export function autoTwoUp(sizes: PageSize[], width: number, prev?: boolean) {
  if (sizes.length < 2 || isLandscape(sizes)) return false;
  const t = autoThreshold(sizes);
  return width >= t + (prev === false ? HYST / 2 : prev === true ? -HYST / 2 : 0);
}

/** Rows of page numbers: [1], [2], … or spreads [1,2], [3,4] (pairs) or [1], [2,3], [4,5] (book cover). */
export function makeRows(n: number, two: boolean, cover: boolean): number[][] {
  const rows: number[][] = [];
  if (!two) { for (let p = 1; p <= n; p++) rows.push([p]); return rows; }
  let p = 1;
  if (cover && n > 1) rows.push([p++]);
  for (; p <= n; p += 2) rows.push(p + 1 <= n ? [p, p + 1] : [p]);
  return rows;
}

/** The outer margin per side for cards (0 = compact cards inside the page edge). */
export function sideFor(two: boolean, width: number, zoom: number, t: PageSize) {
  if (!two) return (width - t.w * zoom) / 2 - PAD_X >= 284 ? GUTTER : 0; // the page stays centred; cards only if they fit beside it
  return width - 2 * PAD_X - SPREAD_GAP - 2 * t.w * zoom >= 2 * SIDE - 4 ? SIDE : 0;
}

/** Fit zoom: the page width (scroll) or the whole page / spread (pages). */
export function fitZoom(o: { sizes: PageSize[]; two: boolean; nav: NavMode; width: number; height: number }) {
  const t = { w: Math.max(...o.sizes.map((s) => s.w), 1), h: Math.max(...o.sizes.map((s) => s.h), 1) };
  const clamp = (z: number) => Math.min(2.5, Math.max(0.3, z));
  if (!o.two) {
    const byW = Math.min(o.width - 2 * PAD_X, MEASURE) / t.w;
    if (o.nav === "scroll") return clamp(Math.max(0.5, byW));
    return clamp(Math.min(byW, (o.height - 2 * PAD_TOP) / t.h, 2));
  }
  const room = o.width - 2 * PAD_X - SPREAD_GAP;
  const wide = (room - 2 * SIDE) / (2 * t.w), narrow = (room - 2 * NARROW_SIDE) / (2 * t.w);
  const byW = wide >= AUTO_MIN ? wide : narrow; // outer margins for cards when the pages stay big enough
  if (o.nav === "scroll") return clamp(byW);
  return clamp(Math.min(byW, (o.height - 2 * PAD_TOP) / t.h, 2));
}

export interface Slot { n: number; top: number; left: number; w: number; h: number; side: "left" | "right" }
export interface Geometry {
  rows: number[][];
  rowOf: number[]; // page (1-based index) → row index
  rowTop: number[]; // px, content coordinates
  rowH: number[];
  tops: number[]; // per page (0-based), px
  lefts: number[]; // per page (0-based), px
  sides: ("left" | "right")[]; // which outer margin a page's cards go in
  width: number; // content size
  height: number;
}

/**
 * Lay the rows out. Scroll: rows stacked from PAD_TOP. Pages: every row at the same place (only the current one
 * is shown), centred in the viewport; the content grows past the viewport only when zoomed in.
 * Spreads sit around the centre line: the left page's right edge and the right page's left edge meet at the gutter.
 */
export function layout(o: { sizes: PageSize[]; rows: number[][]; two: boolean; nav: NavMode; zoom: number; width: number; height: number; side: number; current: number }): Geometry {
  const { sizes, rows, two, nav, zoom: z, side } = o;
  const n = sizes.length;
  const maxW = Math.max(...sizes.map((s) => s.w), 1);
  const rowOf = new Array<number>(n + 1).fill(0);
  rows.forEach((r, i) => r.forEach((p) => { rowOf[p] = i; }));
  const rowH = rows.map((r) => Math.max(...r.map((p) => sizes[p - 1].h * z)));
  const rowWidth = (r: number[]) => (two ? 2 * maxW * z + SPREAD_GAP : sizes[r[0] - 1].w * z);
  const needW = (two ? 2 * maxW * z + SPREAD_GAP + 2 * side : maxW * z) + 2 * PAD_X;
  let width = Math.max(o.width, needW);
  let height: number;
  const rowTop: number[] = [];
  if (nav === "pages") {
    const cur = rows[Math.min(Math.max(0, o.current), rows.length - 1)] ?? [1];
    const h = rowH[rows.indexOf(cur)] ?? 0;
    height = Math.max(o.height, h + 2 * PAD_TOP);
    width = Math.max(o.width, needW, rowWidth(cur) + 2 * PAD_X + (two ? 2 * side : 0));
    rows.forEach((_, i) => rowTop.push(Math.round(Math.max(PAD_TOP, (height - rowH[i]) / 2))));
  } else {
    let y = PAD_TOP;
    for (let i = 0; i < rows.length; i++) { rowTop.push(Math.round(y)); y += rowH[i] + GAP; }
    height = Math.round(y + 80);
  }
  const tops = new Array<number>(n).fill(0), lefts = new Array<number>(n).fill(0);
  const sides = new Array<"left" | "right">(n).fill("right");
  const mid = width / 2;
  rows.forEach((r, i) => {
    for (const p of r) {
      const s = sizes[p - 1];
      tops[p - 1] = Math.round(rowTop[i] + (rowH[i] - s.h * z) / 2);
      if (!two) { lefts[p - 1] = Math.round(Math.max(PAD_X, (width - s.w * z) / 2)); continue; }
      // in a spread, odd/even slots follow the pairing: the row's first page is on the left unless it is a lone cover
      const left = r.length === 2 ? p === r[0] : !(p === 1 && rows[0].length === 1 && rows.length > 1);
      lefts[p - 1] = Math.round(left ? mid - SPREAD_GAP / 2 - s.w * z : mid + SPREAD_GAP / 2);
      sides[p - 1] = left ? "left" : "right";
    }
  });
  return { rows, rowOf, rowTop, rowH, tops, lefts, sides, width: Math.round(width), height: Math.round(height) };
}

/** The row at content y (scroll mode): binary search over row tops. */
export function rowAt(g: Geometry, y: number) {
  let lo = 0, hi = g.rows.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.rowTop[mid] <= y) lo = mid; else hi = mid - 1; }
  return lo;
}
