// Mermaid → editable Excalidraw elements (@excalidraw/mermaid-to-excalidraw; it lays diagrams out with Pele, no
// Mermaid runtime). Used by the map's "Insert diagram" dialog, by the `map_mermaid` client tool (the tutor's
// map_add_mermaid) and for pending diagrams the server stored when no app was connected (contract §Maps).
// Both libraries are loaded on first use, so the main bundle doesn't grow.
import { convertToExcalidrawElements, exportToCanvas, getCommonBounds } from "@excalidraw/excalidraw";
import { BoxIndex, findSpot, GAP, type Box } from "@/lib/mapLayout";
import { linkFor } from "./mapFile";

export class MermaidError extends Error {
  constructor(public code: "bad_mermaid" | "unsupported_diagram", message: string) { super(message); }
}

export interface Converted {
  elements: any[];
  /** Mermaid node id → element id (the node's shape), for links. */
  nodes: Record<string, string>;
}

const rid = () => Math.random().toString(36).slice(2, 10);

/** Mermaid source → new Excalidraw elements at their own origin, ids prefixed (not grouped, so a
 *  double-click edits a label right away). */
export async function mermaidToElements(definition: string, opts: { idPrefix?: string } = {}): Promise<Converted> {
  const src = definition.trim();
  if (!src) throw new MermaidError("bad_mermaid", "empty diagram");
  const { parseMermaidToExcalidraw } = await import("@excalidraw/mermaid-to-excalidraw");
  let res: { elements: any[]; files?: Record<string, unknown> | null };
  try {
    res = (await parseMermaidToExcalidraw(src)) as any;
  } catch (e) {
    throw new MermaidError("bad_mermaid", String((e as Error)?.message ?? e).slice(0, 600));
  }
  if (res.files && Object.keys(res.files).length) {
    throw new MermaidError("unsupported_diagram",
      "this diagram type can't become editable map elements (flowchart, sequence, class, state, ER, Gantt, quadrant and timeline diagrams can)");
  }
  const prefix = opts.idPrefix ?? `mm_${rid()}_`;
  const ids = new Map<string, string>();
  const mapId = (id: string) => ids.get(id) ?? (ids.set(id, prefix + id.replace(/[^\w-]/g, "_")), ids.get(id)!);
  const skel = res.elements.map((e) => {
    const out = { ...e, id: mapId(e.id ?? rid()) };
    if (e.start?.id) out.start = { ...e.start, id: mapId(e.start.id) };
    if (e.end?.id) out.end = { ...e.end, id: mapId(e.end.id) };
    return out;
  });
  // Labels are measured while converting. Excalidraw registers its fonts only when a canvas mounts or exports, so
  // with no map open (the tutor's map_mermaid runs from the reader) they were measured in a fallback font: too
  // narrow, and the label's canvas cropped its first and last characters. Load the labels' fonts, then convert.
  await loadFonts(convertToExcalidrawElements(skel as any, { regenerateIds: false }) as any[]);
  const elements = convertToExcalidrawElements(skel as any, { regenerateIds: false }) as any[];
  const nodes: Record<string, string> = {};
  for (const e of res.elements) {
    if (!e.id || e.type === "arrow" || e.type === "line" || e.type === "text") continue;
    const id = ids.get(e.id);
    if (id && elements.some((x) => x.id === id)) nodes[e.id] = id;
  }
  return { elements, nodes };
}

/** Make sure the fonts (and glyphs) of these elements' text are loaded: exporting loads them, as the canvas does. */
export async function loadFonts(elements: readonly any[]) {
  const texts = elements.filter((e) => e.type === "text" && !e.isDeleted)
    .map((e) => ({ ...e, containerId: null, boundElements: null, frameId: null, groupIds: [] }));
  if (!texts.length) return;
  try {
    await exportToCanvas({ elements: texts as any, files: null, appState: { exportBackground: false }, getDimensions: () => ({ width: 1, height: 1, scale: 1 }) });
  } catch { /* measuring falls back, as before */ }
}

/** Shapes, free text, images and freehand take room; arrows, lines and bound labels don't (as the server's maps.py). */
export const isObstacle = (e: any) => !e.isDeleted && e.type !== "arrow" && e.type !== "line" && !(e.type === "text" && e.containerId);

export function boundsOf(els: readonly any[]): Box {
  const [x1, y1, x2, y2] = getCommonBounds(els as any);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Move a new diagram, as one block, to the free spot nearest (cx, cy); nothing existing moves. Mutates `fresh`. */
export function placeDiagram(existing: readonly any[], fresh: any[], target: { x: number; y: number } | "right"): Box {
  const live = existing.filter(isObstacle);
  const b = boundsOf(fresh);
  let cx: number, cy: number;
  if (target === "right") {
    if (live.length) {
      const all = boundsOf(live);
      cx = all.x + all.w + 3 * GAP + b.w / 2; cy = all.y + all.h / 2;
    } else { cx = 0; cy = 0; }
  } else ({ x: cx, y: cy } = target);
  const index = new BoxIndex(live.map((e) => boundsOf([e])));
  const spot = findSpot(index, b.w, b.h, cx, cy);
  const dx = spot.x - b.x, dy = spot.y - b.y;
  for (const e of fresh) { e.x += dx; e.y += dy; }
  return { x: spot.x, y: spot.y, w: b.w, h: b.h };
}

/** Links on diagram nodes: customData.lh (the data) and element.link (derived), as the Link menu sets them. */
export function applyLinks(fresh: any[], nodes: Record<string, string>, links: Record<string, any> | null | undefined, by?: string) {
  for (const e of fresh) if (by) e.customData = { ...(e.customData ?? {}), by };
  for (const [node, lh] of Object.entries(links ?? {})) {
    const e = fresh.find((x) => x.id === nodes[node]);
    const link = lh && linkFor(lh);
    if (!e || !link) continue;
    e.customData = { ...(e.customData ?? {}), lh };
    e.link = link;
  }
}

/** A pending diagram the server stored (no app was connected): a placeholder box with customData.kind "mermaid". */
export const isPendingMermaid = (e: any) => !e?.isDeleted && e?.customData?.kind === "mermaid" && typeof e.customData.mermaid === "string";
