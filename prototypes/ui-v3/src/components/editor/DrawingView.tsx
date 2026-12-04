import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import katex from "katex";
import { BookOpen, Image as ImageIcon, Shapes, Trash2, Type } from "lucide-react";
import { bridge, pendingPen, renderRegion, samplePlot, STACK_SVG } from "@/lib/bridge";
import { cn, uid } from "@/lib/utils";

// Everything is stored in units of a 680-wide reference block, so it scales with the note width.
const REF = 680;
type Stroke = [number, number, number][];
type El = { id: string; type: "text" | "image" | "svg" | "snippet"; x: number; y: number; w: number; h: number; text?: string; src?: string; page?: number; rect?: [number, number, number, number]; quote?: string };

export function mathHtml(s: string) {
  return s.split(/(\$[^$]+\$)/g).map(part => part.startsWith("$") && part.endsWith("$") && part.length > 2
    ? katex.renderToString(part.slice(1, -1), { throwOnError: false })
    : part.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!)).replace(/\n/g, "<br>")).join("");
}

export function DrawingView({ node, updateAttributes, selected, deleteNode }: NodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(REF);
  const k = width / REF;
  const strokes = useRef<Stroke[]>(JSON.parse(node.attrs.strokes || "[]"));
  const [els, setEls] = useState<El[]>(() => JSON.parse(node.attrs.elements || "[]"));
  const [height, setHeight] = useState<number>(node.attrs.height);
  const [active, setActive] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const elsRef = useRef(els); elsRef.current = els;

  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => setWidth(host.current?.clientWidth || REF));
    if (host.current) ro.observe(host.current); return () => ro.disconnect();
  }, []);

  const draw = () => {
    const c = canvas.current; if (!c) return; const dpr = Math.min(devicePixelRatio || 1, 2);
    c.width = width * dpr; c.height = height * k * dpr; const g = c.getContext("2d")!;
    g.setTransform(dpr * k, 0, 0, dpr * k, 0, 0); g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#1e3a8a";
    for (const s of strokes.current) for (let i = 1; i < s.length; i++) { g.lineWidth = 0.9 + 2.4 * s[i][2]; g.beginPath(); g.moveTo(s[i - 1][0], s[i - 1][1]); g.lineTo(s[i][0], s[i][1]); g.stroke(); }
  };
  useEffect(draw, [width, height, k]);

  const saveStrokes = () => updateAttributes({ strokes: JSON.stringify(strokes.current) });
  const saveEls = (next: El[]) => { setEls(next); updateAttributes({ elements: JSON.stringify(next) }); };

  // pen (or Alt + mouse) writes; returns true if it started a stroke
  const startStroke = (pointerId: number, x0: number, y0: number, p0: number, target: Element | Window) => {
    const r = host.current!.getBoundingClientRect(); const z = r.width / (host.current!.offsetWidth || 1) || 1;
    const pt = (x: number, y: number, p: number): [number, number, number] => [(x - r.left) / z / k, (y - r.top) / z / k, p || 0.5];
    const s: Stroke = [pt(x0, y0, p0)]; strokes.current.push(s);
    const move = (ev: PointerEvent) => { if (ev.pointerId !== pointerId) return; for (const ce of ev.getCoalescedEvents?.() ?? [ev]) s.push(pt(ce.clientX, ce.clientY, ce.pressure)); draw(); };
    const up = (ev: PointerEvent) => { if (ev.pointerId !== pointerId) return; target.removeEventListener("pointermove", move as any); target.removeEventListener("pointerup", up as any); saveStrokes(); };
    target.addEventListener("pointermove", move as any); target.addEventListener("pointerup", up as any);
  };
  const onDown = (e: React.PointerEvent) => {
    if (!(e.pointerType === "pen" || (e.pointerType === "mouse" && e.altKey))) return;
    e.preventDefault(); e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId);
    startStroke(e.pointerId, e.clientX, e.clientY, e.pressure, e.currentTarget);
  };
  // a stroke begun under the note continues here
  useEffect(() => {
    const p = pendingPen.current; if (!p || !node.attrs.fresh) return;
    pendingPen.current = null; updateAttributes({ fresh: false });
    startStroke(p.pointerId, p.x, p.y, p.pressure, window);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const el = host.current!; const t = (e: TouchEvent) => { if ([...e.touches].some(x => (x as any).touchType === "stylus")) e.preventDefault(); };
    el.addEventListener("touchstart", t, { passive: false }); return () => el.removeEventListener("touchstart", t);
  }, []);

  // move / resize elements with a finger or the mouse
  const drag = (e: React.PointerEvent, id: string, mode: "move" | "resize") => {
    if (e.pointerType === "pen" || e.altKey) return;
    e.stopPropagation(); e.preventDefault(); setActive(id);
    const el0 = elsRef.current.find(x => x.id === id)!; const sx = e.clientX, sy = e.clientY; let moved = false;
    const hr = host.current!.getBoundingClientRect(); const z = hr.width / (host.current!.offsetWidth || 1) || 1;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / z / k, dy = (ev.clientY - sy) / z / k; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      setEls(cur => cur.map(x => x.id !== id ? x : mode === "move"
        ? { ...x, x: Math.max(0, Math.min(REF - 40, el0.x + dx)), y: Math.max(0, el0.y + dy) }
        : (x.type === "text" ? { ...x, w: Math.max(80, el0.w + dx), h: Math.max(36, el0.h + dy) } : { ...x, w: Math.max(60, el0.w + dx), h: Math.max(40, (el0.w + dx) * el0.h / el0.w) })));
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      const cur = elsRef.current; const me = cur.find(x => x.id === id)!;
      const need = me.y + me.h + 16; if (need > height) { setHeight(need); updateAttributes({ height: need }); }
      updateAttributes({ elements: JSON.stringify(cur) });
      if (!moved && mode === "move" && me.type === "snippet" && me.page) bridge.cite(me.page, me.quote ?? "");
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const resizeBlock = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation(); const sy = e.clientY, h0 = height;
    const hr = host.current!.getBoundingClientRect(); const z = hr.width / (host.current!.offsetWidth || 1) || 1;
    const move = (ev: PointerEvent) => setHeight(Math.max(140, h0 + (ev.clientY - sy) / z / k));
    const up = (ev: PointerEvent) => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); updateAttributes({ height: Math.max(140, h0 + (ev.clientY - sy) / z / k) }); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };

  const add = async (type: El["type"]) => {
    const n = elsRef.current.length; const x = 30 + (n % 3) * 40, y = 24 + (n % 4) * 30;
    let el: El;
    if (type === "text") el = { id: uid(), type, x, y, w: 260, h: 64, text: "Text with math: $n - 1$" };
    else if (type === "image") el = { id: uid(), type, x, y, w: 300, h: 173, src: samplePlot() };
    else if (type === "svg") el = { id: uid(), type, x, y, w: 200, h: 192, src: "data:image/svg+xml;utf8," + encodeURIComponent(STACK_SVG) };
    else {
      const page = bridge.currentPage(); const rect: [number, number, number, number] = [0.12, 0.08, 0.76, 0.28];
      el = { id: uid(), type, x, y, w: 340, h: 340 * (rect[3] * 11) / (rect[2] * 8.5), page, rect, quote: "" };
    }
    const next = [...elsRef.current, el]; saveEls(next); setActive(el.id);
    const need = el.y + el.h + 16; if (need > height) { setHeight(need); updateAttributes({ height: need }); }
  };
  const remove = () => { if (!active) return; saveEls(elsRef.current.filter(x => x.id !== active)); setActive(null); };

  return (
    <NodeViewWrapper className={cn("drawing-block group/draw relative my-4 select-none rounded-xl border bg-white", selected ? "border-indigo-300 ring-2 ring-indigo-100" : "border-stone-200")} data-drawing-block="">
      <div ref={host} className="relative w-full overflow-hidden rounded-xl" style={{ height: height * k, backgroundImage: "radial-gradient(#e7e5e4 1px, transparent 1px)", backgroundSize: `${20 * k}px ${20 * k}px` }}
        onPointerDown={e => { onDown(e); if (!e.defaultPrevented && e.target === e.currentTarget) setActive(null); }} contentEditable={false}>
        {els.map(el => (
          <div key={el.id} data-el={el.type} className={cn("absolute rounded-md", active === el.id ? "outline outline-2 outline-indigo-400" : "hover:outline hover:outline-1 hover:outline-stone-300", el.type === "text" && "bg-white/80 px-2 py-1", el.type === "snippet" && "cursor-pointer border border-amber-200 bg-white shadow-sm")}
            style={{ left: el.x * k, top: el.y * k, width: el.w * k, height: el.h * k }}
            onPointerDown={e => { if (editing === el.id) return; drag(e, el.id, "move"); }}
            onDoubleClick={() => el.type === "text" && setEditing(el.id)}>
            {el.type === "text" && (editing === el.id ? (
              <textarea autoFocus defaultValue={el.text} onBlur={e => { saveEls(elsRef.current.map(x => x.id === el.id ? { ...x, text: e.target.value } : x)); setEditing(null); }}
                onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) (e.target as HTMLTextAreaElement).blur(); }}
                className="h-full w-full resize-none bg-transparent text-[14px] leading-snug outline-none" style={{ fontSize: 14 * k }} />
            ) : <div className="h-full overflow-hidden text-stone-800" style={{ fontSize: 14 * k, lineHeight: 1.4 }} dangerouslySetInnerHTML={{ __html: mathHtml(el.text ?? "") }} />)}
            {(el.type === "image" || el.type === "svg") && <img src={el.src} alt="" draggable={false} className="h-full w-full rounded-md object-contain" />}
            {el.type === "snippet" && <Snippet el={el} k={k} />}
            {active === el.id && <div onPointerDown={e => drag(e, el.id, "resize")} className="absolute -bottom-1.5 -right-1.5 size-3.5 cursor-nwse-resize rounded-full border-2 border-white bg-indigo-500 shadow" />}
          </div>
        ))}
        <canvas ref={canvas} className="pointer-events-none absolute inset-0" style={{ width, height: height * k }} />
        <div className={cn("absolute right-2 top-2 flex items-center gap-0.5 rounded-lg border border-stone-200 bg-white/95 p-0.5 shadow-sm transition-opacity", selected || active ? "opacity-100" : "opacity-0 group-hover/draw:opacity-100 max-lg:opacity-100")}
          onPointerDown={e => e.stopPropagation()}>
          {([["text", Type, "Text box"], ["image", ImageIcon, "Image"], ["svg", Shapes, "Figure"], ["snippet", BookOpen, "Snippet from the book"]] as const).map(([t, Icon, label]) => (
            <button key={t} title={label} aria-label={label} data-add={t} onClick={() => add(t)} className="flex size-7 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100"><Icon className="size-4" /></button>
          ))}
          {active && <button title="Delete item" aria-label="Delete item" onClick={remove} className="flex size-7 items-center justify-center rounded-md text-stone-500 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>}
          <span className="px-1.5 text-[11px] text-stone-400 max-lg:hidden">Pencil draws · Alt+drag with a mouse</span>
          <button title="Delete drawing" aria-label="Delete drawing" onClick={() => deleteNode()} className="flex size-7 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100"><Trash2 className="size-3.5" /></button>
        </div>
      </div>
      <div onPointerDown={resizeBlock} title="Drag to resize" className="absolute inset-x-0 -bottom-1.5 flex h-3 cursor-ns-resize justify-center" contentEditable={false}>
        <span className="mt-1 h-1 w-10 rounded-full bg-stone-300 opacity-0 transition-opacity group-hover/draw:opacity-100 max-lg:opacity-100" />
      </div>
    </NodeViewWrapper>
  );
}

function Snippet({ el, k }: { el: El; k: number }) {
  const [src, setSrc] = useState("");
  useEffect(() => { if (el.page && el.rect) renderRegion(el.page, el.rect, 680).then(setSrc); }, [el.page, el.rect]);
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">{src ? <img src={src} alt="" draggable={false} className="h-full w-full object-cover object-top" /> : <div className="p-2 text-[12px] text-stone-400">Rendering p. {el.page}…</div>}</div>
      <div className="border-t border-amber-100 bg-amber-50/60 px-2 py-0.5 text-amber-800" style={{ fontSize: Math.max(10, 11.5 * k) }}>Think Python, p. {el.page} · tap to open</div>
    </div>
  );
}
