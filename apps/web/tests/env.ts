// Test helpers: credentials of scripts/test-server.sh, TOTP codes, API setup calls and a tiny PDF generator.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { request, type APIRequestContext, type Page } from "@playwright/test";

export const PASSWORD = process.env.LH_PASSWORD ?? "playwright test password";
export const SECRET = process.env.LH_TOTP_SECRET ?? "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
export const BASE = `http://127.0.0.1:${process.env.LH_PORT ?? 8931}`;
export const SCREENS = path.resolve("out/screens");
fs.mkdirSync(SCREENS, { recursive: true });

function base32(s: string) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/=+$/, "").toUpperCase()) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totpAt(counter: number, secret = SECRET) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", base32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

/** Each code works once and counters must increase: hand out codes from a shared counter file (waits if needed). */
export async function nextCode(secret = SECRET, file = path.resolve("test-results/.totp-counter")) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const last = fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) || 0 : 0;
  const now = Math.floor(Date.now() / 30_000);
  let c = Math.max(last + 1, now - 1);
  if (c > now + 1) { await new Promise((r) => setTimeout(r, (c - 1) * 30_000 - Date.now() + 500)); c = Math.max(last + 1, Math.floor(Date.now() / 30_000) - 1); }
  fs.writeFileSync(file, String(c));
  return totpAt(c, secret);
}

export async function api(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: BASE, storageState: "test-results/.auth.json", extraHTTPHeaders: { "X-Device": "playwright" } });
}

export async function newProject(title = `Test ${Date.now().toString(36)}`) {
  const a = await api();
  const r = await a.post("/api/projects", { data: { title } });
  if (!r.ok()) throw new Error(`create project: ${r.status()} ${await r.text()}`);
  return (await r.json()).id as string;
}

/** Upload a generated PDF and wait until the server has extracted it. */
export async function uploadBook(project: string, pages = BOOK_PAGES, name = "book.pdf", toc: [string, number][] = [["Chapter 1 Recursion", 1], ["Chapter 2 Stacks", 2]], sizes?: [number, number][]) {
  const a = await api();
  const r = await a.post(`/api/p/${project}/sources`, { multipart: { file: { name, mimeType: "application/pdf", buffer: makePdf(pages, toc, sizes) } } });
  if (!r.ok()) throw new Error(`upload: ${r.status()} ${await r.text()}`);
  const s = await r.json();
  for (let i = 0; i < 100; i++) {
    const g = await (await a.get(`/api/p/${project}/sources/${s.id}`)).json();
    if (g.status === "ready") return g as { id: string; pages: number; title: string };
    if (g.status === "error") throw new Error(g.error);
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error("source not ready");
}

export async function putFile(project: string, p: string, body: string | Buffer, type = "text/plain") {
  const a = await api();
  const r = await a.put(`/api/p/${project}/file/${p}`, { data: body, headers: { "If-None-Match": "*", "Content-Type": type } });
  if (!r.ok()) throw new Error(`put ${p}: ${r.status()} ${await r.text()}`);
  return (await r.json()).sha as string;
}
export async function getFile(project: string, p: string) {
  const a = await api();
  const r = await a.get(`/api/p/${project}/file/${p}`);
  return r.ok() ? await r.text() : null;
}

export const BOOK_PAGES: string[][] = [
  [
    "Chapter 1 Recursion",
    "",
    "It is legal for one function to call another; it is also legal for a function to call itself.",
    "It may not be obvious why that is a good thing, but it turns out to be one of the most",
    "magical things a program can do. For example, look at the following function.",
    "",
    "def countdown(n): if n <= 0: print('Blastoff!') else: print(n); countdown(n-1)",
    "",
    "If n is 0 or negative, it outputs the word Blastoff. Otherwise, it outputs n and then calls",
    "a function named countdown, itself, passing n-1 as an argument.",
  ],
  [
    "Chapter 2 Stacks",
    "",
    "Every time a function gets called, Python creates a frame to contain the local variables.",
    "The bottom of the stack, where n=0, is called the base case. It does not make a recursive",
    "call, so there are no more frames.",
    "If a recursion never reaches a base case, it goes on making recursive calls forever.",
  ],
  [
    "Chapter 3 Exercises",
    "",
    "Write a function that prints a string n times using recursion instead of a loop.",
    "Draw a stack diagram for print_n called with s = Hello and n = 2.",
  ],
];

function esc(s: string) { return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)"); }
/** A small text PDF (Helvetica 12 pt, Letter), with an outline. Generated, never committed. */
export function makePdf(pages: string[][], toc: [string, number][] = [], sizes?: [number, number][]): Buffer {
  const n = pages.length;
  const objs = new Map<number, string>();
  const pageIds = pages.map((_, i) => 6 + 2 * i);
  const itemIds = toc.map((_, i) => 6 + 2 * n + i);
  objs.set(1, `<< /Type /Catalog /Pages 2 0 R${toc.length ? " /Outlines 4 0 R" : ""} >>`);
  objs.set(2, `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] /Count ${n} >>`);
  objs.set(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  if (toc.length) objs.set(4, `<< /Type /Outlines /First ${itemIds[0]} 0 R /Last ${itemIds[itemIds.length - 1]} 0 R /Count ${toc.length} >>`);
  objs.set(5, "<< /Title (Recursion for testers) >>");
  pages.forEach((lines, i) => {
    const ops = ["BT", "/F1 12 Tf", "16 TL", `72 ${(sizes?.[i]?.[1] ?? 792) - 72} Td`, ...lines.map((l) => `(${esc(l)}) Tj T*`), "ET"].join("\n");
    objs.set(pageIds[i], `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${sizes?.[i]?.[0] ?? 612} ${sizes?.[i]?.[1] ?? 792}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`);
    objs.set(pageIds[i] + 1, `<< /Length ${Buffer.byteLength(ops, "latin1")} >>\nstream\n${ops}\nendstream`);
  });
  toc.forEach(([t, p], k) => {
    objs.set(itemIds[k], `<< /Title (${esc(t)}) /Parent 4 0 R /Dest [${pageIds[p - 1]} 0 R /Fit]${k > 0 ? ` /Prev ${itemIds[k - 1]} 0 R` : ""}${k < toc.length - 1 ? ` /Next ${itemIds[k + 1]} 0 R` : ""} >>`);
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  const ids = [...objs.keys()].sort((a, b) => a - b);
  for (const id of ids) { offsets[id] = Buffer.byteLength(out, "latin1"); out += `${id} 0 obj\n${objs.get(id)}\nendobj\n`; }
  const size = ids[ids.length - 1] + 1;
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id < size; id++) out += offsets[id] !== undefined ? `${String(offsets[id]).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n";
  out += `trailer\n<< /Size ${size} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Select an exact phrase in a page's text layer (a DOM range over the spans), like a mouse selection. */
export async function selectText(page: Page, pageNo: number, phrase: string, root = "") {
  await page.waitForSelector(`${root} .textLayer[data-page="${pageNo}"][data-ready="1"]`);
  const ok = await page.evaluate(({ pageNo, phrase, root }) => {
    const tl = document.querySelector(`${root} .textLayer[data-page="${pageNo}"]`)!;
    const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT);
    const map: [Text, number][] = [];
    let flat = "";
    while (w.nextNode()) { const t = w.currentNode as Text; for (let i = 0; i < t.data.length; i++) { flat += t.data[i]; map.push([t, i]); } }
    const i = flat.indexOf(phrase);
    if (i < 0) return false;
    const r = document.createRange();
    r.setStart(map[i][0], map[i][1]);
    const [en, eo] = map[i + phrase.length - 1];
    r.setEnd(en, eo + 1);
    const s = getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
    return true;
  }, { pageNo, phrase, root });
  if (!ok) throw new Error(`phrase not found on page ${pageNo}: ${phrase}`);
}

/** Open a file from the ⌘K palette (spec 12): its tab, or a new one. */
export async function paletteOpen(page: Page, query: string, title: string) {
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[data-palette] input").fill(query);
  await page.locator(`[data-palette] [data-switch="${title}"]`).first().click();
}
/** Run a palette command by id (lib/commands.ts). */
export async function paletteRun(page: Page, query: string, id: string) {
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[data-palette] input").fill(query);
  await page.locator(`[data-palette] [data-command="${id}"]`).click();
}

export async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(SCREENS, `${name}-${test_project()}.png`) });
}
let project = "";
export const setProjectName = (n: string) => { project = n; };
const test_project = () => project || "run";

/** An RGBA PNG, transparent except a red square near the top left. */
export function redDotPng(w: number, h: number) {
  // an RGBA PNG, transparent except a red square near the top left
  return boxesPng(w, h, [[61, 61, 19, 19]], [220, 30, 30, 255]);
}

/** A transparent RGBA PNG of w × h px with solid boxes [x, y, w, h] (px) in one colour (an ink PNG stand-in). */
export function boxesPng(w: number, h: number, boxes: [number, number, number, number][], rgba: [number, number, number, number]) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) if (boxes.some(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh)) raw.set(rgba, y * (w * 4 + 1) + 1 + x * 4);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Reveal a reader's controls (ui-v4 focus mode hides them): move the mouse to the top edge of the reader. */
export async function showChrome(page: Page, root = "") {
  const r = page.locator(`${root} [data-reader]:visible`).first();
  const b = await r.boundingBox();
  if (!b) throw new Error("no reader on screen");
  await page.mouse.move(b.x + b.width / 2 + 3, b.y + 30);
  await page.mouse.move(b.x + b.width / 2, b.y + 24);
  await r.locator("[data-reader-chrome][data-on]").waitFor();
}
/** Open a reader's View menu (zoom, fit, layout, turn, bookmarks). */
export async function openView(page: Page, root = "") {
  await showChrome(page, root);
  await page.locator(`${root} [data-reader]:visible [data-view-btn]`).first().click();
  await page.locator("[data-view-menu]").waitFor();
}
/** The reader's zoom in percent (data-zoom). */
export const zoomOf = async (page: Page, root = "") => Number(await page.locator(`${root} [data-reader]:visible`).first().getAttribute("data-zoom"));
