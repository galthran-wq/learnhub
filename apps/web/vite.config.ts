import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Connect, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Third-party runtime files are served from node_modules in dev and copied into dist on build (never committed):
//   /pdfjs/standard_fonts, /pdfjs/cmaps   pdf.js font data
//   /excalidraw-assets/fonts              Excalidraw's fonts (self-hosted instead of its CDN)
const here = path.dirname(new URL(import.meta.url).pathname);
const VENDOR: { prefix: string; root: string; copy: string }[] = [
  { prefix: "/pdfjs/standard_fonts/", root: "node_modules/pdfjs-dist/standard_fonts", copy: "" },
  { prefix: "/pdfjs/cmaps/", root: "node_modules/pdfjs-dist/cmaps", copy: "" },
  { prefix: "/excalidraw-assets/", root: "node_modules/@excalidraw/excalidraw/dist/prod", copy: "fonts" },
];
const MIME: Record<string, string> = { ".woff2": "font/woff2", ".ttf": "font/ttf" };

function vendorFiles(): Plugin {
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    for (const v of VENDOR) {
      if (!url.startsWith(v.prefix)) continue;
      const root = path.join(here, v.root);
      const p = path.resolve(root, url.slice(v.prefix.length));
      if (!p.startsWith(root + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) break;
      res.setHeader("content-type", MIME[path.extname(p)] || "application/octet-stream");
      res.end(fs.readFileSync(p));
      return;
    }
    next();
  };
  return {
    name: "lh-vendor-files",
    configureServer(s) { s.middlewares.use(serve); },
    configurePreviewServer(s) { s.middlewares.use(serve); },
    writeBundle(opts) {
      const out = opts.dir ?? path.join(here, "dist");
      for (const v of VENDOR) {
        fs.cpSync(path.join(here, v.root, v.copy), path.join(out, v.prefix, v.copy), { recursive: true });
      }
    },
  };
}

// Dev: the API runs separately (uvicorn, LH_API, default :8000); Vite proxies /api including the WebSocket.
const API = process.env.LH_API || "http://127.0.0.1:8000";
const proxy = { "/api": { target: API, ws: true } };

export default defineConfig({
  plugins: [react(), tailwindcss(), vendorFiles()],
  resolve: { alias: { "@": path.join(here, "src") } },
  server: { port: 5174, strictPort: true, host: "127.0.0.1", proxy },
  preview: { port: 5174, strictPort: true, host: "127.0.0.1", proxy },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
