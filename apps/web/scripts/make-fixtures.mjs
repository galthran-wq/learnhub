// Builds the fake workspace used by the dev server and the tests (apps/web/.workspace, gitignored).
//   node scripts/make-fixtures.mjs [--books ../../.data/books] [--keep-books]
// Sources:
//   synthetic  spikes/s2-pdf-parity/synthetic/synthetic.pdf (13 edge-case pages, committed in S2)
//   longbook   320-page generated book (apps/ipad/scripts/make_long_book_pdf.py, stdlib Python)
//   <book>     every <books>/<name>/book.pdf that exists (downloaded, never committed)
// Ink: generated *.ink.png (scale 3) + *.ink.json with red marker discs at known page points.
// Maps: skeleton maps (converted to Excalidraw elements by the app on first open).
// Annotations and maps are reset on every run; PDFs are reused if present.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const repo = path.resolve(app, "../..");
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1] ?? "1"]] : a), []));
const ws = path.resolve(process.env.LH_WORKSPACE || path.join(app, ".workspace"));
const booksDir = path.resolve(args.books || process.env.LH_BOOKS || path.join(repo, ".data/books"));

for (const d of ["annotations", "maps", "ink"]) fs.rmSync(path.join(ws, d), { recursive: true, force: true });
for (const d of ["blobs", "sources", "annotations", "maps", "ink"]) fs.mkdirSync(path.join(ws, d), { recursive: true });

const writeJSON = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 1) + "\n"); };

async function addSource(id, title, pdfPath) {
  const blob = `blobs/${id}.pdf`;
  const dst = path.join(ws, blob);
  if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(pdfPath).size) fs.copyFileSync(pdfPath, dst);
  const doc = await getDocument({ data: new Uint8Array(fs.readFileSync(dst)), verbosity: 0 }).promise;
  const sizes = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
    sizes.push([vp.width, vp.height]);
  }
  // sizes: display page size per page (pt, rounded to 0.001), so readers need not fetch every page to lay out
  writeJSON(path.join(ws, "sources", id, "source.json"), { title, pages: doc.numPages, blob, sizes: sizes.map(([w, h]) => [Math.round(w * 1000) / 1000, Math.round(h * 1000) / 1000]) });
  console.log(`source ${id}: ${doc.numPages} pages`);
  return sizes;
}

// ---------------------------------------------------------------- ink
const INK_SCALE = 3;
function makeInk(source, page, [w, h]) {
  const W = Math.round(w * INK_SCALE), H = Math.round(h * INK_SCALE);
  const c = createCanvas(W, H);
  const ctx = c.getContext("2d");
  const markers = [];
  ctx.fillStyle = "rgb(255,0,0)";
  for (let x = 36; x < w - 6; x += 72) for (let y = 36; y < h - 6; y += 72) {
    ctx.beginPath();
    ctx.arc(x * W / w, y * H / h, 2.5 * INK_SCALE, 0, 2 * Math.PI);
    ctx.fill();
    markers.push([x, y]);
  }
  // an "F" so orientation errors are obvious in screenshots
  ctx.strokeStyle = "rgb(0,0,255)";
  ctx.lineWidth = 2 * INK_SCALE;
  ctx.beginPath();
  ctx.moveTo(60 * INK_SCALE, 120 * INK_SCALE); ctx.lineTo(60 * INK_SCALE, 60 * INK_SCALE); ctx.lineTo(90 * INK_SCALE, 60 * INK_SCALE);
  ctx.moveTo(60 * INK_SCALE, 88 * INK_SCALE); ctx.lineTo(82 * INK_SCALE, 88 * INK_SCALE);
  ctx.stroke();
  const base = path.join(ws, "ink", source, String(page).padStart(4, "0"));
  fs.mkdirSync(path.dirname(base), { recursive: true });
  fs.writeFileSync(base + ".ink.png", c.toBuffer("image/png"));
  // S1 writes {"v":1,"page":N,"size":{"w","h","unit":"pt"},"scale":3}; spec 02 says {w,h,scale}. Both are written.
  writeJSON(base + ".ink.json", { v: 1, page, size: { w, h, unit: "pt" }, w, h, scale: INK_SCALE, markers });
}

// ---------------------------------------------------------------- sources
const synth = await addSource("synthetic", "S2 synthetic edge cases", path.join(repo, "spikes/s2-pdf-parity/synthetic/synthetic.pdf"));
for (const p of [1, 5, 6, 8, 9, 10]) makeInk("synthetic", p, synth[p - 1]);

const longPdf = path.join(ws, "blobs", "longbook.src.pdf");
if (!fs.existsSync(longPdf)) execFileSync("python3", ["-I", path.join(repo, "apps/ipad/scripts/make_long_book_pdf.py"), longPdf, "320"], { stdio: "inherit" });
const long = await addSource("longbook", "Generated 320-page book", longPdf);
for (const p of [1, 2, 151, 320]) makeInk("longbook", p, long[p - 1]);

const titles = { sicp: "SICP", thinkpython: "Think Python 2e", mcs: "Mathematics for CS", attention: "Attention Is All You Need", "openstax-calc1": "OpenStax Calculus 1" };
for (const [id, title] of Object.entries(titles)) {
  const f = path.join(booksDir, id, "book.pdf");
  if (fs.existsSync(f)) await addSource(id, title, f);
  else console.log(`book ${id}: not available (${f})`);
}

// ---------------------------------------------------------------- maps (skeletons; see src/map/mapFile.ts)
const anchor = (source, page, exact) => ({ anchor: { source, page, quote: { exact } } });
const node = (id, x, y, label, lh, extra = {}) => ({ type: "rectangle", id, x, y, width: 200, height: 70, label: { text: label }, ...(lh ? { customData: { lh } } : {}), ...extra });
const arrow = (from, to, label) => ({ type: "arrow", start: { id: from }, end: { id: to }, ...(label ? { label: { text: label } } : {}) });
writeJSON(path.join(ws, "maps", "overview.excalidraw"), {
  type: "excalidraw-skeleton", title: "Overview", elements: [
    node("n_plain", 0, 0, "Plain page quote", anchor("synthetic", 1, "the alpha amber anchor archive paragraph wraps across several")),
    node("n_rot", 300, 0, "Rotated page quote", anchor("synthetic", 6, "several lines so that quotes can span a line break near the margin.")),
    node("n_long", 0, 160, "Long book p.250", { anchor: { source: "longbook", page: 250 } }),
    node("n_sub", 300, 160, "Chapter 1 (submap)", { map: "ch01" }),
    node("n_art", 600, 80, "Exercises artifact", { artifact: "ch03-exercises" }),
    arrow("n_plain", "n_rot", "leads to"),
    arrow("n_plain", "n_sub"),
    { type: "text", id: "t_note", x: 0, y: 300, text: "Free text note on the board" },
    { type: "lh-math", id: "m_euler", x: 300, y: 300, tex: "$e^{i\\pi} + 1 = 0$" },
  ],
});
writeJSON(path.join(ws, "maps", "ch01.excalidraw"), {
  type: "excalidraw-skeleton", title: "Chapter 1", elements: [
    node("c1", 0, 0, "Ligatures page", anchor("synthetic", 12, "carefully hyphenated paragraph")),
    node("c2", 300, 0, "Back to overview", { map: "overview" }),
    arrow("c1", "c2"),
  ],
});
// 150-node map for the map_add test: jittered grid, a few edges
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const big = [];
for (let i = 0; i < 150; i++) {
  const col = i % 15, row = Math.floor(i / 15);
  big.push(node(`b${i}`, col * 260 + Math.round(rnd() * 40), row * 130 + Math.round(rnd() * 30), `Concept ${i}${i % 7 === 0 ? " with a longer label" : ""}`, null, { width: 180 + Math.round(rnd() * 40), height: 60 + Math.round(rnd() * 20) }));
}
for (let i = 0; i < 150; i += 5) if (i + 1 < 150) big.push(arrow(`b${i}`, `b${i + 1}`));
writeJSON(path.join(ws, "maps", "big.excalidraw"), { type: "excalidraw-skeleton", title: "Big (150 nodes)", elements: big });
writeJSON(path.join(ws, "maps", "empty.excalidraw"), { type: "excalidraw-skeleton", title: "Empty", elements: [] });
console.log("workspace:", ws);
