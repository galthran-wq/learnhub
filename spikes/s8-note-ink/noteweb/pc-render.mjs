// S8 check 6: the note the iPad saved, rendered in desktop browsers (Playwright Chromium + WebKit) at the
// fixed 720 pt column, with the iPad's ink PNG overlaid at the note origin. Compares, in note pt:
//   - the ink on the PC (magenta pixels) with the iPad's stroke model bounds;
//   - the PC's DOM marker rects with the iPad's (text layout parity);
//   - ink-to-marker offsets on the PC with those measured in the iPad screenshot.
//
//   node pc-render.mjs --note <dir> --ref <s8-pc-ref.json> --out <dir> [--browsers chromium,webkit] [--tol 1]
//   node pc-render.mjs --synthetic --out <dir>      (no iPad: draws its own ink PNG under the markers)
//
// <dir> holds s8-demo.note.json, s8-demo.ink.png and s8-demo.ink.json as saved by the app.
// Exits 1 if any gated number is above --tol.
import { chromium, webkit } from "playwright";
import { PNG } from "pngjs";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf("--" + k);
  return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : d;
};
const flag = (k) => args.includes("--" + k);
const out = resolve(opt("out", join(here, "out", "pc")));
const browsers = opt("browsers", "chromium,webkit").split(",");
const tol = Number(opt("tol", "1"));
const PX = 2; // device px per CSS px (= per note pt)
const SLUG = "s8-demo";
mkdirSync(out, { recursive: true });

const app = join(here, "dist", "noteweb");
if (!existsSync(join(app, "view.html"))) throw new Error("run node build.mjs first");

let noteDir = opt("note") ? resolve(opt("note")) : null;
let ref = opt("ref") && existsSync(opt("ref")) ? JSON.parse(readFileSync(opt("ref"), "utf8")) : null;

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
function serve() {
  const srv = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const [, root, ...rest] = u.pathname.split("/");
    const base = root === "app" ? app : root === "note" ? noteDir : null;
    const file = base && normalize(join(base, ...rest));
    if (!file || !file.startsWith(base) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}

const teal = (r, g, b) => r < 70 && g > 115 && g < 185 && b > 115 && b < 185 && Math.abs(g - b) < 30;
const magenta = (r, g, b) => r > 170 && g < 120 && b > 170;

/** bbox [x, y, w, h] (note pt) and centroid of pixels matching pred inside region [x, y, w, h] (note pt). */
function find(img, origin, region, pred) {
  const x0 = Math.max(0, Math.floor((origin[0] + region[0]) * PX)), y0 = Math.max(0, Math.floor((origin[1] + region[1]) * PX));
  const x1 = Math.min(img.width, Math.ceil((origin[0] + region[0] + region[2]) * PX)), y1 = Math.min(img.height, Math.ceil((origin[1] + region[1] + region[3]) * PX));
  let mnx = 1e9, mny = 1e9, mxx = -1, mxy = -1, n = 0, sx = 0, sy = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      if (pred(img.data[i], img.data[i + 1], img.data[i + 2])) {
        n++; sx += x + 0.5; sy += y + 0.5;
        if (x < mnx) mnx = x; if (x > mxx) mxx = x; if (y < mny) mny = y; if (y > mxy) mxy = y;
      }
    }
  }
  if (!n) return null;
  const r2 = (v) => Math.round(v * 100) / 100;
  return {
    bbox: [r2(mnx / PX - origin[0]), r2(mny / PX - origin[1]), r2((mxx - mnx + 1) / PX), r2((mxy - mny + 1) / PX)],
    centroid: [r2(sx / n / PX - origin[0]), r2(sy / n / PX - origin[1])],
    n,
  };
}

const edge = (a, b) => (a && b ? Math.round(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[0] + a[2] - b[0] - b[2]), Math.abs(a[1] + a[3] - b[1] - b[3])) * 100) / 100 : null);

/** Synthetic iPad stand-in: magenta 4 pt lines under every marker, like the app's `seed` command. */
async function synthesize(srv) {
  const b = await chromium.launch({ args: ["--font-render-hinting=none"] });
  const page = await b.newPage({ viewport: { width: 900, height: 1000 }, deviceScaleFactor: PX });
  await page.goto(`http://127.0.0.1:${srv.address().port}/app/view.html`);
  const res = await page.evaluate(async () => {
    const m = await LHView.show({});
    const strokes = m.markers.map((k) => {
      const y = k.rect[1] + k.rect[3] + 5;
      return { a: [k.rect[0], y], b: [k.rect[0] + k.rect[2] + 30, y], w: 4 };
    });
    const h = Math.ceil(Math.max(...strokes.map((s) => s.a[1])) + 2 + 2);
    const c = document.createElement("canvas");
    c.width = 720 * 3; c.height = h * 3;
    const g = c.getContext("2d");
    g.scale(3, 3); g.strokeStyle = "#ff00ff"; g.lineCap = "round";
    for (const s of strokes) { g.lineWidth = s.w; g.beginPath(); g.moveTo(...s.a); g.lineTo(...s.b); g.stroke(); }
    return { png: c.toDataURL("image/png"), h, strokes, json: LHNote.getJSON(), markers: m.markers };
  });
  await b.close();
  noteDir = join(out, "synthetic-note");
  mkdirSync(noteDir, { recursive: true });
  writeFileSync(join(noteDir, `${SLUG}.ink.png`), Buffer.from(res.png.split(",")[1], "base64"));
  writeFileSync(join(noteDir, `${SLUG}.ink.json`), JSON.stringify({ layer: SLUG, size: { w: 720, h: res.h, unit: "pt" }, scale: 3 }));
  writeFileSync(join(noteDir, `${SLUG}.note.json`), JSON.stringify(res.json));
  ref = {
    synthetic: true,
    strokes: res.strokes.map((s) => ({ model: [s.a[0] - s.w / 2, s.a[1] - s.w / 2, s.b[0] - s.a[0] + s.w, s.w] })),
    markers: res.markers,
    pairs: null,
  };
}

async function renderIn(name, srv) {
  const type = name === "webkit" ? webkit : chromium;
  // Linux Chromium hints glyphs and rounds advances unless told not to (S6).
  const b = await type.launch(name === "chromium" ? { args: ["--font-render-hinting=none"] } : {});
  const page = await b.newPage({ viewport: { width: 900, height: 1000 }, deviceScaleFactor: PX });
  await page.goto(`http://127.0.0.1:${srv.address().port}/app/view.html`);
  const sidecar = JSON.parse(readFileSync(join(noteDir, `${SLUG}.ink.json`), "utf8"));
  const content = existsSync(join(noteDir, `${SLUG}.note.json`)) ? JSON.parse(readFileSync(join(noteDir, `${SLUG}.note.json`), "utf8")) : null;
  const m = await page.evaluate(async (o) => LHView.show(o), { content, ink: { url: `/note/${SLUG}.ink.png`, w: sidecar.size.w, h: sidecar.size.h } });
  const origin = await page.evaluate(() => {
    const r = document.getElementById("note").getBoundingClientRect();
    return [r.left + window.scrollX, r.top + window.scrollY];
  });
  const shot = await page.screenshot({ fullPage: true });
  await b.close();
  const img = PNG.sync.read(shot);
  const dir = join(out, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pc.png"), shot);

  const rows = { browser: name, ua: m.ua, fonts: m.fonts, sidecar, noteHeight: m.height, origin, strokes: [], markers: [], fails: [] };
  // 1. Ink on the PC vs the iPad's stroke model (note pt).
  for (const [i, s] of (ref?.strokes || []).entries()) {
    const r = s.model;
    const f = find(img, origin, [r[0] - 6, r[1] - 6, r[2] + 12, r[3] + 12], magenta);
    const d = edge(f && f.bbox, r);
    rows.strokes.push({ i, model: r, pc: f && f.bbox, maxEdge: d });
    if (d === null || d > tol) rows.fails.push(`stroke ${i}: ${d} pt`);
  }
  // 2. Markers: DOM rects (PC vs iPad) and the ink-to-marker offset under each one.
  const ipadMarkers = Object.fromEntries((ref?.markers || []).map((k) => [k.id, k]));
  const ipadPairs = Object.fromEntries((ref?.pairs || []).map((p) => [p.id, p]));
  for (const k of m.markers) {
    const t = find(img, origin, [k.rect[0] - 4, k.rect[1] - 4, k.rect[2] + 8, k.rect[3] + 8], teal);
    const ink = find(img, origin, [k.rect[0] - 8, k.rect[1] + k.rect[3] + 1, k.rect[2] + 50, 14], magenta);
    const dom = edge(k.rect, ipadMarkers[k.id] && ipadMarkers[k.id].rect);
    const off = t && ink ? [ink.centroid[0] - t.centroid[0], ink.centroid[1] - t.centroid[1]].map((v) => Math.round(v * 100) / 100) : null;
    const ip = ipadPairs[k.id] && ipadPairs[k.id].offset;
    const offDelta = off && ip ? Math.round(Math.hypot(off[0] - ip[0], off[1] - ip[1]) * 100) / 100 : null;
    rows.markers.push({ id: k.id, domPc: k.rect, domIpad: ipadMarkers[k.id] ? ipadMarkers[k.id].rect : null, domDelta: dom,
      tealPc: t && t.bbox, inkPc: ink && ink.bbox, offsetPc: off, offsetIpad: ip || null, offsetDelta: offDelta });
    if (ref && !ref.synthetic) {
      if (dom === null || dom > tol) rows.fails.push(`marker ${k.id} DOM: ${dom} pt`);
      if (ip && (offDelta === null || offDelta > tol)) rows.fails.push(`marker ${k.id} ink offset: ${offDelta} pt`);
    }
  }
  const max = (a) => { const v = a.filter((x) => x !== null && x !== undefined); return v.length ? Math.max(...v) : null; };
  rows.summary = {
    strokes: rows.strokes.length, strokeMaxEdge: max(rows.strokes.map((s) => s.maxEdge)),
    markers: rows.markers.length, domMaxDelta: max(rows.markers.map((k) => k.domDelta)),
    offsetMaxDelta: max(rows.markers.map((k) => k.offsetDelta)),
    heightPc: m.height, heightIpad: ref?.noteHeight ?? null,
  };
  writeFileSync(join(dir, "report.json"), JSON.stringify(rows, null, 1));
  return rows;
}

const srv = await serve();
if (flag("synthetic")) await synthesize(srv);
if (!noteDir || !existsSync(join(noteDir, `${SLUG}.ink.json`))) throw new Error(`no saved note in ${noteDir}`);
if (!ref || !(ref.strokes || []).length) throw new Error("no iPad reference (s8-pc-ref.json with strokes)");
const all = [];
for (const name of browsers) all.push(await renderIn(name, srv));
srv.close();

const md = [`# S8 PC overlay: ${ref?.synthetic ? "synthetic ink" : "iPad note"}`, "", `tolerance ${tol} pt; screenshots at ${PX} px/pt`, "",
  "| browser | strokes | ink vs iPad model, max edge (pt) | markers | DOM vs iPad, max (pt) | ink-to-marker offset vs iPad, max (pt) | note height PC / iPad | fails |", "|---|---|---|---|---|---|---|---|"];
for (const r of all) {
  const s = r.summary;
  md.push(`| ${r.browser} | ${s.strokes} | ${s.strokeMaxEdge} | ${s.markers} | ${s.domMaxDelta} | ${s.offsetMaxDelta} | ${s.heightPc} / ${s.heightIpad} | ${r.fails.length ? r.fails.join("; ") : "none"} |`);
}
writeFileSync(join(out, "report.md"), md.join("\n") + "\n");
writeFileSync(join(out, "report.json"), JSON.stringify(all, null, 1));
console.log(md.join("\n"));
process.exit(all.some((r) => r.fails.length) ? 1 : 0);
