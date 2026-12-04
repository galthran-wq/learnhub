// Dev/preview middleware: a fake local workspace folder served over HTTP.
//   GET  /ws/<path>          read a file
//   PUT  /ws/<path>          write a file whole
//   POST /ws/<path>          append the body to a file (JSONL)
//   GET  /ws-list/<dir>      list a directory (JSON array of names)
//   GET  /pdfjs/<path>       pdfjs-dist standard_fonts / cmaps
// The workspace root is $LH_WORKSPACE or apps/web/.workspace (gitignored; built by scripts/make-fixtures.mjs).
import fs from "node:fs";
import path from "node:path";
import type { Connect, Plugin } from "vite";

const here = path.dirname(new URL(import.meta.url).pathname);
export const workspaceRoot = path.resolve(process.env.LH_WORKSPACE || path.join(here, "..", ".workspace"));
const pdfjsRoot = path.resolve(here, "..", "node_modules", "pdfjs-dist");
const excalidrawRoot = path.resolve(here, "..", "node_modules", "@excalidraw", "excalidraw", "dist", "prod");

const MIME: Record<string, string> = { ".json": "application/json", ".jsonl": "application/x-ndjson", ".png": "image/png", ".pdf": "application/pdf", ".bcmap": "application/octet-stream" };

function safe(root: string, rel: string): string | null {
  const p = path.resolve(root, decodeURIComponent(rel));
  return p === root || p.startsWith(root + path.sep) ? p : null;
}

function readBody(req: Connect.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const handler: Connect.NextHandleFunction = async (req, res, next) => {
  const url = new URL(req.url || "/", "http://x");
  const send = (code: number, body: string | Buffer, type = "text/plain") => {
    res.statusCode = code;
    res.setHeader("content-type", type);
    res.setHeader("cache-control", "no-store");
    res.end(body);
  };
  try {
    if (url.pathname.startsWith("/pdfjs/")) {
      const p = safe(pdfjsRoot, url.pathname.slice("/pdfjs/".length));
      if (!p || !fs.existsSync(p)) return send(404, "not found");
      return send(200, fs.readFileSync(p), MIME[path.extname(p)] || "application/octet-stream");
    }
    if (url.pathname.startsWith("/excalidraw-assets/")) { // self-hosted Excalidraw fonts (no CDN)
      const p = safe(excalidrawRoot, url.pathname.slice("/excalidraw-assets/".length));
      if (!p || !fs.existsSync(p)) return send(404, "not found");
      res.setHeader("access-control-allow-origin", "*");
      return send(200, fs.readFileSync(p), p.endsWith(".woff2") ? "font/woff2" : "application/octet-stream");
    }
    if (url.pathname.startsWith("/ws-list/")) {
      const p = safe(workspaceRoot, url.pathname.slice("/ws-list/".length));
      if (!p || !fs.existsSync(p)) return send(200, "[]", "application/json");
      return send(200, JSON.stringify(fs.readdirSync(p).sort()), "application/json");
    }
    if (!url.pathname.startsWith("/ws/")) return next();
    const p = safe(workspaceRoot, url.pathname.slice("/ws/".length));
    if (!p) return send(400, "bad path");
    if (req.method === "GET" || req.method === "HEAD") {
      if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) return send(404, "not found");
      return send(200, fs.readFileSync(p), MIME[path.extname(p)] || "application/octet-stream");
    }
    const body = await readBody(req);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (req.method === "PUT") { fs.writeFileSync(p, body); return send(200, "ok"); }
    if (req.method === "POST") { fs.appendFileSync(p, body); return send(200, "ok"); }
    return send(405, "method not allowed");
  } catch (e) {
    return send(500, String(e));
  }
};

export function workspacePlugin(): Plugin {
  return {
    name: "lh-workspace",
    configureServer(server) { server.middlewares.use(handler); },
    configurePreviewServer(server) { server.middlewares.use(handler); },
  };
}
