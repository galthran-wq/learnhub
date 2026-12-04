import { Excalidraw, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";

const PAGE = (p: number, q?: string) => `https://learnhub.app/page/${p}` + (q ? `?q=${encodeURIComponent(q)}` : "");
const MAP = (name: string) => `https://learnhub.app/map/${name}`;

type Box = { type: "rectangle"; id: string; x: number; y: number; width: number; height: number; [k: string]: unknown };
const box = (id: string, x: number, y: number, text: string, link?: string, bg = "#ffffff", w = 230, h = 64): Box =>
  ({ type: "rectangle", id, x, y, width: w, height: h, backgroundColor: bg, fillStyle: "solid", strokeColor: "#57534e", roughness: 0, roundness: { type: 3 }, label: { text, fontSize: 18, fontFamily: 2 }, link });
const arrow = (a: Box, b: Box, label?: string) => {
  const side = Math.abs(a.y - b.y) < 10, ltr = b.x > a.x;
  const sx = side ? (ltr ? a.x + a.width : a.x) : a.x + a.width / 2, sy = side ? a.y + a.height / 2 : a.y + a.height;
  const ex = side ? (ltr ? b.x : b.x + b.width) : b.x + b.width / 2, ey = side ? b.y + b.height / 2 : b.y;
  return { type: "arrow", x: sx, y: sy, width: ex - sx, height: ey - sy, start: { id: a.id }, end: { id: b.id }, strokeColor: "#a8a29e", roughness: 0, label: label ? { text: label, fontSize: 14, fontFamily: 2 } : undefined };
};
const note = (x: number, y: number, text: string) => ({ type: "text", x, y, text, fontSize: 16, fontFamily: 2, strokeColor: "#a8a29e" });

const MAPS: Record<string, () => any[]> = {
  overview() {
    const b = { c3: box("c3", 0, 0, "3 · Functions", PAGE(39)), c4: box("c4", 300, 0, "4 · Interface design", PAGE(51)), c5: box("c5", 600, 0, "5 · Conditionals\nand recursion", MAP("ch5"), "#eef2ff", 230, 80), c6: box("c6", 600, 180, "6 · Fruitful functions", PAGE(73)), c7: box("c7", 300, 180, "7 · Iteration", PAGE(85)), ex: box("ex", 0, 180, "Exercises I got wrong", undefined, "#fefce8") };
    return [...Object.values(b), arrow(b.c3, b.c4), arrow(b.c4, b.c5), arrow(b.c5, b.c6, "returns values"), arrow(b.c6, b.c7), note(0, 310, "Boxes with a link icon open the passage. The blue box opens a submap.")];
  },
  ch5() {
    const b = { cond: box("cond", 0, 0, "Conditionals", PAGE(63)), rec: box("rec", 300, 0, "Recursion", PAGE(65, "A function that calls itself is recursive"), "#eef2ff"), base: box("base", 0, 180, "Base case", PAGE(66, "The bottom of the stack, where n=0, is called the base case"), "#f0fdf4"), stack: box("stack", 300, 180, "Stack diagrams", PAGE(66, "Every time a function gets called, Python creates a frame")), inf: box("inf", 600, 180, "Infinite recursion", PAGE(67, "review your function to confirm that there is a base case")) };
    return [...Object.values(b), arrow(b.cond, b.rec), arrow(b.rec, b.base, "needs"), arrow(b.rec, b.stack, "picture it"), arrow(b.rec, b.inf, "no base case"), note(0, 310, "Each box links to the exact passage in the book.")];
  },
};

type Props = { name: string; onOpenPage: (page: number, q: string | null) => void; onOpenMap: (name: string) => void };
export default function MapView({ name, onOpenPage, onOpenMap }: Props) {
  const elements = convertToExcalidrawElements(MAPS[name]() as any, { regenerateIds: false });
  return (
    <div className="excalidraw-host relative h-full">
      <Excalidraw key={name}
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
      <div className="pointer-events-auto absolute bottom-16 left-1/2 z-10 -translate-x-1/2 rounded-md border border-stone-200 bg-white px-3 py-1 text-[13px] text-stone-600 shadow-sm">
        {name === "ch5" ? (<><button className="text-indigo-600 hover:underline" onClick={() => onOpenMap("overview")}>Book overview</button> / Chapter 5</>) : "Book overview"}
      </div>
    </div>
  );
}
