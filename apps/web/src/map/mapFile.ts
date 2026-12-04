// maps/<name>.excalidraw: Excalidraw scene JSON, normalized on save for clean git diffs.
//
// Normalization (see S7-RESULTS.md):
//   - deleted elements are dropped; volatile fields (version, versionNonce, updated) are dropped
//     (Excalidraw's restore() fills them in on load); numbers are rounded to 0.01;
//   - keys sorted at every level; one element per line; header first;
//   - files are not stored inline: math images are re-rendered from customData.tex on load,
//     other images go to maps/assets/<fileId>.<ext>;
//   - appState keeps only viewBackgroundColor and gridSize.
// Links: customData.lh = {anchor:{source,page,quote}} | {map:name} | {artifact:id}; element.link is derived
// from it ("lh:map/ch01") so Excalidraw shows its link icon.
import { convertToExcalidrawElements, restoreElements } from "@excalidraw/excalidraw";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import { readText, writeText } from "../lib/workspace";
import { mathFileId, renderMath, svgDataURL } from "./math";

export type LhLink = { anchor: { source: string; page: number; quote?: { exact: string; prefix?: string; suffix?: string } } } | { map: string } | { artifact: string; page?: string };
export interface MapScene { title: string; elements: any[]; files: BinaryFileData[]; appState: Record<string, unknown>; fromSkeleton?: boolean }

const VOLATILE = new Set(["version", "versionNonce", "updated"]);
const KEEP_APPSTATE = ["viewBackgroundColor", "gridSize"];

export function linkFor(lh: LhLink): string {
  if ("map" in lh) return `lh:map/${lh.map}`;
  if ("artifact" in lh) return `lh:artifact/${lh.artifact}`;
  return `lh:anchor/${lh.anchor.source}/p${lh.anchor.page}`;
}

function roundDeep(v: unknown): unknown {
  if (typeof v === "number") return Number.isInteger(v) ? v : Math.round(v * 100) / 100;
  if (Array.isArray(v)) return v.map(roundDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, roundDeep((v as any)[k])]));
  return v;
}

export function normalizeElement(e: any) {
  const out: any = {};
  for (const k of Object.keys(e)) if (!VOLATILE.has(k)) out[k] = e[k];
  if (out.customData?.lh) out.link = linkFor(out.customData.lh);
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

/** Skeleton -> elements. Our extension "lh-math" becomes an image element with customData {kind:"math", tex}. */
export async function fromSkeleton(skel: any[]): Promise<{ elements: any[]; files: BinaryFileData[] }> {
  const files: BinaryFileData[] = [];
  const out: any[] = [];
  for (const s of skel) {
    if (s.type === "lh-math") {
      const m = await mathImage(s.tex);
      files.push(m.file);
      out.push({ type: "image", id: s.id, x: s.x, y: s.y, width: m.width, height: m.height, fileId: m.file.id, status: "saved", customData: { kind: "math", tex: s.tex } });
    } else if (s.type === "arrow" && s.x === undefined && s.start?.id && s.end?.id) {
      // arrows need a position; derive it from the bound shapes (side to side)
      const a = skel.find((e) => e.id === s.start.id), b = skel.find((e) => e.id === s.end.id);
      const ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 }, bc = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      const horiz = Math.abs(bc.x - ac.x) > Math.abs(bc.y - ac.y);
      const p = horiz ? { x: bc.x > ac.x ? a.x + a.width : a.x, y: ac.y } : { x: ac.x, y: bc.y > ac.y ? a.y + a.height : a.y };
      const q = horiz ? { x: bc.x > ac.x ? b.x : b.x + b.width, y: bc.y } : { x: bc.x, y: bc.y > ac.y ? b.y : b.y + b.height };
      out.push({ ...s, x: p.x, y: p.y, width: q.x - p.x, height: q.y - p.y });
    } else out.push(s.customData?.lh ? { ...s, link: linkFor(s.customData.lh) } : s);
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

export async function loadMap(name: string): Promise<MapScene | null> {
  const text = await readText(`maps/${name}.excalidraw`);
  if (text === null) return null;
  const d = JSON.parse(text);
  if (d.type === "excalidraw-skeleton") { // fixture format: convert once and save normalized
    const { elements, files } = await fromSkeleton(d.elements);
    await writeText(`maps/${name}.excalidraw`, serializeScene(d.title ?? name, elements, {}));
    return { title: d.title ?? name, elements, files, appState: {}, fromSkeleton: true };
  }
  if ((d.lh?.v ?? 1) > 1) throw new Error(`map format v${d.lh.v} not supported`);
  const elements = restoreElements(d.elements, null, { repairBindings: true }) as any[];
  // re-render math images from their TeX; other images from maps/assets
  const files: BinaryFileData[] = [];
  for (const e of elements) {
    if (e.type !== "image" || !e.fileId) continue;
    if (e.customData?.kind === "math") {
      const m = await mathImage(e.customData.tex);
      if (m.file.id !== e.fileId) e.fileId = m.file.id;
      files.push(m.file);
    } else {
      const svg = await readText(`maps/assets/${e.fileId}.svg`);
      if (svg !== null) files.push({ id: e.fileId, mimeType: "image/svg+xml", dataURL: svgDataURL(svg) as any, created: 0 });
    }
  }
  return { title: d.lh?.title ?? name, elements, files, appState: d.appState ?? {} };
}

export async function saveMap(name: string, title: string, elements: readonly any[], appState: Record<string, any>) {
  const text = serializeScene(title, elements, appState);
  await writeText(`maps/${name}.excalidraw`, text);
  return text;
}
