// Low-resolution page bitmaps, kept per open document so a page that comes (back) into view is never blank: it
// shows its thumbnail, stretched, until the sharp render is painted (zooming out, fast scrolls, a remount).
// Small on purpose (iOS caps a web view's total canvas memory, S7): half a bitmap px per pt, at most THUMB_MAX pages.
import type { SourceDoc } from "./doc";

export const THUMB_SCALE = 0.5; // bitmap px per page pt
const THUMB_MAX = 48; // about 0.5 MB each for a letter page: ~23 MB in all

const caches = new WeakMap<SourceDoc, Map<number, HTMLCanvasElement>>();
const cacheOf = (doc: SourceDoc) => caches.get(doc) ?? (caches.set(doc, new Map()), caches.get(doc)!);

export function hasThumb(doc: SourceDoc, n: number) { return cacheOf(doc).has(n); }

function getThumb(doc: SourceDoc, n: number): HTMLCanvasElement | undefined {
  const m = cacheOf(doc), t = m.get(n);
  if (t) { m.delete(n); m.set(n, t); } // most recently used last
  return t;
}

/** Keeps a downscaled copy of a rendered page bitmap. */
export function putThumb(doc: SourceDoc, n: number, src: HTMLCanvasElement, w: number, h: number) {
  if (!src.width || !src.height) return;
  const m = cacheOf(doc);
  const tw = Math.max(1, Math.round(w * THUMB_SCALE)), th = Math.max(1, Math.round(h * THUMB_SCALE));
  let t = m.get(n);
  if (!t) { t = document.createElement("canvas"); t.width = tw; t.height = th; }
  t.getContext("2d")!.drawImage(src, 0, 0, tw, th);
  m.delete(n);
  m.set(n, t);
  while (m.size > THUMB_MAX) {
    const [k, old] = m.entries().next().value as [number, HTMLCanvasElement];
    old.width = old.height = 0;
    m.delete(k);
  }
}

/** Paints a page's thumbnail into a canvas (CSS stretches it to the page). True if there was one. */
export function paintThumb(doc: SourceDoc, n: number, c: HTMLCanvasElement): boolean {
  const t = getThumb(doc, n);
  if (!t) return false;
  c.width = t.width;
  c.height = t.height;
  c.getContext("2d")!.drawImage(t, 0, 0);
  c.dataset.thumb = "1";
  return true;
}
