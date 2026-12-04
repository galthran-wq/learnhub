import { useRef } from "react";
import { Excalidraw, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { ChevronRight } from "lucide-react";
import { mapPath } from "@/lib/maps";

const PAGE = (p: number, q?: string) => `https://learnhub.app/page/${p}` + (q ? `?q=${encodeURIComponent(q)}` : "");
const MAP = (name: string) => `https://learnhub.app/map/${name}`;

type Box = { type: "rectangle"; id: string; x: number; y: number; width: number; height: number; [k: string]: unknown };
const box = (id: string, x: number, y: number, text: string, link?: string, bg = "#ffffff", w = 230, h = 64): Box =>
  ({ type: "rectangle", id, x, y, width: w, height: h, backgroundColor: bg, fillStyle: "solid", strokeColor: "#57534e", roughness: 0, roundness: { type: 3 }, label: { text, fontSize: 18, fontFamily: 2 }, link });
// a box that opens a submap: drawn as a small stack of cards
const sub = (id: string, x: number, y: number, text: string, name: string, w = 230, h = 72) => [
  { type: "rectangle", id: id + "-l2", x: x + 10, y: y - 10, width: w, height: h, backgroundColor: "#eef2ff", fillStyle: "solid", strokeColor: "#a5b4fc", roughness: 0, roundness: { type: 3 }, locked: true },
  { type: "rectangle", id: id + "-l1", x: x + 5, y: y - 5, width: w, height: h, backgroundColor: "#eef2ff", fillStyle: "solid", strokeColor: "#a5b4fc", roughness: 0, roundness: { type: 3 }, locked: true },
  box(id, x, y, text, MAP(name), "#eef2ff", w, h),
];
const arrow = (a: Box, b: Box, label?: string) => {
  const side = Math.abs(a.y - b.y) < 10, ltr = b.x > a.x;
  const sx = side ? (ltr ? a.x + a.width : a.x) : a.x + a.width / 2, sy = side ? a.y + a.height / 2 : a.y + a.height;
  const ex = side ? (ltr ? b.x : b.x + b.width) : b.x + b.width / 2, ey = side ? b.y + b.height / 2 : b.y;
  const bind = side ? { start: { id: a.id }, end: { id: b.id } } : {};
  return { type: "arrow", x: sx, y: sy + (side ? 0 : 6), width: ex - sx || 0.5, height: ey - sy - (side ? 0 : 12) || 0.5, ...bind, strokeColor: "#a8a29e", roughness: 0, label: label ? { text: label, fontSize: 14, fontFamily: 2 } : undefined };
};
const note = (x: number, y: number, text: string) => ({ type: "text", x, y, text, fontSize: 16, fontFamily: 2, strokeColor: "#a8a29e" });
const last = (a: any[]) => a[a.length - 1] as Box;

const MAPS: Record<string, () => any[]> = {
  overview() {
    const c3 = box("c3", 0, 0, "3 · Functions", PAGE(39)), c4 = box("c4", 300, 0, "4 · Interface design", PAGE(51));
    const s5 = sub("c5", 600, 0, "5 · Conditionals\nand recursion", "ch5"), s6 = sub("c6", 600, 190, "6 · Fruitful functions", "ch6");
    const c7 = box("c7", 300, 190, "7 · Iteration", PAGE(85)), ex = box("ex", 0, 190, "Exercises I got wrong", undefined, "#fefce8");
    return [c3, c4, ...s5, ...s6, c7, ex, arrow(c3, c4), arrow(c4, last(s5)), arrow(last(s5), last(s6), "returns values"), arrow(last(s6), c7),
      note(0, 320, "Stacked boxes open a submap. Other boxes open the passage.")];
  },
  ch5() {
    const cond = box("cond", 0, 0, "Conditionals", PAGE(63)), s = sub("rec", 300, 0, "Recursion", "ch5-rec");
    const base = box("base", 0, 190, "Base case", PAGE(66, "The bottom of the stack, where n=0, is called the base case"), "#f0fdf4");
    const stack = box("stack", 300, 190, "Stack diagrams", PAGE(66, "Every time a function gets called, Python creates a frame"));
    const inf = box("inf", 600, 190, "Infinite recursion", PAGE(67, "review your function to confirm that there is a base case"));
    return [cond, ...s, base, stack, inf, arrow(cond, last(s)), arrow(last(s), base, "needs"), arrow(last(s), stack, "picture it"), arrow(last(s), inf, "no base case"),
      note(0, 320, "Each box links to the exact passage in the book.")];
  },
  "ch5-rec"() {
    const cd = box("cd", 0, 0, "countdown(n)", PAGE(65, "def countdown(n):"), "#eef2ff");
    const pn = box("pn", 300, 0, "print_n(s, n)", PAGE(65, "As another example, we can write a function that prints a string n times."));
    const tr = box("tr", 0, 170, "Trace one call at a time", PAGE(65, "The execution of countdown begins with n=3"));
    const fig = box("fig", 300, 170, "Figure 5.1 stack", PAGE(66, "Figure 5.1: Stack diagram."));
    const base = box("base", 0, 340, "n = 0 is the base case", PAGE(66, "The bottom of the stack, where n=0, is called the base case"), "#f0fdf4");
    const err = box("err", 300, 340, "Max recursion depth", PAGE(67, "review your function to confirm that there is a base case"), "#fef2f2");
    return [cd, pn, tr, fig, base, err, arrow(cd, pn, "same shape"), arrow(cd, tr), arrow(tr, fig, "as a picture"), arrow(tr, base), arrow(base, err, "missing")];
  },
  ch6() {
    const rv = box("rv", 0, 0, "Return values", PAGE(73)), inc = box("inc", 300, 0, "Incremental development", PAGE(74));
    const bf = box("bf", 0, 170, "Boolean functions", PAGE(76)), mr = box("mr", 300, 170, "More recursion", PAGE(77), "#eef2ff");
    const lf = box("lf", 600, 170, "Leap of faith", PAGE(79), "#f0fdf4");
    return [rv, inc, bf, mr, lf, arrow(rv, inc), arrow(rv, bf), arrow(bf, mr), arrow(mr, lf, "trust the call"), note(0, 300, "Chapter 6 builds on the recursion from chapter 5.")];
  },
};

type Props = { name: string; onOpenPage: (page: number, q: string | null) => void; onOpenMap: (name: string) => void };
export default function MapView({ name, onOpenPage, onOpenMap }: Props) {
  const path = mapPath(name);
  const prevDepth = useRef(path.length);
  const dir = path.length >= prevDepth.current ? "slide-in-right" : "slide-in-left";
  prevDepth.current = path.length;
  const elements = convertToExcalidrawElements(MAPS[name]() as any, { regenerateIds: false });
  return (
    <div className="excalidraw-host relative h-full overflow-hidden">
      <div key={name} className={`h-full ${dir}`}>
        <Excalidraw
          excalidrawAPI={(api: any) => setTimeout(() => api?.scrollToContent(undefined, { fitToContent: true, animate: false }), 300)}
          initialData={{ elements, appState: { viewBackgroundColor: "#fafaf9", currentItemFontFamily: 2, currentItemRoughness: 0 }, scrollToContent: true }}
          onLinkOpen={(el: any, e: any) => {
            const link: string = el.link || ""; if (!link.startsWith("https://learnhub.app/")) return;
            e.preventDefault();
            const u = new URL(link); const [, kind, arg] = u.pathname.split("/");
            if (kind === "page") onOpenPage(+arg, u.searchParams.get("q"));
            if (kind === "map") onOpenMap(arg);
          }}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false } }} />
      </div>
      <nav id="map-crumbs" className="pointer-events-auto absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-stone-200 bg-white/95 px-3 py-1 text-[13px] text-stone-600 shadow-sm backdrop-blur">
        {path.map((n, i) => (
          <span key={n.name} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="size-3.5 text-stone-300" />}
            {i < path.length - 1 ? <button data-crumb={n.name} className="text-indigo-600 hover:underline" onClick={() => onOpenMap(n.name)}>{n.title.replace(/^Chapter (\d+):.*/, "Chapter $1")}</button> : <span className="font-medium text-stone-800">{n.title.replace(/^Chapter (\d+):.*/, "Chapter $1")}</span>}
          </span>
        ))}
      </nav>
    </div>
  );
}
