// The tutor's transient page annotations (annotate: arrow, brace, underline, margin_note), drawn from the
// resolved glyph geometry of the passages they name. They draw themselves in (ui-v3).
import type { Ann, QuoteRef } from "@/lib/annotations";
import { bbox, bracePath, fitLabel, gutterArrow, labelFont, marginArrow, underlinePaths, type Box, type LabelSpot } from "@/lib/annot";
import type { Rect } from "@/lib/glyphs";

export type Geo = { rects: Map<string, Rect[]>; cols: Map<number, [number, number]> };
export const qkey = (page: number, quote: string) => `${page}|${quote}`;
const pageOf = (geo: Geo, r: QuoteRef) => geo.rects.get(qkey(r.page, r.quote) + "|page")?.[0]?.[0] ?? r.page;
const rectsOf = (geo: Geo, r: QuoteRef) => geo.rects.get(qkey(r.page, r.quote));

function ArrowDefs({ id }: { id: string }) {
  return <defs><marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0.5L10 5L0 9.5z" fill="var(--color-ai)" /></marker></defs>;
}
const labelSize = (zoom: number) => Math.max(11.5, Math.min(14, 12 * zoom));
/** A label, one line or several (centred on y). */
function AnnLabel({ x, y, text, lines, zoom, anchor = "start" }: { x: number; y: number; text: string; lines?: string[]; zoom: number; anchor?: "start" | "end" | "middle" }) {
  const ls = lines ?? [text];
  return <text x={x} y={y} textAnchor={anchor} fill="var(--color-ai)" fontSize={labelSize(zoom)} fontStyle="italic" fontFamily="Inter, sans-serif"
    stroke="white" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke" className="draw-fade" data-ann-label>
    {ls.map((l, i) => <tspan key={i} x={x} dy={i === 0 ? `${0.35 - (ls.length - 1) * 0.6}em` : "1.2em"}>{l}</tspan>)}
  </text>;
}
const Label = ({ spot, y, text, zoom }: { spot: LabelSpot; y: number; text: string; zoom: number }) =>
  <AnnLabel x={spot.x} y={y} text={text} lines={spot.lines} zoom={zoom} anchor={spot.anchor} />;

type MarginItem = { id: string; top: number; anchor: { x: number; y: number } };

/** roomL / roomR: the px free beyond this page's left and right edges (to the content's edge, or to the gutter's
 *  middle in a spread), so labels never go where the viewer can't scroll, or onto the other page. */
export function AnnLayer({ n, anns, geo, zoom, w, h, narrow, side = "right", marginNotes, roomL = 0, roomR = 0 }: { n: number; anns: Ann[]; geo: Geo; zoom: number; w: number; h: number; narrow: boolean; side?: "left" | "right"; marginNotes: MarginItem[]; roomL?: number; roomR?: number }) {
  const font = labelFont(labelSize(zoom));
  const minX = -roomL + 4, maxX = w + roomR - 4;
  const edge = (geo.cols.get(n)?.[1] ?? w / zoom * 0.88) * zoom + 6;
  const edgeL = (geo.cols.get(n)?.[0] ?? w / zoom * 0.12) * zoom - 6;
  type Local = { a: Ann; boxes?: Box[]; arrow?: { d: string; apex: { x: number; y: number } }; rects?: Rect[]; box?: Box };
  const local = anns.flatMap((a): Local[] => {
    if (a.kind === "arrow") {
      const pa = pageOf(geo, a.from), pb = pageOf(geo, a.to);
      if (pa !== n && pb !== n) return [];
      const ra = rectsOf(geo, a.from), rb = rectsOf(geo, a.to);
      const boxes = [pa === n ? ra : undefined, pb === n ? rb : undefined].filter(Boolean).map((r) => bbox(r!, zoom));
      if (pa !== pb) return boxes.length ? [{ a, boxes }] : [];
      if (!ra || !rb) return [];
      return [{ a, boxes, arrow: marginArrow(boxes[0], boxes[1], edge) }];
    }
    const ref = a.kind === "margin_note" ? a.at : a.span;
    if (pageOf(geo, ref) !== n) return [];
    const r = rectsOf(geo, ref);
    if (!r) return [];
    return [{ a, rects: r, box: bbox(r, zoom) }];
  });
  if (!local.length && !marginNotes.length) return null;
  return (
    <svg className="pointer-events-none absolute left-0 top-0 z-[3] overflow-visible" width={w} height={h} viewBox={`0 0 ${w} ${h}`} data-ann-layer={n}>
      <ArrowDefs id={`ah${n}`} />
      {local.map((l) => {
        const a = l.a;
        if (a.kind === "arrow" && l.boxes) return (
          <g key={a.id} data-ann={a.id} data-ann-kind="arrow">
            {l.boxes.map((b, i) => <rect key={i} x={b.l} y={b.t} width={b.r - b.l} height={b.b - b.t} rx={4} fill="rgba(109,74,224,0.06)" stroke="var(--color-ai)" strokeOpacity={0.55} strokeWidth={1.2} className="draw-fade-quick" />)}
            {l.arrow && <>
              <path className="draw-in" pathLength={1} d={l.arrow.d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" markerEnd={`url(#ah${n})`} />
              {a.label && <Label y={l.arrow.apex.y} text={a.label} zoom={zoom} spot={fitLabel(a.label, font, narrow ? "left" : "right", {
                left: { x: l.arrow.apex.x - 8, room: l.arrow.apex.x - 8 - minX }, right: { x: l.arrow.apex.x + 6, room: maxX - l.arrow.apex.x - 6 } })} />}
            </>}
          </g>
        );
        if (a.kind === "brace" && l.box) {
          // the brace goes on the left of the lines, unless its label only fits on the right (then it goes there too)
          const L = bracePath(l.box, "left"), R = bracePath(l.box, "right");
          const spot = a.label ? fitLabel(a.label, font, "left", { left: { x: L.tip.x - 5, room: L.tip.x - 5 - minX }, right: { x: R.tip.x + 5, room: maxX - R.tip.x - 5 } }) : null;
          const b = spot?.side === "right" ? R : L;
          return (
            <g key={a.id} data-ann={a.id} data-ann-kind="brace" data-brace-side={spot?.side ?? "left"}>
              <path className="draw-in" pathLength={1} d={b.d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
              {a.label && spot && <Label spot={spot} y={b.tip.y} text={a.label} zoom={zoom} />}
            </g>
          );
        }
        if (a.kind === "underline" && l.rects) return (
          <g key={a.id} data-ann={a.id} data-ann-kind="underline">
            {underlinePaths(l.rects, zoom).map((d, i) => <path key={i} className="draw-in" pathLength={1} d={d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" />)}
          </g>
        );
        return null;
      })}
      {!narrow && marginNotes.map((p) => (
        <path key={"lead" + p.id} d={side === "left"
          ? `M ${Math.min(p.anchor.x - 2, edgeL)} ${p.anchor.y} C -6 ${p.anchor.y}, -6 ${p.top + 12}, -18 ${p.top + 12}`
          : `M ${Math.max(p.anchor.x + 2, edge)} ${p.anchor.y} C ${w + 6} ${p.anchor.y}, ${w + 6} ${p.top + 12}, ${w + 18} ${p.top + 12}`} fill="none" stroke="var(--color-ai)" strokeOpacity={0.5} strokeWidth={1.2} strokeDasharray="3 3" className="draw-fade" />
      ))}
    </svg>
  );
}

/**
 * Arrows whose two ends are on different pages, drawn over all the pages. Within one spread the arrow goes straight
 * across the gutter; between rows it curves through the right margin.
 */
export function CrossArrows({ anns, geo, tops, left, sizes, zoom, narrow, visible, sameRow }: { anns: Ann[]; geo: Geo; tops: number[]; left: (n: number) => number; sizes: { w: number; h: number }[]; zoom: number; narrow: boolean; visible: number[]; sameRow?: (a: number, b: number) => boolean }) {
  const out = anns.flatMap((a) => {
    if (a.kind !== "arrow") return [];
    const pa = pageOf(geo, a.from), pb = pageOf(geo, a.to);
    if (pa === pb || !visible.includes(pa) || !visible.includes(pb)) return [];
    const ra = rectsOf(geo, a.from), rb = rectsOf(geo, a.to);
    if (!ra || !rb) return [];
    const A = bbox(ra, zoom, 4, 2, left(pa), tops[pa - 1]);
    const B = bbox(rb, zoom, 4, 2, left(pb), tops[pb - 1]);
    if (sameRow?.(pa, pb)) return [{ a, route: "gutter", ...gutterArrow(A, B) }];
    const col = Math.max(geo.cols.get(pa)?.[1] ?? sizes[pa - 1].w * 0.88, geo.cols.get(pb)?.[1] ?? sizes[pb - 1].w * 0.88);
    return [{ a, route: "margin", ...marginArrow(A, B, Math.max(left(pa) + (geo.cols.get(pa)?.[1] ?? sizes[pa - 1].w * 0.88) * zoom, left(pb) + (geo.cols.get(pb)?.[1] ?? sizes[pb - 1].w * 0.88) * zoom, left(pa) + col * zoom) + 6) }];
  });
  if (!out.length) return null;
  return (
    <svg className="pointer-events-none absolute left-0 top-0 z-[5] overflow-visible" width="1" height="1" id="cross-arrows">
      <ArrowDefs id="ah-x" />
      {out.map(({ a, d, apex, route }) => (
        <g key={a.id} data-ann={a.id} data-ann-kind="arrow" data-arrow-route={route}>
          <path className="draw-in" pathLength={1} d={d} fill="none" stroke="var(--color-ai)" strokeWidth={1.8} strokeLinecap="round" markerEnd="url(#ah-x)" />
          {a.kind === "arrow" && a.label && (route === "gutter" ? <AnnLabel x={apex.x} y={apex.y - 10} text={a.label} zoom={zoom} anchor="middle" />
            : <AnnLabel x={narrow ? apex.x - 8 : apex.x + 6} y={apex.y} text={a.label} zoom={zoom} anchor={narrow ? "end" : "start"} />)}
        </g>
      ))}
    </svg>
  );
}
