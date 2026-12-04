// After `vite build`: size of every emitted asset, raw and gzip, grouped (main / map / pdf worker / other).
//   node scripts/bundle-report.mjs  ->  out/bundle.json + a table on stdout
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(app, "dist", "assets");
const rows = [];
for (const f of fs.readdirSync(dist).sort()) {
  const buf = fs.readFileSync(path.join(dist, f));
  const text = /\.(js|mjs|css)$/.test(f) ? buf.toString("utf8") : "";
  const group = /pdf\.worker/.test(f) ? "pdf.js worker"
    : /MapView|excalidraw/i.test(f) || text.includes("excalidraw") && !text.includes("pdfjs") ? "map (Excalidraw + MathJax)"
      : /index/.test(f) ? "main (reader, pdf.js)" : "other";
  rows.push({ file: f, group, bytes: buf.length, gzip: zlib.gzipSync(buf, { level: 9 }).length });
}
const groups = {};
for (const r of rows) { const g = (groups[r.group] ??= { bytes: 0, gzip: 0, files: 0 }); g.bytes += r.bytes; g.gzip += r.gzip; g.files++; }
fs.mkdirSync(path.join(app, "out"), { recursive: true });
fs.writeFileSync(path.join(app, "out", "bundle.json"), JSON.stringify({ groups, rows }, null, 1));
const kb = (n) => (n / 1024).toFixed(0).padStart(7) + " KB";
console.log("group".padEnd(30), "files", "      raw", "     gzip");
for (const [g, v] of Object.entries(groups)) console.log(g.padEnd(30), String(v.files).padStart(5), kb(v.bytes), kb(v.gzip));
