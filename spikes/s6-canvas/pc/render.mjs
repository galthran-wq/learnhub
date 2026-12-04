// Headless PC render of one canvas page with the shared renderer (canvasweb/view.html).
//
//   node render.mjs --artifact <dir with NN.canvas.json> [--page 02] [--out out/pc] [--scale 2]
//                   [--src book=apps/ipad/learnhub/Resources/book.pdf]
//
// Paths are relative to the repo root. Writes <out>/pc.png (the page only, at --scale px/pt) and
// <out>/pc-measure.json (LHCanvas.measure()). CHROME=/path/to/chrome uses a system Chrome instead of
// Playwright's own Chromium.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const artifact = path.resolve(repo, args.artifact || "spikes/s6-canvas/fixture/s6-demo");
const page = args.page || "02";
const out = path.resolve(repo, args.out || "spikes/s6-canvas/out/pc");
const scale = Number(args.scale || 2);
const srcs = [].concat(args.src || "book=apps/ipad/learnhub/Resources/book.pdf");
fs.mkdirSync(out, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".pdf": "application/pdf" };
const server = http.createServer((req, res) => {
  const p = path.join(repo, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(repo) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": MIME[path.extname(p)] || "application/octet-stream", "cache-control": "no-store" });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const rel = (p) => "/" + path.relative(repo, p).split(path.sep).join("/");

const q = new URLSearchParams({ artifact: rel(artifact) + "/", page, framed: "0" });
for (const s of srcs) { const [k, v] = s.split("="); q.set("src." + k, "/" + v); }
const url = `${base}/spikes/s6-canvas/canvasweb/view.html?${q}`;

// Without this, headless Chromium on Linux hints glyphs and rounds advances, which made text runs ~1.4%
// shorter than on the iPad (S6). With it, Chromium uses unhinted fractional metrics like WebKit/CoreText.
const launchArgs = process.env.HINTING ? [] : ["--font-render-hinting=none"];
const browser = await chromium.launch({ args: launchArgs, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const ctx = await browser.newContext({ viewport: { width: 768, height: 1024 }, deviceScaleFactor: scale });
const tab = await ctx.newPage();
tab.on("console", (m) => console.log("[page]", m.text()));
await tab.goto(url);
await tab.waitForFunction(() => document.title === "ready" || document.title === "error", null, { timeout: 30000 });
if ((await tab.title()) === "error") throw new Error(await tab.evaluate(() => window.lhError));
const measure = await tab.evaluate(() => window.lhMeasure);
measure.url = url;
await tab.locator("#lh-page").screenshot({ path: path.join(out, "pc.png") });
fs.writeFileSync(path.join(out, "pc-measure.json"), JSON.stringify(measure, null, 1));
console.log(`rendered ${rel(artifact)}/${page}.canvas.json -> ${rel(out)}/pc.png (${measure.elements.length} elements, ink: ${measure.ink})`);
await browser.close();
server.close();
