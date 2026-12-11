// Pencil ink in the iPad app (decision 0023, contract 11 §iPad bridge "Ink"). The shell draws the ink natively
// (PencilKit) over the web content; the web app tells it where the ink layers are and which tool the Pencil is.
//
// - Every view that carries ink (a reader, a note) registers its scroll container with `useInkScroller`. The
//   reports of all of them go to the shell as one `ink_layout` message whenever any of them is laid out anew
//   (zoom, spread, Pages flip, resize, pane moves). Never on scroll: the shell follows each scroller's own native
//   scroll view frame by frame.
// - The tool strip's state lives here and is sent as `ink_tool`.
// - Floating UI over the pages (menus, popovers) is reported as occluders: the shell hides its ink there.
import { useEffect, useLayoutEffect, useRef } from "react";
import { inkHost } from "./host";
import { native, type InkScroller, type InkToolName, type InkToolState } from "./nativeBridge";
import { createStore } from "./store";
import { toggleSplit } from "./workspace";

// ------------------------------------------------------------------------------------------------ tools
export const PEN_COLORS = ["#1c1917", "#2563eb", "#dc2626", "#15803d"] as const;
export const HL_COLORS = ["#fde047", "#86efac", "#f9a8d4", "#93c5fd"] as const;
export const PEN_WIDTHS = [1.2, 2, 3.5] as const;
export const HL_WIDTHS = [8, 14, 22] as const;

export interface InkUi {
  tool: InkToolName;
  /** The tool before the current one (Pencil double-tap "switch to previous"). */
  previous: InkToolName;
  pen: { color: string; width: number };
  highlighter: { color: string; width: number };
  eraser: "stroke" | "pixel";
  /** The selected tool's options capsule is open. */
  options: boolean;
  /** The strip opened by hand (the reader capsule's Pencil button); never at launch. */
  strip: boolean;
  /** The shell saw the Pencil lately (a touch, hover, double-tap or squeeze; `pencil_active`). */
  pencil: boolean;
  /** Done while the Pencil was active: hidden until the Pencil has been put down (idle) and comes back. */
  dismissed: boolean;
  canUndo: boolean;
  canRedo: boolean;
}
const KEY = "lh.ink.tools";
function initial(): InkUi {
  const d: InkUi = { tool: "pen", previous: "eraser", pen: { color: PEN_COLORS[0], width: PEN_WIDTHS[1] }, highlighter: { color: HL_COLORS[0], width: HL_WIDTHS[1] }, eraser: "stroke", options: false, strip: false, pencil: false, dismissed: false, canUndo: false, canRedo: false };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
    // never the lasso at launch: it makes every pane's ink canvas take the fingers (no scrolling, no taps there),
    // and the strip that shows it stays hidden until the Pencil is used
    if (s && typeof s === "object") return { ...d, tool: s.tool && s.tool !== "lasso" ? s.tool : d.tool, previous: s.previous ?? d.previous, pen: { ...d.pen, ...s.pen }, highlighter: { ...d.highlighter, ...s.highlighter }, eraser: s.eraser ?? d.eraser };
  } catch { /* defaults */ }
  return d;
}
export const inkUi = createStore<InkUi>(initial());

export function toolState(s: InkUi = inkUi.get()): InkToolState {
  const t = s.tool;
  const c = t === "highlighter" ? s.highlighter : s.pen;
  return { tool: t, color: c.color, width: c.width, eraser: s.eraser };
}

let lastSent = "";
inkUi.subscribe(() => {
  const s = inkUi.get();
  try { localStorage.setItem(KEY, JSON.stringify({ tool: s.tool, previous: s.previous, pen: s.pen, highlighter: s.highlighter, eraser: s.eraser })); } catch { /* private mode */ }
  const t = toolState(s);
  const k = JSON.stringify(t);
  if (k !== lastSent && inkHost) { lastSent = k; native.send("ink_tool", t); }
});

export function setTool(tool: InkToolName) {
  inkUi.set((s) => (s.tool === tool ? { ...s, options: tool !== "lasso" && tool !== "select" ? !s.options : false } : { ...s, tool, previous: s.tool, options: false }));
}
export function setInk(patch: Partial<Pick<InkUi, "pen" | "highlighter" | "eraser" | "options">>) { inkUi.set((s) => ({ ...s, ...patch })); }
/** The strip and the undo capsule show while the Pencil is in use (or opened by hand), never for finger-only use. */
export const stripShown = (s: InkUi = inkUi.get()) => s.strip || (s.pencil && !s.dismissed);
/** Done (or the Pencil button while shown): hide now; the Pencil brings it back after it has been put down. */
export function hideStrip() { inkUi.set((s) => ({ ...s, strip: false, options: false, dismissed: s.pencil })); }
/** The reader capsule's Pencil button: the manual way in. */
export function showStrip() { inkUi.set((s) => ({ ...s, strip: true, dismissed: false })); }
export function inkUndo(action: "undo" | "redo") { native.send("ink_undo", { action }); }

if (inkHost) {
  // the shell starts with no tool: send ours once it can hear us
  setTimeout(() => { lastSent = JSON.stringify(toolState()); native.send("ink_tool", toolState()); }, 0);
  native.on("ink_tool_changed", (p) => {
    inkUi.set((s) => {
      const tool = p.tool ?? s.tool;
      const next = { ...s, tool, previous: tool !== s.tool ? s.tool : s.previous, options: false };
      if (p.color && (tool === "pen" || tool === "highlighter")) next[tool] = { ...next[tool], color: p.color };
      if (p.eraser) next.eraser = p.eraser;
      return next;
    });
    return { ok: true };
  });
  native.on("ink_palette", () => { inkUi.set((s) => ({ ...s, tool: s.tool === "lasso" || s.tool === "select" || s.tool === "eraser" ? "pen" : s.tool, pencil: true, dismissed: false, options: true })); return { ok: true }; });
  // the Pencil touched, hovered, was double-tapped or squeezed (true), or has been idle a while (false)
  native.on("pencil_active", (p) => {
    const on = !!p?.active;
    inkUi.set((s) => (s.pencil === on && (on || !s.dismissed) ? s : { ...s, pencil: on, dismissed: on ? s.dismissed : false, options: on ? s.options : s.strip && s.options }));
    return { ok: true };
  });
  native.on("ink_state", (p) => { inkUi.set((s) => (s.canUndo === !!p.canUndo && s.canRedo === !!p.canRedo ? s : { ...s, canUndo: !!p.canUndo, canRedo: !!p.canRedo })); return { ok: true }; });
  // ⌘⇧D: the Pencil selects text ↔ the previous drawing tool
  addEventListener("keydown", (e) => {
    if (!(e.metaKey && e.shiftKey && e.key.toLowerCase() === "d")) return;
    e.preventDefault();
    const s = inkUi.get();
    setTool(s.tool === "select" ? (s.previous === "select" ? "pen" : s.previous) : "select");
  });
}

// ------------------------------------------------------------------------------------------------ layout reports
type Provider = () => InkScroller | null;
const providers = new Map<string, Provider>();
const elements = new Map<string, React.RefObject<HTMLElement | null>>();
let layoutSeq = 0;
let lastLayout = "";
let raf = 0;

const OCCLUDERS = "[data-reader-chrome][data-on], [data-radix-popper-content-wrapper], [role=dialog], [role=menu], [data-ink-occluder], #sel-menu, #hover-note, [role=status]";
const r4 = (r: DOMRect): [number, number, number, number] => [round(r.left), round(r.top), round(r.width), round(r.height)];
export const round = (v: number) => Math.round(v * 100) / 100;

function collect() {
  const scrollers: InkScroller[] = [];
  for (const p of providers.values()) { const s = p(); if (s) scrollers.push(s); }
  const occluders = scrollers.length ? [...document.querySelectorAll<HTMLElement>(OCCLUDERS)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map(r4) : [];
  return { scrollers, occluders };
}

/** Sends the layout now if it changed (call it from a layout effect: before WebKit paints the change). */
export function reportInkLayout(force = false) {
  if (!inkHost) return;
  const l = collect();
  // the scroll offset alone doesn't make a new layout (the shell follows scrolling itself)
  const key = JSON.stringify({ ...l, scrollers: l.scrollers.map((s) => ({ ...s, scroll: null })) });
  if (!force && key === lastLayout) return;
  lastLayout = key;
  native.send("ink_layout", { seq: ++layoutSeq, ...l });
}

/** Coalesces reports to the next frame (resize observers, DOM mutations). */
export function scheduleInkLayout() {
  if (!inkHost || raf) return;
  raf = requestAnimationFrame(() => { raf = 0; reportInkLayout(); });
}

if (inkHost) {
  // anything that may move a pane or float over it: popovers (portals), the chat panel, the divider, rotation
  new MutationObserver(scheduleInkLayout).observe(document.body, { childList: true, subtree: false });
  addEventListener("resize", scheduleInkLayout);
  setInterval(() => reportInkLayout(), 400); // safety net: pane moves nobody announced
}

/** Registers an ink scroller while mounted. `provider` returns its report, or null while hidden. */
export function useInkScroller(id: string, el: React.RefObject<HTMLElement | null>, provider: Provider, deps: unknown[]) {
  const p = useRef(provider);
  p.current = provider;
  useEffect(() => {
    if (!inkHost) return;
    providers.set(id, () => p.current());
    elements.set(id, el);
    const target = el.current;
    const ro = target ? new ResizeObserver(scheduleInkLayout) : null;
    if (target) ro!.observe(target);
    return () => { providers.delete(id); elements.delete(id); ro?.disconnect(); scheduleInkLayout(); };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // a new layout of this view goes out in the same frame as the DOM change
  useLayoutEffect(() => { if (inkHost) reportInkLayout(); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The scrollport of an element in viewport px, and its scroll state. */
export function scrollport(el: HTMLElement) {
  const b = el.getBoundingClientRect();
  return {
    rect: [round(b.left + el.clientLeft), round(b.top + el.clientTop), el.clientWidth, el.clientHeight] as [number, number, number, number],
    content: [el.scrollWidth, el.scrollHeight] as [number, number],
    scroll: [round(el.scrollLeft), round(el.scrollTop)] as [number, number],
  };
}

/** Native note ink extents by layer (`notes/…/<slug>`), for the writing room below the ink. */
export const inkExtents = createStore<Record<string, number>>({});
if (inkHost) native.on("ink_extent", (p) => { if (p?.layer) inkExtents.set((m) => (m[p.layer] === p.h ? m : { ...m, [p.layer]: Math.max(0, Number(p.h) || 0) })); return { ok: true }; });

// ------------------------------------------------------------------------------------------------ Pencil taps and selection
/** A Pencil tap where nothing is drawn: WebKit's recognizers ignore the Pencil, so the shell asks for a click. */
function clickAt(x: number, y: number) {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return;
  const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
  const pe = { ...o, pointerId: 77, pointerType: "pen", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...pe, buttons: 1 }));
  el.dispatchEvent(new MouseEvent("mousedown", { ...o, buttons: 1 }));
  const focusable = el.closest("input, textarea, [contenteditable=true], select, button, a") as HTMLElement | null;
  focusable?.focus?.();
  el.dispatchEvent(new PointerEvent("pointerup", pe));
  el.dispatchEvent(new MouseEvent("mouseup", o));
  el.dispatchEvent(new MouseEvent("click", o));
}

let selStart: Range | null = null;
function rangeAt(x: number, y: number): Range | null {
  const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  if (d.caretRangeFromPoint) return d.caretRangeFromPoint(x, y);
  const p = d.caretPositionFromPoint?.(x, y);
  if (!p) return null;
  const r = document.createRange();
  r.setStart(p.offsetNode, p.offset);
  return r;
}
/** Pencil "Select text": the selection runs from where the drag began to the Pencil, as a mouse drag would. */
export function selectTo(phase: "begin" | "change" | "end", x: number, y: number) {
  const r = rangeAt(x, y);
  const s = window.getSelection();
  if (!s) return;
  if (phase === "begin") { selStart = r; s.removeAllRanges(); return; }
  if (!selStart || !r) return;
  s.setBaseAndExtent(selStart.startContainer, selStart.startOffset, r.startContainer, r.startOffset);
  if (phase === "end") {
    selStart = null;
    const el = document.elementFromPoint(x, y);
    el?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: x, clientY: y, pointerType: "pen" }));
    el?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: x, clientY: y }));
  }
}

if (inkHost) {
  native.on("ink_tap", (p) => { clickAt(p.x, p.y); return { ok: true }; });
  native.on("ink_select", (p) => { selectTo(p.phase, p.x, p.y); return { ok: true }; });
}

// ------------------------------------------------------------------------------------------------ pinch
type PinchHandler = (phase: "begin" | "change" | "end", scale: number, x: number, y: number) => void;
const pinchers = new Map<string, PinchHandler>();
/** A reader takes the shell's pinch for its scroller (WebKit's page zoom is off in the app). */
export function usePinch(id: string, fn: PinchHandler) {
  const f = useRef(fn);
  f.current = fn;
  useEffect(() => {
    if (!inkHost) return;
    pinchers.set(id, (...a) => f.current(...a));
    return () => { pinchers.delete(id); };
  }, [id]);
}
if (inkHost) native.on("ink_pinch", (p) => { pinchers.get(p.scroller)?.(p.phase, p.scale, p.x, p.y); return { ok: true }; });

declare global { interface Window { lhInk?: unknown } }
/** Tests (the shell's UI tests): where the DOM puts a scroller's pages, its note column and the note's images
 *  (markers), in viewport px; images also in note px. */
function dom(id: string) {
  const el = elements.get(id)?.current;
  if (!el) return null;
  const r4v = (r: DOMRect) => [round(r.left), round(r.top), round(r.width), round(r.height)];
  const pages = [...el.querySelectorAll<HTMLElement>(".page")].map((p) => ({ n: Number(p.dataset.page), rect: r4v(p.getBoundingClientRect()) }));
  const col = el.querySelector<HTMLElement>("#note");
  let note = null;
  if (col) {
    // images in note px: both rects are in the column's own (possibly zoomed) space, so divide by its apparent zoom
    const c = col.getBoundingClientRect(), z = c.width / 720;
    const wrap = (col.parentElement ?? col).getBoundingClientRect();
    const loaded = [...col.querySelectorAll<HTMLImageElement>("img")].every((i) => i.complete && i.naturalHeight > 0);
    const markers = [...col.querySelectorAll<HTMLElement>("img")].filter((i) => !i.id).map((i, k) => {
      const r = i.getBoundingClientRect();
      return { id: `M${String(k + 1).padStart(2, "0")}`, rect: [round((r.left - c.left) / z), round((r.top - c.top) / z), round(r.width / z), round(r.height / z)] };
    });
    note = { rect: r4v(wrap), zoom: round(wrap.width / 720 * 1e4) / 1e4, markers: loaded ? markers : [] };
  }
  // every page of a reader, laid out or not (a zoom gesture brings unmounted pages into view): the blank-page checks
  const lay = (el as HTMLElement & { lhLayout?: () => { n: number; rect: number[] }[] }).lhLayout?.() ?? [];
  const layout = lay.map((p) => ({ n: p.n, rect: p.rect.map(round) }));
  return { pages, layout, note, scroll: [el.scrollLeft, el.scrollTop], viewport: r4v(el.getBoundingClientRect()) };
}
if (inkHost) window.lhInk = { report: () => collect(), reportNow: () => reportInkLayout(true), selectTo, clickAt, dom, ui: () => inkUi.get(), split: () => toggleSplit() };
