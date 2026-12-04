import { useLayoutEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { uid } from "@/lib/utils";

// Ink over the note, in note coordinates on the fixed-width column. It stays exactly where it was drawn;
// you move it yourself with the lasso.
export type InkStroke = { id: string; pts: [number, number, number][] };
export type InkTool = "pen" | "lasso";

type Props = { host: React.RefObject<HTMLDivElement | null>; strokes: InkStroke[]; onChange: (s: InkStroke[]) => void; tool: InkTool };
type Box = { x: number; y: number; w: number; h: number };

export function InkOverlay({ host, strokes, onChange, tool }: Props) {
  const [live, setLive] = useState<[number, number, number][] | null>(null);
  const [lasso, setLasso] = useState<[number, number][] | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [offset, setOffset] = useState<[number, number]>([0, 0]);
  const strokesRef = useRef(strokes); strokesRef.current = strokes;
  const toolRef = useRef(tool); toolRef.current = tool;
  const selRef = useRef(sel); selRef.current = sel;

  useLayoutEffect(() => {
    const el = host.current; if (!el) return;
    const local = (ev: PointerEvent): [number, number, number] => { const r = el.getBoundingClientRect(); const z = r.width / (el.offsetWidth || 1) || 1; return [(ev.clientX - r.left) / z, (ev.clientY - r.top) / z, ev.pressure || 0.5]; };
    const touch = (e: TouchEvent) => { if ([...e.touches].some(t => (t as any).touchType === "stylus") && !(e.target as HTMLElement).closest("[data-drawing-block]")) e.preventDefault(); };
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-drawing-block],[data-image-tools],[data-resize],#note-tail,[data-ink-ui]")) return;
      const pen = e.pointerType === "pen", alt = e.pointerType === "mouse" && e.altKey;
      const wantLasso = (pen && toolRef.current === "lasso") || (alt && e.shiftKey);
      if (!pen && !alt) { if (selRef.current.length) setSel([]); return; }
      e.preventDefault(); el.setPointerCapture(e.pointerId); setSel([]);
      const p0 = local(e);
      let mode: "draw" | "lasso" = wantLasso ? "lasso" : "draw";
      const pts: [number, number, number][] = [p0];
      if (mode === "lasso") setLasso([[p0[0], p0[1]]]); else setLive([p0]);
      // long-press with the Pencil turns into a lasso
      let still = true; const timer = pen && mode === "draw" ? window.setTimeout(() => { if (still) { mode = "lasso"; setLive(null); setLasso([[p0[0], p0[1]]]); pts.length = 1; } }, 550) : 0;
      const move = (ev: PointerEvent) => {
        for (const ce of ev.getCoalescedEvents?.() ?? [ev]) { const p = local(ce); if (Math.hypot(p[0] - p0[0], p[1] - p0[1]) > 5) still = false; pts.push(p); }
        if (mode === "lasso") setLasso(pts.map(p => [p[0], p[1]])); else setLive([...pts]);
      };
      const up = () => {
        clearTimeout(timer); el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up);
        if (mode === "lasso") {
          const poly = pts.map(p => [p[0], p[1]] as [number, number]); setLasso(null);
          const picked = strokesRef.current.filter(s => s.pts.filter(p => inside(p, poly)).length >= s.pts.length * 0.5).map(s => s.id);
          setSel(picked);
        } else { setLive(null); if (pts.length > 1) onChange([...strokesRef.current, { id: uid(), pts }]); }
      };
      el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
    };
    el.addEventListener("pointerdown", down); el.addEventListener("touchstart", touch, { passive: false });
    return () => { el.removeEventListener("pointerdown", down); el.removeEventListener("touchstart", touch); };
  }, [host, onChange]);

  // drag the selection with anything: Pencil, finger or mouse
  const startMove = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation(); const el = host.current!; const r = el.getBoundingClientRect(); const z = r.width / (el.offsetWidth || 1) || 1;
    const sx = e.clientX, sy = e.clientY; let d: [number, number] = [0, 0];
    const move = (ev: PointerEvent) => { d = [(ev.clientX - sx) / z, (ev.clientY - sy) / z]; setOffset(d); };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); setOffset([0, 0]);
      const ids = new Set(selRef.current);
      onChange(strokesRef.current.map(s => ids.has(s.id) ? { ...s, pts: s.pts.map(([x, y, p]) => [x + d[0], y + d[1], p] as [number, number, number]) } : s));
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const del = () => { const ids = new Set(sel); onChange(strokes.filter(s => !ids.has(s.id))); setSel([]); };

  const selected = new Set(sel);
  const box = bbox(strokes.filter(s => selected.has(s.id)));
  const path = (pts: [number, number, number][], dx = 0, dy = 0) => pts.map((p, i) => `${i ? "L" : "M"}${(p[0] + dx).toFixed(1)} ${(p[1] + dy).toFixed(1)}`).join(" ");
  return (
    <>
      <svg id="ink-overlay" className="pointer-events-none absolute inset-0 z-[5] overflow-visible" width="100%" height="100%">
        {strokes.map(s => {
          const on = selected.has(s.id);
          return <path key={s.id} data-stroke={s.id} data-selected={on || undefined} d={path(s.pts, on ? offset[0] : 0, on ? offset[1] : 0)} fill="none"
            stroke={on ? "#4f46e5" : "#1e3a8a"} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />;
        })}
        {live && <path d={path(live)} fill="none" stroke="#1e3a8a" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />}
        {lasso && <path id="lasso" d={lasso.map((p, i) => `${i ? "L" : "M"}${p[0]} ${p[1]}`).join(" ") + " Z"} fill="rgba(99,102,241,0.06)" stroke="#6366f1" strokeWidth={1.4} strokeDasharray="5 4" />}
      </svg>
      {box && (
        <div data-ink-ui="" id="ink-selection" onPointerDown={startMove} className="absolute z-[6] cursor-move touch-none select-none rounded-md border border-dashed border-indigo-400 bg-indigo-500/5"
          style={{ left: box.x - 12 + offset[0], top: box.y + box.h / 2 - Math.max(box.h + 24, 40) / 2 + offset[1], width: box.w + 24, height: Math.max(box.h + 24, 40) }}>
          <div className="absolute -top-11 left-0 flex select-none items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white p-0.5 text-[12px] shadow" onPointerDown={e => e.stopPropagation()}>
            <span className="px-2 text-stone-500">{sel.length} stroke{sel.length > 1 ? "s" : ""} · drag to move</span>
            <button id="ink-delete" onClick={del} className="flex h-7 items-center gap-1 rounded-md px-2 text-stone-600 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-3.5" />Delete</button>
          </div>
        </div>
      )}
    </>
  );
}

function inside([x, y]: [number, number, number] | [number, number], poly: [number, number][]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi) c = !c;
  }
  return c;
}
function bbox(ss: InkStroke[]): Box | null {
  if (!ss.length) return null; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const s of ss) for (const [x, y] of s.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
