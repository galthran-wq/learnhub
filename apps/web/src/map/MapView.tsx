// A map (M7): an Excalidraw board in maps/…/<slug>.excalidraw (npm package, no fork; spike S7).
// Links are lh:// URLs on elements (passages, notes, submaps), opened via Excalidraw's link icon or our larger
// badges; math is an image rendered from customData.tex with our TeX editor; saves are normalized and versioned.
import "./assets"; // sets EXCALIDRAW_ASSET_PATH before Excalidraw loads
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { CaptureUpdateAction, Excalidraw, getCommonBounds, hashElementsVersion, newElementWith, restoreElements, sceneCoordsToViewportCoords, viewportCoordsToSceneCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { BookOpen, ChevronRight, FileText, Link2, Map as MapIcon, Sigma, Unlink, Workflow } from "lucide-react";
import { api, Conflict } from "@/lib/api";
import { useLive } from "@/lib/data";
import { isIpad } from "@/lib/host";
import { lhMap, parseLh } from "@/lib/lhlink";
import { mapCrumbs, mapTitleFromPath } from "@/lib/maps";
import { openTarget, openUrl } from "@/lib/open";
import { useProject } from "@/lib/project";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { readers, showIn, paneIndex, type Pane } from "@/lib/workspace";
import { PaneBar } from "@/components/PaneBar";
import { Button, Empty, Spinner, Tip, popoverCls } from "@/components/ui";
import { linkFor, mathImage, parseMap, serializeScene, type LhLink, type MapScene } from "./mapFile";
import { MathEditor } from "./MathEditor";
import { MermaidDialog } from "./MermaidDialog";
import { applyLinks, boundsOf, isPendingMermaid, loadFonts, mermaidToElements, placeDiagram, type Converted } from "./mermaid";

const isMath = (e: any) => e?.type === "image" && e.customData?.kind === "math";

/** Box labels measured in a fallback font (diagrams converted before the map's fonts loaded) are too narrow, and
 *  their canvas crops the first and last characters: re-measure them once the fonts are in. True if any changed. */
async function remeasureLabels(a: ExcalidrawImperativeAPI): Promise<boolean> {
  const all = a.getSceneElementsIncludingDeleted() as any[];
  const labels = all.filter((e) => e.type === "text" && e.containerId && !e.isDeleted);
  if (!labels.length) return false;
  await loadFonts(labels);
  const fixed = new Map((restoreElements(all as any, null, { refreshDimensions: true, repairBindings: true }) as any[]).map((e) => [e.id, e]));
  const grown = new Set(labels.filter((e) => (fixed.get(e.id)?.width ?? 0) > e.width + 1).map((e) => e.id));
  if (!grown.size) return false;
  a.updateScene({ elements: all.map((e) => (grown.has(e.id) ? fixed.get(e.id) : e)), captureUpdate: CaptureUpdateAction.NEVER });
  return true;
}

export default function MapView({ pane, project, path }: { pane?: Pane; project: string; path: string }) {
  const d = useProject();
  const [scene, setScene] = useState<MapScene | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [api_, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [editing, setEditing] = useState<{ id: string; tex: string } | null>(null);
  const [mermaidOpen, setMermaidOpen] = useState(false);
  const [badges, setBadges] = useState<{ id: string; x: number; y: number; label: string; link: string }[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null); apiRef.current = api_;
  const sceneRef = useRef(scene); sceneRef.current = scene;
  const st = useRef<{ hash: number; sha: string | null; timer?: ReturnType<typeof setTimeout>; base: string; saving?: Promise<void> }>({ hash: 0, sha: null, base: "" });
  const wrap = useRef<HTMLDivElement>(null);
  const [key, setKey] = useState(0);
  const alive = useRef(true);
  const snap = useRef<{ els: readonly any[]; appState: any } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.read(project, path);
      if (!r) { setError("This map does not exist."); return; }
      const s = await parseMap(r.text, mapTitleFromPath(path));
      st.current = { hash: hashElementsVersion(s.elements as any), sha: r.sha, base: r.text };
      setScene(s);
      setKey((k) => k + 1);
      setError(null);
    } catch (e) { setError(String((e as Error).message)); }
  }, [project, path]);
  useEffect(() => { setScene(null); void load(); }, [load]);

  // ------------------------------------------------------------ save (debounced, normalized, versioned)
  const flush = useCallback(async () => {
    const a = apiRef.current, s = sceneRef.current;
    if (!a || !s) return;
    clearTimeout(st.current.timer);
    st.current.timer = undefined;
    // after unmount Excalidraw's API returns an empty scene: save the last scene we saw instead
    const els = alive.current ? a.getSceneElementsIncludingDeleted() : snap.current?.els ?? [];
    const appState = alive.current ? a.getAppState() : snap.current?.appState ?? {};
    const h = hashElementsVersion(els as any);
    const text = serializeScene(s.title, els, appState as any);
    if (text === st.current.base) { st.current.hash = h; return; }
    try {
      const r = await api.write(project, path, text, st.current.sha, "application/json");
      st.current = { ...st.current, hash: h, sha: r.sha, base: text };
    } catch (e) {
      if (e instanceof Conflict && e.current) {
        // merge: their file + the elements we changed since our base (by id)
        const theirs = await parseMap(e.current, s.title);
        const baseLines = new Map(lines(st.current.base));
        const mine = lines(text);
        const changed = new Map(mine.filter(([id, l]) => baseLines.get(id) !== l));
        const deleted = new Set([...baseLines.keys()].filter((id) => !mine.some(([m]) => m === id)));
        const myEls = new Map(els.map((x) => [x.id, x]));
        const merged = theirs.elements.filter((x) => !deleted.has(x.id)).map((x) => (changed.has(x.id) ? myEls.get(x.id) ?? x : x));
        for (const id of changed.keys()) if (!theirs.elements.some((x) => x.id === id) && myEls.get(id)) merged.push(myEls.get(id)!);
        a.addFiles(theirs.files);
        a.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
        st.current = { ...st.current, sha: e.sha, base: e.current };
        toast("The map changed elsewhere; merged both versions.");
        return flush();
      }
      toast(`Could not save the map: ${(e as Error).message}`);
    }
  }, [project, path]);

  const onChange = useCallback((elements: readonly any[], appState: any) => {
    if (!alive.current) return;
    snap.current = { els: elements, appState };
    const ids = Object.keys(appState?.selectedElementIds ?? {}).filter((k) => appState.selectedElementIds[k]);
    setSelected(ids.length === 1 ? ids[0] : null);
    const h = hashElementsVersion(elements as any);
    if (h === st.current.hash) return;
    clearTimeout(st.current.timer);
    st.current.timer = setTimeout(() => void flush(), 500);
    updateBadges();
  }, [flush]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (st.current.timer) void flush(); };
  }, [flush]);

  // live: changed elsewhere and nothing pending here → reload in place
  useLive(project, "file_changed", (p: { path: string; sha: string | null }) => {
    if (p.path !== path || p.sha === st.current.sha || !p.sha) return;
    if (st.current.timer) return; // our pending save will merge
    void (async () => {
      const r = await api.read(project, path);
      const a = apiRef.current;
      if (!r || !a) return;
      const s = await parseMap(r.text, mapTitleFromPath(path));
      a.addFiles(s.files);
      a.updateScene({ elements: s.elements, captureUpdate: CaptureUpdateAction.NEVER });
      st.current = { hash: hashElementsVersion(a.getSceneElementsIncludingDeleted() as any), sha: r.sha, base: r.text };
      await convertPendingRef.current();
    })();
  });

  // skeletons (written without a browser) are measured with fallback metrics: re-measure, then save once; so are
  // box labels a diagram conversion measured before the fonts loaded
  useEffect(() => {
    if (!api_ || !scene) return;
    let cancelled = false;
    (async () => {
      await document.fonts.ready;
      if (scene.fromSkeleton) {
        await new Promise((r) => setTimeout(r, 300));
        if (cancelled) return;
        const els = restoreElements(api_.getSceneElementsIncludingDeleted() as any, null, { refreshDimensions: true, repairBindings: true });
        api_.updateScene({ elements: els, captureUpdate: CaptureUpdateAction.NEVER });
        st.current.base = "";
        await flush();
      } else if (await remeasureLabels(api_)) {
        if (cancelled) return;
        st.current.base = "";
        await flush();
      }
      if (cancelled) return;
      await convertPendingRef.current();
      if (cancelled) return;
      api_.scrollToContent(undefined, { fitToContent: true, animate: false });
      updateBadges();
      wrap.current?.setAttribute("data-ready", "1");
    })();
    return () => { cancelled = true; };
  }, [api_, scene]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ Mermaid diagrams
  /** Diagrams the tutor stored while no app was connected (a placeholder box): convert them here and save once. */
  const convertPending = useCallback(async () => {
    const a = apiRef.current;
    if (!a) return;
    let next = a.getSceneElementsIncludingDeleted().filter((e) => !e.isDeleted) as any[];
    const pending = next.filter(isPendingMermaid);
    if (!pending.length) return;
    for (const ph of pending) {
      try {
        // ids derive from the placeholder's, so two devices converting the same diagram agree (saves merge by id)
        const c = await mermaidToElements(ph.customData.mermaid, { idPrefix: `${ph.id}_` });
        const others = next.filter((e) => e.id !== ph.id && e.containerId !== ph.id);
        applyLinks(c.elements, c.nodes, ph.customData.links, ph.customData.by);
        const b = boundsOf(c.elements);
        placeDiagram(others, c.elements, { x: ph.x + b.w / 2, y: ph.y + b.h / 2 });
        next = [...others, ...c.elements];
      } catch (e) {
        toast(`Could not draw a diagram on this map: ${(e as Error).message}`);
      }
    }
    a.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
    await flush();
  }, [flush]);
  const convertPendingRef = useRef(convertPending); convertPendingRef.current = convertPending;

  const insertMermaid = useCallback((c: Converted) => {
    const a = apiRef.current;
    if (!a) return;
    const s = a.getAppState();
    const centre = viewportCoordsToSceneCoords({ clientX: s.offsetLeft + s.width / 2, clientY: s.offsetTop + s.height / 2 }, s as any);
    const els = a.getSceneElementsIncludingDeleted();
    const fresh = c.elements.map((e) => ({ ...e }));
    placeDiagram(els, fresh, centre);
    a.updateScene({
      elements: [...els, ...fresh],
      appState: { selectedElementIds: Object.fromEntries(fresh.filter((e) => !e.containerId).map((e) => [e.id, true])) } as any,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    a.scrollToContent(fresh as any, { animate: false });
    setMermaidOpen(false);
  }, []);

  // ------------------------------------------------------------ links
  const open = useCallback((link: string) => {
    const t = parseLh(link);
    if (!t) { openUrl(link, pane?.id); return; }
    if (t.kind === "map" && pane && !isIpad) { showIn(paneIndex(pane.id), { kind: "map", path: t.path }, { label: "", sticky: true }); return; }
    openTarget(t, pane?.id);
  }, [pane]);
  const onLinkOpen = useCallback((el: any, ev: CustomEvent) => {
    const link: string = el.link || "";
    if (!link) return;
    ev.preventDefault();
    open(link);
  }, [open]);

  const updateBadges = useCallback(() => {
    const a = apiRef.current;
    if (!a) return;
    const s = a.getAppState();
    const out: { id: string; x: number; y: number; label: string; link: string }[] = [];
    for (const e of a.getSceneElements()) {
      const t = parseLh(e.link);
      if (!t) continue;
      const [, y1, x2] = getCommonBounds([e]);
      const p = sceneCoordsToViewportCoords({ sceneX: x2, sceneY: y1 }, s as any);
      const x = p.x - s.offsetLeft, y = p.y - s.offsetTop;
      if (x < -20 || y < -20 || x > s.width + 20 || y > s.height + 20) continue;
      const label = t.kind === "source" ? `p. ${t.page}` : t.kind === "map" ? `→ ${mapTitleFromPath(t.path)}` : `→ ${d.notes?.find((n) => n.path === t.path)?.meta.title ?? "note"}`;
      out.push({ id: e.id, x, y, label, link: e.link! });
    }
    setBadges(out);
  }, [d.notes]);

  /** customData.lh is the link's data; element.link is derived from it (contract §Maps). */
  const setLink = (lh: LhLink | null) => {
    const a = apiRef.current;
    if (!a || !selected) return;
    const els = a.getSceneElementsIncludingDeleted();
    const patch = (e: any) => {
      const { lh: _old, ...rest } = e.customData ?? {};
      void _old;
      const customData = lh ? { ...rest, lh } : Object.keys(rest).length ? rest : undefined;
      return newElementWith(e, { link: lh ? linkFor(lh) : null, customData } as any);
    };
    a.updateScene({ elements: els.map((e) => (e.id === selected ? patch(e) : e)), captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setTimeout(updateBadges, 50);
  };

  // ------------------------------------------------------------ math (image + TeX editor)
  const openMathEditor = useCallback((id: string) => {
    const el = apiRef.current?.getSceneElements().find((e) => e.id === id) as any;
    if (isMath(el)) setEditing({ id, tex: el.customData.tex });
  }, []);
  const applyMath = useCallback(async (id: string | null, tex: string) => {
    const a = apiRef.current!;
    const els = a.getSceneElementsIncludingDeleted();
    const m = await mathImage(tex);
    a.addFiles([m.file]);
    const el = id ? (els.find((e) => e.id === id) as any) : null;
    if (el && isMath(el)) {
      const old = await mathImage(el.customData.tex);
      const scale = el.width / old.width;
      const next = newElementWith(el, { fileId: m.file.id as any, width: m.width * scale, height: m.height * scale, customData: { ...el.customData, tex } } as any);
      a.updateScene({ elements: els.map((e) => (e.id === id ? next : e)), captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    } else {
      const s = a.getAppState();
      const c = viewportCoordsToSceneCoords({ clientX: s.offsetLeft + s.width / 2, clientY: s.offsetTop + s.height / 2 }, s as any);
      const [fresh] = restoreElements([{ type: "image", id: `m_${Date.now().toString(36)}`, x: c.x - m.width / 2, y: c.y - m.height / 2, width: m.width, height: m.height, fileId: m.file.id, status: "saved", customData: { kind: "math", tex } } as any], null);
      a.updateScene({ elements: [...els, fresh], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    }
    setEditing(null);
  }, []);

  // double-click / Enter / long-press on a math element opens our editor; one finger pans in pen mode
  useEffect(() => {
    const root = wrap.current;
    if (!root || !api_) return;
    const selectedMath = () => {
      const s = api_.getAppState();
      const ids = Object.keys(s.selectedElementIds).filter((k) => s.selectedElementIds[k]);
      if (ids.length !== 1) return null;
      const el = api_.getSceneElements().find((e) => e.id === ids[0]);
      return isMath(el) ? el! : null;
    };
    const hitMath = (clientX: number, clientY: number) => {
      const p = viewportCoordsToSceneCoords({ clientX, clientY }, api_.getAppState() as any);
      return [...api_.getSceneElements()].reverse().find((e) => isMath(e) && p.x >= e.x && p.x <= e.x + e.width && p.y >= e.y && p.y <= e.y + e.height);
    };
    const dbl = (ev: MouseEvent) => { const el = hitMath(ev.clientX, ev.clientY); if (el) { ev.stopPropagation(); ev.preventDefault(); openMathEditor(el.id); } };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Enter" || (ev.target as HTMLElement)?.closest?.("textarea, input, [data-math-editor]")) return;
      const el = selectedMath();
      if (el) { ev.stopPropagation(); ev.preventDefault(); openMathEditor(el.id); }
    };
    let lp: { t: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;
    const touches = new Map<number, { x: number; y: number }>();
    let fingerPan: { id: number; x: number; y: number } | null = null;
    const down = (ev: PointerEvent) => {
      if (ev.pointerType === "touch") {
        touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        const s = api_.getAppState();
        fingerPan = touches.size === 1 && s.penMode && !["selection", "text", "image", "hand", "laser"].includes(s.activeTool.type) ? { id: ev.pointerId, x: ev.clientX, y: ev.clientY } : null;
      }
      if (ev.pointerType !== "touch" && ev.pointerType !== "pen") return;
      const el = hitMath(ev.clientX, ev.clientY);
      if (el) lp = { x: ev.clientX, y: ev.clientY, t: setTimeout(() => { lp = null; openMathEditor(el.id); }, 550) };
    };
    const move = (ev: PointerEvent) => {
      if (fingerPan && ev.pointerId === fingerPan.id) {
        const s = api_.getAppState();
        const dx = ev.clientX - fingerPan.x, dy = ev.clientY - fingerPan.y;
        fingerPan = { ...fingerPan, x: ev.clientX, y: ev.clientY };
        api_.updateScene({ appState: { scrollX: s.scrollX + dx / s.zoom.value, scrollY: s.scrollY + dy / s.zoom.value } as any });
      }
      if (lp && Math.hypot(ev.clientX - lp.x, ev.clientY - lp.y) > 8) { clearTimeout(lp.t); lp = null; }
    };
    const up = (ev: PointerEvent) => { touches.delete(ev.pointerId); if (fingerPan?.id === ev.pointerId) fingerPan = null; if (lp) { clearTimeout(lp.t); lp = null; } };
    root.addEventListener("dblclick", dbl, true);
    window.addEventListener("keydown", key, true);
    root.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    const offScroll = api_.onScrollChange(() => updateBadges());
    return () => {
      root.removeEventListener("dblclick", dbl, true);
      window.removeEventListener("keydown", key, true);
      root.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      offScroll();
    };
  }, [api_, openMathEditor, updateBadges]);

  useEffect(() => {
    (window as any).lhMap = { ready: () => wrap.current?.dataset.ready === "1", api: () => apiRef.current, flush, path };
  }, [flush, path]);

  const initialData = useMemo(() => scene && ({
    elements: scene.elements, files: Object.fromEntries(scene.files.map((f) => [f.id, f])),
    appState: { viewBackgroundColor: "#ffffff", currentItemFontFamily: 2, currentItemRoughness: 0, ...scene.appState }, scrollToContent: true,
  }), [scene]);

  const crumbs = mapCrumbs(path, d.maps ?? []);
  const reader = [...readers.values()].find((r) => r.paneId !== pane?.id);
  const selEl = selected ? apiRef.current?.getSceneElements().find((e) => e.id === selected) : null;
  const tools = (
    <>
      <Popover.Root>
        <Tip label="Link the selected element"><Popover.Trigger asChild><Button size="sm" disabled={!selected} data-link-btn><Link2 />Link</Button></Popover.Trigger></Tip>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={6} className={cn(popoverCls, "max-h-[60vh] w-72 overflow-auto")} data-link-menu>
            {reader && (() => {
              const sel = reader.selection();
              const page = sel?.page ?? reader.currentPage();
              return (
                <Popover.Close asChild>
                  <button data-link-reader onClick={() => setLink({ anchor: { source: reader.source, page, quote: sel?.quote ? { exact: sel.quote } : null } })} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-stone-100">
                    <BookOpen className="size-4 text-stone-400" /><span className="flex-1 truncate">{sel ? `The selected passage, p. ${page}` : `The page open in the reader, p. ${page}`}</span>
                  </button>
                </Popover.Close>
              );
            })()}
            <div className="px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-stone-400">Notes</div>
            {(d.notes ?? []).map((n) => (
              <Popover.Close asChild key={n.path}>
                <button data-link-note={n.path} onClick={() => setLink({ note: n.path.replace(/^notes\//, "") })} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-stone-100"><FileText className="size-4 text-stone-400" /><span className="truncate">{n.meta.title}</span></button>
              </Popover.Close>
            ))}
            <div className="px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-stone-400">Maps</div>
            {(d.maps ?? []).filter((m) => m !== path).map((m) => (
              <Popover.Close asChild key={m}>
                <button data-link-map={m} onClick={() => setLink({ map: m.replace(/^maps\//, "") })} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-stone-100"><MapIcon className="size-4 text-stone-400" /><span className="truncate">{mapTitleFromPath(m)}</span></button>
              </Popover.Close>
            ))}
            {selEl?.link && (
              <Popover.Close asChild>
                <button onClick={() => setLink(null)} className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-stone-600 hover:bg-stone-100"><Unlink className="size-4 text-stone-400" />Remove the link</button>
              </Popover.Close>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Tip label="Insert a diagram (Mermaid)"><Button size="icon-sm" aria-label="Insert a diagram (Mermaid)" data-mermaid-btn onClick={() => setMermaidOpen(true)}><Workflow /></Button></Tip>
      <Tip label="Insert math (TeX)"><Button size="icon-sm" aria-label="Insert math" data-math-btn onClick={() => setEditing({ id: "", tex: "$x^2$" })}><Sigma /></Button></Tip>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {pane && <PaneBar pane={pane} tools={tools} />}
      {isIpad && <div className="flex h-12 shrink-0 items-center gap-1 border-b border-stone-200 bg-white px-2">{tools}</div>}
      {error ? <Empty>{error}</Empty> : !initialData ? <Empty><Spinner /></Empty> : (
        <div className="excalidraw-host relative min-h-0 flex-1" ref={wrap} data-map-canvas={path}>
          <Excalidraw key={key} initialData={initialData as any} excalidrawAPI={setApi} onChange={onChange as any} onLinkOpen={onLinkOpen as any}
            UIOptions={{ canvasActions: { loadScene: false, export: false, saveAsImage: true, toggleTheme: false } }} />
          {badges.map((b) => (
            <button key={b.id} className="link-badge" data-badge={b.id} data-link={b.link} style={{ left: b.x + 4, top: b.y - 26 }} onClick={() => open(b.link)}>{b.label}</button>
          ))}
          {crumbs.length > 1 && (
            <nav id="map-crumbs" className="pointer-events-auto absolute bottom-16 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-stone-200 bg-white/95 px-3 py-1 text-[13px] text-stone-600 shadow-sm">
              {crumbs.map((c, i) => (
                <span key={c} className="flex items-center gap-1">
                  {i > 0 && <ChevronRight className="size-3.5 text-stone-300" />}
                  {i < crumbs.length - 1 ? <button className="text-indigo-600 hover:underline" onClick={() => open(lhMap(c))}>{mapTitleFromPath(c)}</button> : <span className="font-medium text-stone-800">{mapTitleFromPath(c)}</span>}
                </span>
              ))}
            </nav>
          )}
          {mermaidOpen && <MermaidDialog onInsert={insertMermaid} onCancel={() => setMermaidOpen(false)} />}
          {editing && <MathEditor tex={editing.tex} onApply={(t) => void applyMath(editing.id || null, t)} onCancel={() => setEditing(null)} />}
        </div>
      )}
    </div>
  );
}

function lines(text: string): [string, string][] {
  return text.split("\n").filter((l) => l.startsWith(" {")).map((l) => { const s = l.trim().replace(/,$/, ""); try { return [JSON.parse(s).id as string, s]; } catch { return ["", s]; } });
}
