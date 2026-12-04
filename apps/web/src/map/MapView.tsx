// The map: an Excalidraw board stored in maps/<name>.excalidraw (no fork; npm package only).
// - links: customData.lh {anchor|map|artifact}; opened via onLinkOpen (Excalidraw's link icon) or our badges
// - submaps: a {map} link drills in; breadcrumb back
// - math: image elements rendered from customData.tex (option A, editor on double-click / Enter / long-press)
//         or embeddables rendered live by our component (option B, renderEmbeddable)
// - map_add (AI): skeleton API + collision-free placement; existing elements never move
import "./assets"; // sets EXCALIDRAW_ASSET_PATH before Excalidraw loads
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureUpdateAction, Excalidraw, convertToExcalidrawElements, exportToSvg, getCommonBounds, hashElementsVersion,
  newElementWith, restoreElements, sceneCoordsToViewportCoords, serializeAsJSON, viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { emit, on, send } from "../lib/bridge";
import { BoxIndex, findSpot, GAP, type Box } from "../lib/mapLayout";
import { linkFor, loadMap, mathImage, saveMap, type LhLink, type MapScene } from "./mapFile";
import { MathEditor } from "./MathEditor";
import { MathEmbed } from "./MathEmbed";

const isMath = (e: any) => e?.type === "image" && e.customData?.kind === "math";
const isMathEmbed = (e: any) => e?.type === "embeddable" && e.customData?.kind === "math";

function parseLh(link?: string | null): LhLink | null {
  if (!link?.startsWith("lh:")) return null;
  const [kind, ...rest] = link.slice(3).split("/");
  if (kind === "map") return { map: rest.join("/") };
  if (kind === "artifact") return { artifact: rest.join("/") };
  if (kind === "anchor") return { anchor: { source: rest[0], page: parseInt(rest[1]?.slice(1) ?? "1", 10) } };
  return null;
}

function boxOf(e: any): Box {
  const [a, b, c, d] = getCommonBounds([e]);
  return { x: a, y: b, w: c - a, h: d - b };
}
/** Elements that occupy space for placement (arrows/lines and their labels excluded). */
const isObstacle = (e: any) => !e.isDeleted && e.type !== "arrow" && e.type !== "line" && !(e.type === "text" && e.containerId);

export default function MapView({ initialMap }: { initialMap: string }) {
  const [stack, setStack] = useState<string[]>([initialMap]);
  const name = stack[stack.length - 1];
  const [scene, setScene] = useState<MapScene | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [editing, setEditing] = useState<{ id: string; tex: string } | null>(null);
  const [badges, setBadges] = useState<{ id: string; x: number; y: number; label: string }[]>([]);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  apiRef.current = api;
  const saved = useRef<{ hash: number; timer?: ReturnType<typeof setTimeout>; pending?: Promise<unknown>; lastText?: string }>({ hash: 0 });
  const wrap = useRef<HTMLDivElement>(null);
  const nameRef = useRef(name);
  nameRef.current = name;
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  useEffect(() => {
    let cancelled = false;
    setScene(null);
    setApi(null);
    setError(null);
    loadMap(name).then((s) => {
      if (cancelled) return;
      if (!s) { setError(`map ${name} not found`); return; }
      saved.current = { hash: hashElementsVersion(s.elements as any) };
      setScene(s);
    }).catch((e) => setError(String(e)));
    return () => { cancelled = true; };
  }, [name]);

  // Text in files written without a browser (skeletons, AI) was measured with fallback metrics: re-measure
  // once the board fonts are loaded, then save. Hand-edited maps are left alone (no diff noise).
  const [settled, setSettled] = useState(false);
  const settledRef = useRef(false);
  settledRef.current = settled;
  useEffect(() => {
    setSettled(false);
    if (!api || !scene) return;
    let cancelled = false;
    (async () => {
      await document.fonts.ready;
      if (scene.fromSkeleton) {
        await new Promise((r) => setTimeout(r, 300));
        await document.fonts.ready;
        if (cancelled) return;
        const els = restoreElements(api.getSceneElementsIncludingDeleted() as any, null, { refreshDimensions: true, repairBindings: true });
        api.updateScene({ elements: els, captureUpdate: CaptureUpdateAction.NEVER });
        await flush();
      }
      if (cancelled) return;
      api.scrollToContent(undefined, { fitToContent: true, animate: false });
      setSettled(true);
    })();
    return () => { cancelled = true; };
  }, [api, scene]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ save (debounced, normalized)
  const flush = useCallback(async () => {
    const a = apiRef.current, s = sceneRef.current;
    if (!a || !s) return null;
    clearTimeout(saved.current.timer);
    const els = a.getSceneElementsIncludingDeleted();
    saved.current.hash = hashElementsVersion(els as any);
    const p = saveMap(nameRef.current, s.title, els, a.getAppState() as any);
    saved.current.pending = p;
    saved.current.lastText = await p;
    emit("mapSaved", { map: nameRef.current });
    return saved.current.lastText;
  }, []);

  const onChange = useCallback((elements: readonly any[]) => {
    const h = hashElementsVersion(elements as any);
    if (h === saved.current.hash) return;
    clearTimeout(saved.current.timer);
    saved.current.timer = setTimeout(() => { flush(); }, 400);
    updateBadges();
  }, [flush]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ links
  const openLink = useCallback(async (lh: LhLink, from?: string) => {
    emit("mapLinkOpened", { map: nameRef.current, element: from, link: lh });
    if ("map" in lh) { setStack((st) => [...st, lh.map]); return { status: "ok", map: lh.map }; }
    if ("anchor" in lh) {
      const a = lh.anchor;
      return (await send({ id: `map-${Date.now()}`, type: "navigate", payload: { source: a.source, page: a.page, quote: a.quote } }));
    }
    apiRef.current?.setToast({ message: `artifact ${lh.artifact} (not part of this spike)`, duration: 2000 });
    return { status: "ok" };
  }, []);

  const onLinkOpen = useCallback((el: any, ev: CustomEvent) => {
    ev.preventDefault();
    const lh: LhLink | null = el.customData?.lh ?? parseLh(el.link);
    if (lh) { openLink(lh, el.id); return; }
    // element links (generateLinkForSelection): ?map=<name>&element=<id>
    try {
      const u = new URL(el.link);
      const m = u.searchParams.get("map"), id = u.searchParams.get("element");
      if (m && m !== nameRef.current) { pendingFocus.current = id; setStack((st) => [...st, m]); return; }
      if (id) focusElement(id);
    } catch { /* external link: ignore in the spike */ }
  }, [openLink]); // eslint-disable-line react-hooks/exhaustive-deps

  const pendingFocus = useRef<string | null>(null);
  const focusElement = (id: string) => {
    const a = apiRef.current;
    const el = a?.getSceneElements().find((e) => e.id === id);
    if (a && el) { a.scrollToContent(el, { fitToContent: false, animate: false }); a.updateScene({ appState: { selectedElementIds: { [id]: true } } as any }); }
  };

  const generateLinkForSelection = useCallback((id: string) => `${location.origin}/?map=${encodeURIComponent(nameRef.current)}&element=${encodeURIComponent(id)}`, []);

  // big, touch-friendly link badges over linked elements (Excalidraw's own icon is 14 px)
  const updateBadges = useCallback(() => {
    const a = apiRef.current;
    if (!a) return;
    const st = a.getAppState();
    const out: { id: string; x: number; y: number; label: string }[] = [];
    for (const e of a.getSceneElements()) {
      const lh = (e as any).customData?.lh as LhLink | undefined;
      if (!lh) continue;
      const [, y1, x2] = getCommonBounds([e]);
      const p = sceneCoordsToViewportCoords({ sceneX: x2, sceneY: y1 }, st as any);
      const x = p.x - st.offsetLeft, y = p.y - st.offsetTop;
      if (x < -20 || y < -20 || x > st.width + 20 || y > st.height + 20) continue;
      out.push({ id: e.id, x, y, label: "map" in lh ? "→ map" : "anchor" in lh ? `p.${lh.anchor.page}` : "artifact" });
    }
    setBadges(out);
  }, []);

  // ------------------------------------------------------------ math (option A: image + editor)
  const openMathEditor = useCallback((id: string) => {
    const el = apiRef.current?.getSceneElements().find((e) => e.id === id) as any;
    if (isMath(el)) setEditing({ id, tex: el.customData.tex });
    if (isMathEmbed(el)) setEditing({ id, tex: el.customData.tex });
  }, []);

  const applyMath = useCallback(async (id: string, tex: string) => {
    const a = apiRef.current!;
    const els = a.getSceneElementsIncludingDeleted();
    const el = els.find((e) => e.id === id) as any;
    if (!el) return;
    const m = await mathImage(tex);
    if (isMath(el)) {
      const old = await mathImage(el.customData.tex);
      const scale = el.width / old.width; // keep the user's scale
      a.addFiles([m.file]);
      const next = newElementWith(el, { fileId: m.file.id as any, width: m.width * scale, height: m.height * scale, customData: { ...el.customData, tex } } as any);
      a.updateScene({ elements: els.map((e) => (e.id === id ? next : e)), captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    } else if (isMathEmbed(el)) {
      const next = newElementWith(el, { width: m.width + 12, height: m.height + 12, customData: { ...el.customData, tex } } as any);
      a.updateScene({ elements: els.map((e) => (e.id === id ? next : e)), captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    }
    setEditing(null);
    emit("mathEdited", { id, tex });
  }, []);

  // double-click / Enter / long-press on a math element opens our editor instead of Excalidraw's crop mode
  useEffect(() => {
    const root = wrap.current;
    if (!root || !api) return;
    const selectedMath = () => {
      const st = api.getAppState();
      const ids = Object.keys(st.selectedElementIds).filter((k) => st.selectedElementIds[k]);
      if (ids.length !== 1) return null;
      const el = api.getSceneElements().find((e) => e.id === ids[0]);
      return isMath(el) || isMathEmbed(el) ? el! : null;
    };
    const hitMath = (clientX: number, clientY: number) => {
      const st = api.getAppState();
      const p = viewportCoordsToSceneCoords({ clientX, clientY }, st as any);
      return [...api.getSceneElements()].reverse().find((e) => (isMath(e) || isMathEmbed(e)) && p.x >= e.x && p.x <= e.x + e.width && p.y >= e.y && p.y <= e.y + e.height);
    };
    const dbl = (ev: MouseEvent) => {
      const el = hitMath(ev.clientX, ev.clientY);
      if (el) { ev.stopPropagation(); ev.preventDefault(); openMathEditor(el.id); }
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Enter" || (ev.target as HTMLElement)?.closest?.("textarea, input, .math-editor")) return;
      const el = selectedMath();
      if (el) { ev.stopPropagation(); ev.preventDefault(); openMathEditor(el.id); }
    };
    let lp: { t: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;
    const down = (ev: PointerEvent) => {
      panDown(ev);
      if (ev.pointerType !== "touch" && ev.pointerType !== "pen") return;
      const el = hitMath(ev.clientX, ev.clientY);
      if (!el) return;
      lp = { x: ev.clientX, y: ev.clientY, t: setTimeout(() => { lp = null; openMathEditor(el.id); }, 550) };
    };
    // Pen mode (Pencil draws): Excalidraw ignores a single finger with drawing tools; make it pan, like PencilKit.
    const touches = new Map<number, { x: number; y: number }>();
    let fingerPan: { id: number; x: number; y: number } | null = null;
    const panDown = (ev: PointerEvent) => {
      if (ev.pointerType !== "touch") return;
      touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const st = api.getAppState();
      const tool = st.activeTool.type;
      if (touches.size === 1 && st.penMode && !["selection", "text", "image", "hand", "laser"].includes(tool)) fingerPan = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
      else fingerPan = null; // second finger: Excalidraw's own pinch/pan takes over
    };
    const panMove = (ev: PointerEvent) => {
      if (!fingerPan || ev.pointerId !== fingerPan.id) return;
      const st = api.getAppState();
      const dx = ev.clientX - fingerPan.x, dy = ev.clientY - fingerPan.y;
      fingerPan = { ...fingerPan, x: ev.clientX, y: ev.clientY };
      api.updateScene({ appState: { scrollX: st.scrollX + dx / st.zoom.value, scrollY: st.scrollY + dy / st.zoom.value } as any });
    };
    const panUp = (ev: PointerEvent) => { touches.delete(ev.pointerId); if (fingerPan?.id === ev.pointerId) fingerPan = null; };
    const move = (ev: PointerEvent) => { panMove(ev); if (lp && Math.hypot(ev.clientX - lp.x, ev.clientY - lp.y) > 8) { clearTimeout(lp.t); lp = null; } };
    const up = (ev: PointerEvent) => { panUp(ev); if (lp) { clearTimeout(lp.t); lp = null; } };
    root.addEventListener("dblclick", dbl, true);
    window.addEventListener("keydown", key, true);
    root.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    const offScroll = api.onScrollChange(() => updateBadges());
    updateBadges();
    if (pendingFocus.current) { const id = pendingFocus.current; pendingFocus.current = null; setTimeout(() => focusElement(id), 50); }
    return () => {
      root.removeEventListener("dblclick", dbl, true);
      window.removeEventListener("keydown", key, true);
      root.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      offScroll();
    };
  }, [api, openMathEditor, updateBadges]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ map_add (AI)
  const mapAdd = useCallback(async (req: { label?: string; tex?: string; near?: string; links?: LhLink[]; edge_from?: string; edge_label?: string; id?: string; as?: "image" | "embed" }) => {
    const a = apiRef.current;
    if (!a) throw new Error("map not ready");
    const all = a.getSceneElementsIncludingDeleted();
    const live = all.filter((e) => !e.isDeleted);
    const anchorId = req.near ?? req.edge_from;
    const anchor = anchorId ? live.find((e) => e.id === anchorId) : undefined;
    if (anchorId && !anchor) throw Object.assign(new Error(`unknown element ${anchorId}`), { code: "unknown_element" });
    const id = req.id ?? `ai_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const lh = req.links?.[0];
    const customLinks = lh ? { lh, ...(req.links!.length > 1 ? { links: req.links } : {}) } : {};
    let fresh: any[];
    const files = [];
    if (req.tex !== undefined && req.as === "embed") {
      const m = await mathImage(req.tex);
      // the skeleton API has no "embeddable": build a rectangle and retype it (same generic fields + link)
      fresh = convertToExcalidrawElements([{ type: "rectangle", id, x: 0, y: 0, width: m.width + 12, height: m.height + 12, link: "lh:math", customData: { kind: "math", tex: req.tex, by: "ai" } } as any], { regenerateIds: false })
        .map((e: any) => ({ ...e, type: "embeddable", roundness: null }));
    } else if (req.tex !== undefined) {
      const m = await mathImage(req.tex);
      files.push(m.file);
      fresh = convertToExcalidrawElements([{ type: "image", id, x: 0, y: 0, width: m.width, height: m.height, fileId: m.file.id, status: "saved", customData: { kind: "math", tex: req.tex, by: "ai", ...customLinks } } as any], { regenerateIds: false });
    } else {
      const label = req.label ?? "";
      const width = Math.min(260, Math.max(120, Math.round(label.length * 8.5) + 40));
      fresh = convertToExcalidrawElements([{
        type: "rectangle", id, x: 0, y: 0, width, height: 56, label: { text: label },
        backgroundColor: "#e7f5ff", fillStyle: "solid", roundness: { type: 3 },
        customData: { by: "ai", ...customLinks }, ...(lh ? { link: linkFor(lh) } : {}),
      } as any], { regenerateIds: false });
    }
    // place the new group: just below the anchor, else right of everything; nearest free spot
    const g = boxOf(fresh.find((e) => e.id === id));
    const gb = getCommonBounds(fresh);
    const [gx, gy, gw, gh] = [gb[0], gb[1], gb[2] - gb[0], gb[3] - gb[1]];
    const index = new BoxIndex(live.filter(isObstacle).map(boxOf));
    let cx: number, cy: number;
    if (anchor) { const b = boxOf(anchor); cx = b.x + b.w / 2; cy = b.y + b.h + 3 * GAP + gh / 2; }
    else if (live.length) { const [x1, y1, x2, y2] = getCommonBounds(live); cx = x2 + 3 * GAP + gw / 2; cy = (y1 + y2) / 2; }
    else { cx = 0; cy = 0; }
    const spot = findSpot(index, gw, gh, cx, cy);
    const dx = spot.x - gx, dy = spot.y - gy;
    fresh = fresh.map((e) => ({ ...e, x: e.x + dx, y: e.y + dy }));
    let updated = all;
    if (req.edge_from && anchor) {
      const nb = { x: g.x + dx, y: g.y + dy, w: g.w, h: g.h };
      const ab = boxOf(anchor);
      // from the anchor's nearest side to the new box's nearest side
      const ac = { x: ab.x + ab.w / 2, y: ab.y + ab.h / 2 }, nc = { x: nb.x + nb.w / 2, y: nb.y + nb.h / 2 };
      const vertical = Math.abs(nc.y - ac.y) * ab.w > Math.abs(nc.x - ac.x) * ab.h;
      const s = vertical ? { x: ac.x, y: nc.y > ac.y ? ab.y + ab.h + 4 : ab.y - 4 } : { x: nc.x > ac.x ? ab.x + ab.w + 4 : ab.x - 4, y: ac.y };
      const t = vertical ? { x: nc.x, y: nc.y > ac.y ? nb.y - 4 : nb.y + nb.h + 4 } : { x: nc.x > ac.x ? nb.x - 4 : nb.x + nb.w + 4, y: nc.y };
      const arrowId = id + "_e";
      const arrow = convertToExcalidrawElements([{ type: "arrow", id: arrowId, x: s.x, y: s.y, width: t.x - s.x, height: t.y - s.y, ...(req.edge_label ? { label: { text: req.edge_label } } : {}) } as any], { regenerateIds: false })
        .map((e: any) => e.id === arrowId ? { ...e, startBinding: { elementId: anchor.id, focus: 0, gap: 4 }, endBinding: { elementId: id, focus: 0, gap: 4 } } : e);
      fresh = fresh.map((e) => (e.id === id ? { ...e, boundElements: [...(e.boundElements ?? []), { id: arrowId, type: "arrow" }] } : e));
      updated = all.map((e) => (e.id === anchor.id ? newElementWith(e as any, { boundElements: [...(e.boundElements ?? []), { id: arrowId, type: "arrow" }] } as any) : e));
      fresh.push(...arrow);
    }
    if (files.length) a.addFiles(files);
    a.updateScene({ elements: [...updated, ...fresh], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    await flush();
    const placed = fresh.find((e) => e.id === id);
    return { id, x: placed.x, y: placed.y, width: placed.width, height: placed.height };
  }, [flush]);

  // ------------------------------------------------------------ bridge + debug hooks
  useEffect(() => {
    const offs = [
      on("map_add", mapAdd),
      on("map_open", ({ name: n, push = true }: { name: string; push?: boolean }) => { setStack((st) => (push ? [...st, n] : [n])); return { status: "ok" }; }),
      on("map_back", () => { setStack((st) => (st.length > 1 ? st.slice(0, -1) : st)); return { status: "ok" }; }),
      on("map_state", () => ({ name: nameRef.current, crumbs: stack, title: sceneRef.current?.title, elements: apiRef.current?.getSceneElements().length ?? 0 })),
      on("map_open_link", ({ id }: { id: string }) => {
        const el = apiRef.current?.getSceneElements().find((e) => e.id === id) as any;
        const lh = el?.customData?.lh ?? parseLh(el?.link);
        if (!lh) throw Object.assign(new Error("no link"), { code: "no_link" });
        return openLink(lh, id);
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [mapAdd, openLink, stack]);

  useEffect(() => {
    window.lh.map = {
      ready: () => !!apiRef.current && !!sceneRef.current && settledRef.current,
      name: () => nameRef.current,
      api: () => apiRef.current,
      flush,
      naive: () => { const a = apiRef.current!; return serializeAsJSON(a.getSceneElementsIncludingDeleted(), a.getAppState(), a.getFiles(), "local"); },
      openMathEditor,
      applyMath,
      badges: () => badges,
      // scene point -> client (viewport) point
      toClient: (x: number, y: number) => {
        const st = apiRef.current!.getAppState();
        return sceneCoordsToViewportCoords({ sceneX: x, sceneY: y }, st as any);
      },
      bounds: (id: string) => { const e = apiRef.current!.getSceneElements().find((x) => x.id === id); return e ? getCommonBounds([e]) : null; },
      boxes: () => apiRef.current!.getSceneElements().filter(isObstacle).map((e) => ({ id: e.id, type: e.type, ...boxOf(e) })),
      exportSvg: async () => {
        const a = apiRef.current!;
        const svg = await exportToSvg({ elements: a.getSceneElements(), appState: { ...a.getAppState(), exportBackground: true }, files: a.getFiles() });
        return svg.outerHTML;
      },
    };
  }, [flush, openMathEditor, applyMath, badges]);

  const validateEmbeddable = useCallback((link: string) => (link.startsWith("lh:") ? true : undefined), []);
  const renderEmbeddable = useCallback((el: any) => (isMathEmbed(el) ? <MathEmbed tex={el.customData.tex} onEdit={() => openMathEditor(el.id)} /> : null), [openMathEditor]);

  const initialData = useMemo(() => scene && ({
    elements: scene.elements, files: Object.fromEntries(scene.files.map((f) => [f.id, f])),
    appState: { viewBackgroundColor: "#ffffff", ...scene.appState }, scrollToContent: true,
  }), [scene]);

  return (
    <div className="map">
      <div className="toolbar">
        <div className="crumbs" data-testid="crumbs">
          {stack.map((n, i) => (
            <span key={i}>{i > 0 && " › "}<button disabled={i === stack.length - 1} onClick={() => setStack((st) => st.slice(0, i + 1))}>{n}</button></span>
          ))}
        </div>
        {scene && <span style={{ color: "#666" }}>{scene.title}</span>}
        {error && <span style={{ color: "red" }}>{error}</span>}
      </div>
      <div className="map-canvas" ref={wrap} data-testid="map-canvas">
        {initialData && (
          <Excalidraw key={name} initialData={initialData as any} excalidrawAPI={setApi} onChange={onChange as any}
            onLinkOpen={onLinkOpen as any} generateLinkForSelection={generateLinkForSelection}
            validateEmbeddable={validateEmbeddable} renderEmbeddable={renderEmbeddable as any}
            UIOptions={{ canvasActions: { loadScene: false, export: false, saveAsImage: true } }} />
        )}
        {badges.map((b) => (
          <button key={b.id} className="link-badge" data-el={b.id} style={{ left: b.x + 4, top: b.y - 26 }}
            onClick={() => { const el = apiRef.current?.getSceneElements().find((e) => e.id === b.id) as any; if (el?.customData?.lh) openLink(el.customData.lh, el.id); }}>{b.label}</button>
        ))}
        {editing && <MathEditor tex={editing.tex} onApply={(t) => applyMath(editing.id, t)} onCancel={() => setEditing(null)} />}
      </div>
    </div>
  );
}
