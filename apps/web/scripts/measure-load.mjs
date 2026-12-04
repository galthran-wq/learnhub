// Load time of the production build in an iPad-sized viewport (Chromium and WebKit), cold cache.
//   npm run build && node scripts/measure-load.mjs   ->  out/load.json
// Serves dist/ with `vite preview` (workspace middleware included). Bytes are decoded sizes per resource type.
import { spawn } from "node:child_process";
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, devices } from "@playwright/test";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 5175;
const server = spawn("npx", ["vite", "preview", "--port", String(port), "--strictPort"], { cwd: app, stdio: "ignore" });
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 500)); }

const cases = [
  ["map only", "/?view=map&map=overview", "map"],
  ["reader only", "/?view=reader&source=longbook", "reader"],
  ["split", "/?map=overview&source=longbook", "both"],
];
const out = {};
const only = process.env.BROWSERS?.split(",");
for (const [name, type] of [["chromium", chromium], ["webkit", webkit]].filter(([n]) => !only || only.includes(n))) {
  const browser = await type.launch(name === "chromium" ? { args: ["--font-render-hinting=none"] } : {});
  out[name] = {};
  for (const [label, url, what] of cases) {
    const runs = [];
    for (let r = 0; r < 3; r++) {
      const ctx = await browser.newContext({ ...devices["iPad Pro 11 landscape"], ...(name === "chromium" ? { isMobile: false } : {}) });
      const page = await ctx.newPage();
      const t0 = Date.now();
      await page.goto(base + url);
      await page.waitForFunction((w) => {
        const lh = window.lh;
        const map = lh?.map?.ready?.(), reader = lh?.reader?.ready?.() && document.querySelector(".page canvas[data-rendered]");
        return w === "map" ? map : w === "reader" ? reader : map && reader;
      }, what, { timeout: 60000 });
      const ms = Date.now() - t0;
      const bytes = await page.evaluate(() => {
        const acc = {};
        for (const e of performance.getEntriesByType("resource")) {
          const k = /\.woff2/.test(e.name) ? "fonts" : /\.pdf/.test(e.name) ? "pdf" : /\.m?js/.test(e.name) ? "js" : /\.css/.test(e.name) ? "css" : "other";
          acc[k] = (acc[k] ?? 0) + (e.decodedBodySize || 0);
        }
        acc.assets = performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((p) => p.startsWith("/assets/"));
        return acc;
      });
      // gzip size of the JS/CSS actually loaded (what a server with compression would send)
      bytes.jsCssGzip = bytes.assets.reduce((s, p) => s + zlib.gzipSync(fs.readFileSync(path.join(app, "dist", p))).length, 0);
      delete bytes.assets;
      runs.push({ ms, bytes });
      await ctx.close();
    }
    runs.sort((a, b) => a.ms - b.ms);
    out[name][label] = { medianMs: runs[1].ms, runsMs: runs.map((r) => r.ms), bytes: runs[1].bytes };
    console.log(name.padEnd(9), label.padEnd(12), `${runs[1].ms} ms`, JSON.stringify(runs[1].bytes));
  }
  await browser.close();
}
fs.mkdirSync(path.join(app, "out"), { recursive: true });
fs.writeFileSync(path.join(app, "out", "load.json"), JSON.stringify(out, null, 1));
server.kill();
