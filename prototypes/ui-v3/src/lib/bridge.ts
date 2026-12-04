// Module-level links between the note editor (TipTap node views) and the app/book.
import type { Book } from "@/lib/pdf";

type Bridge = {
  book: Book | null;
  cite: (page: number, quote: string) => void;
  currentPage: () => number;
};
export const bridge: Bridge = { book: null, cite: () => {}, currentPage: () => 1 };

// a small generated plot used as the sample "image" (frames on the stack per call depth)
export function samplePlot(): string {
  const c = document.createElement("canvas"); c.width = 520; c.height = 300; const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, 520, 300);
  g.strokeStyle = "#d6d3d1"; g.lineWidth = 1; for (let i = 0; i < 6; i++) { g.beginPath(); g.moveTo(50, 30 + i * 45); g.lineTo(500, 30 + i * 45); g.stroke(); }
  const vals = [1, 2, 3, 4, 3, 2, 1];
  vals.forEach((v, i) => { g.fillStyle = i === 3 ? "#7c5ce6" : "#a5b4fc"; g.fillRect(70 + i * 60, 255 - v * 45, 38, v * 45); });
  g.fillStyle = "#57534e"; g.font = "14px Inter, sans-serif"; g.fillText("frames on the stack during countdown(3)", 60, 22);
  ["call 3", "call 2", "call 1", "n=0", "ret", "ret", "ret"].forEach((t, i) => g.fillText(t, 70 + i * 60, 285));
  return c.toDataURL("image/png");
}

export const STACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 230" font-family="Inter, sans-serif" font-size="13">
<rect x="10" y="10" width="220" height="40" rx="6" fill="#f5f5f4" stroke="#a8a29e"/><text x="22" y="35" fill="#44403c">__main__</text>
${[3, 2, 1, 0].map((n, i) => `<rect x="10" y="${60 + i * 42}" width="220" height="36" rx="6" fill="${n === 0 ? "#ede9fe" : "#fff"}" stroke="${n === 0 ? "#7c5ce6" : "#a8a29e"}"/><text x="22" y="${83 + i * 42}" fill="#44403c">countdown   n = ${n}</text>`).join("")}
</svg>`;
