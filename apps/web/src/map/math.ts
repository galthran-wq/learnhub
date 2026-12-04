// Text with $…$ math -> one self-contained SVG (MathJax 3 SVG output, fontCache "none": glyphs are
// inline paths, no web fonts, so the image renders the same everywhere and stays sharp when scaled).
// Each source line is typeset as one inline formula: plain text runs become \text{…}.
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const doc = mathjax.document("", {
  InputJax: new TeX({ packages: AllPackages.filter((p) => !["bussproofs", "require", "autoload"].includes(p)) }),
  OutputJax: new SVG({ fontCache: "none" }),
});

const EX = 10; // px per ex at a 20 px font (the board text size)
const LINE_GAP = 6;

function escText(s: string) {
  return s.replace(/[\\{}$&#^_%~]/g, (c) => (c === "\\" ? "\\backslash " : "\\" + c));
}

/** Split "a $x^2$ b" into TeX for one line. "$$…$$" is display style. */
function lineToTex(line: string): string {
  const parts = line.split(/(\$\$[^$]+\$\$|\$[^$]+\$)/g).filter((p) => p !== "");
  return parts.map((p) => {
    if (p.startsWith("$$")) return `\\displaystyle{${p.slice(2, -2)}}`;
    if (p.startsWith("$")) return `{${p.slice(1, -1)}}`;
    return `\\text{${escText(p)}}`;
  }).join("");
}

export interface MathRender { svg: string; width: number; height: number; error?: string }

/** Render source (mixed text + $math$, several lines) to an SVG string and its size in px. */
export function renderMath(source: string, color = "#1e1e1e"): MathRender {
  const lines = source.split("\n");
  let y = 0, width = 0, error: string | undefined;
  const parts: string[] = [];
  for (const line of lines) {
    if (!line.trim()) { y += 2 * EX; continue; }
    const node = doc.convert(lineToTex(line), { display: false, em: 20, ex: EX, containerWidth: 2000 });
    const svgEl = adaptor.firstChild(node) as any;
    const w = parseFloat(adaptor.getAttribute(svgEl, "width")) * EX;
    const h = parseFloat(adaptor.getAttribute(svgEl, "height")) * EX;
    const html = adaptor.outerHTML(svgEl);
    if (html.includes("data-mjx-error")) error = adaptor.getAttribute(adaptor.firstChild(adaptor.firstChild(svgEl) as any) as any, "data-mjx-error") || "TeX error";
    // nested <svg> with explicit px size and position
    parts.push(html.replace(/^<svg /, `<svg x="0" y="${y}" `).replace(/ width="[^"]+"/, ` width="${w}"`).replace(/ height="[^"]+"/, ` height="${h}"`));
    y += h + LINE_GAP;
    width = Math.max(width, w);
  }
  const height = Math.max(1, y - LINE_GAP);
  width = Math.max(1, width);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" color="${color}">${parts.join("")}</svg>`;
  return { svg, width, height, error };
}

export function svgDataURL(svg: string) {
  return "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
}

/** Stable file id for a rendered source (so the same TeX maps to the same Excalidraw file). */
export async function mathFileId(source: string) {
  const h = await crypto.subtle.digest("SHA-1", new TextEncoder().encode("lh-math-v1\n" + source));
  return "math-" + [...new Uint8Array(h)].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("");
}
