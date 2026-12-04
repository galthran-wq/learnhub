// maps/<folder…>/<slug>.excalidraw: Excalidraw scene JSON, normalized on save for clean git diffs (S7).
//   - deleted elements dropped; volatile fields (version, versionNonce, updated) dropped; numbers rounded to 0.01;
//   - keys sorted at every level; one element per line; header first;
//   - no inline files: math images are re-rendered from customData.tex on load;
//   - appState keeps only viewBackgroundColor and gridSize.
// Links (contract §Maps): customData.lh = {anchor: {source, page, quote: {exact}}} | {note: "<path under notes/>"} |
// {map: "<path under maps/>"}, and element.link is derived from it as the lh:// URL. The server's normalizer
// (apps/server/learnhub/tutor/maps.py) must write byte-identical files: its CI cross-checks serializeScene here.
import { convertToExcalidrawElements, restoreElements } from "@excalidraw/excalidraw";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import { mathFileId, renderMath, svgDataURL } from "./math";

export interface MapScene { title: string; elements: any[]; files: BinaryFileData[]; appState: Record<string, unknown>; fromSkeleton?: boolean }
export type LhLink = { anchor: { source: string; page: number; quote?: { exact: string } | null } } | { note: string } | { map: string };

const VOLATILE = new Set(["version", "versionNonce", "updated"]);
const KEEP_APPSTATE = ["viewBackgroundColor", "gridSize"];

/** Python's urllib.parse.quote(s, safe=""): encodeURIComponent plus !'()* */
const quoteAll = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** customData.lh → lh:// URL (same as link_for in the server's maps.py). S7's {artifact} is read as a note. */
export function linkFor(lh: any): string | null {
  if (!lh || typeof lh !== "object") return null;
  if ("map" in lh) return `lh://map/${lh.map}`;
  if ("note" in lh) return `lh://note/${lh.note}`;
  if ("artifact" in lh) return `lh://note/${lh.artifact}`;
  if ("anchor" in lh) {
    const a = lh.anchor ?? {};
    let url = `lh://source/${a.source}?page=${a.page}`;
    const exact = a.quote && typeof a.quote === "object" ? a.quote.exact : a.quote;
    if (exact) url += "&q=" + quoteAll(exact);
    return url;
  }
  return null;
}

/** lh:// URL → customData.lh (paths relative to notes/ and maps/). */
export function lhFromLink(link: string | null | undefined): LhLink | null {
  const m = /^lh:\/\/(source|note|map)\/([^?#]+)(?:\?([^#]*))?/.exec(link ?? "");
  if (!m) return null;
  const rest = m[2].split("/").map((x) => { try { return decodeURIComponent(x); } catch { return x; } }).join("/");
  if (m[1] === "note") return { note: rest.replace(/^notes\//, "") };
  if (m[1] === "map") return { map: rest.replace(/^maps\//, "") };
  const q = new URLSearchParams(m[3] ?? "");
  const exact = q.get("q");
  return { anchor: { source: rest, page: Math.max(1, parseInt(q.get("page") ?? "1", 10) || 1), quote: exact ? { exact } : null } };
}

function roundDeep(v: unknown): unknown {
  if (typeof v === "number") return Number.isInteger(v) ? v : Math.round(v * 100) / 100;
  if (Array.isArray(v)) return v.map(roundDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, roundDeep((v as Record<string, unknown>)[k])]));
  return v;
}

export function normalizeElement(e: any) {
  const out: any = {};
  for (const k of Object.keys(e)) if (!VOLATILE.has(k)) out[k] = e[k];
  if (out.customData?.lh) { const link = linkFor(out.customData.lh); if (link) out.link = link; }
  if (Array.isArray(out.boundElements) && !out.boundElements.length) out.boundElements = null; // restore() turns null into []
  return roundDeep(out);
}

export function serializeScene(title: string, elements: readonly any[], appState: Record<string, any>): string {
  const head = roundDeep({
    type: "excalidraw", version: 2, source: "learnhub",
    lh: { v: 1, title },
    appState: Object.fromEntries(KEEP_APPSTATE.filter((k) => appState[k] !== undefined).map((k) => [k, appState[k]])),
  }) as object;
  const els = elements.filter((e) => !e.isDeleted).map(normalizeElement);
  const h = JSON.stringify(head).slice(0, -1);
  return `${h},\n "elements": [\n${els.map((e) => " " + JSON.stringify(e)).join(",\n")}\n ]}\n`;
}


/** Skeleton -> elements (maps written without a browser, e.g. by the tutor). "lh-math" becomes a math image. */
export async function fromSkeleton(skel: any[]): Promise<{ elements: any[]; files: BinaryFileData[] }> {
  const files: BinaryFileData[] = [];
  const out: any[] = [];
  for (const s of skel) {
    if (s.type === "lh-math") {
      const m = await mathImage(s.tex);
      files.push(m.file);
      out.push({ type: "image", id: s.id, x: s.x, y: s.y, width: m.width, height: m.height, fileId: m.file.id, status: "saved", customData: { kind: "math", tex: s.tex }, ...(s.link ? { link: s.link } : {}) });
    } else if (s.type === "arrow" && s.x === undefined && s.start?.id && s.end?.id) {
      const a = skel.find((e) => e.id === s.start.id), b = skel.find((e) => e.id === s.end.id);
      if (!a || !b) continue;
      const ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 }, bc = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      const horiz = Math.abs(bc.x - ac.x) > Math.abs(bc.y - ac.y);
      const p = horiz ? { x: bc.x > ac.x ? a.x + a.width : a.x, y: ac.y } : { x: ac.x, y: bc.y > ac.y ? a.y + a.height : a.y };
      const q = horiz ? { x: bc.x > ac.x ? b.x : b.x + b.width, y: bc.y } : { x: bc.x, y: bc.y > ac.y ? b.y : b.y + b.height };
      out.push({ ...s, x: p.x, y: p.y, width: q.x - p.x, height: q.y - p.y });
    } else out.push(s.customData?.lh && !s.link ? { ...s, link: linkFor(s.customData.lh) } : s);
  }
  const elements = convertToExcalidrawElements(out as any, { regenerateIds: false });
  return { elements: elements as any[], files };
}

export async function mathImage(tex: string) {
  const r = renderMath(tex);
  const id = await mathFileId(tex);
  const file: BinaryFileData = { id: id as any, mimeType: "image/svg+xml", dataURL: svgDataURL(r.svg) as any, created: 0 };
  return { file, width: r.width, height: r.height, error: r.error };
}

/** Parse a stored map (normalized scene or a skeleton). */
export async function parseMap(text: string, fallbackTitle: string): Promise<MapScene> {
  const d = JSON.parse(text);
  if (d.type === "excalidraw-skeleton") {
    const { elements, files } = await fromSkeleton(d.elements ?? []);
    return { title: d.title ?? fallbackTitle, elements, files, appState: {}, fromSkeleton: true };
  }
  if ((d.lh?.v ?? 1) > 1) throw new Error(`map format v${d.lh.v} is newer than this app`);
  const elements = restoreElements((d.elements ?? []).map((e: any) => (e.customData?.lh && !e.link ? { ...e, link: linkFor(e.customData.lh) } : e)), null, { repairBindings: true }) as any[];
  const files: BinaryFileData[] = [];
  for (const e of elements) {
    if (e.type !== "image" || !e.fileId || e.customData?.kind !== "math") continue;
    const m = await mathImage(e.customData.tex);
    if (m.file.id !== e.fileId) e.fileId = m.file.id;
    files.push(m.file);
  }
  return { title: d.lh?.title ?? fallbackTitle, elements, files, appState: d.appState ?? {} };
}
