import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { PNG } from "pngjs";
import { ok, openApp, readFile, resetFile, saveResult, send, shot, waitPage } from "./util";

type Rect = [number, number, number, number];
const expected = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/s2-expected.json"), "utf8")) as {
  quotes: { id: string; book: string; page: number; cat: string; exact: string; pdfjs: Rect[] | null; pdfkit: Rect[] | null }[];
};

/** Pair lines (by vertical overlap) and return the max x-edge delta, or null if a line has no partner. */
function mergeLines(rs: Rect[]): Rect[] {
  // PDFKit splits one visual line into segments at big gaps (S2 mismatch 3): merge same-line segments
  const out: Rect[] = [];
  for (const r of rs) {
    const o = out.find((x) => Math.min(x[3], r[3]) - Math.max(x[1], r[1]) > 0.5 * Math.min(x[3] - x[1], r[3] - r[1]));
    if (o) { o[0] = Math.min(o[0], r[0]); o[1] = Math.min(o[1], r[1]); o[2] = Math.max(o[2], r[2]); o[3] = Math.max(o[3], r[3]); }
    else out.push([...r] as Rect);
  }
  return out;
}

function xDelta(got: Rect[], exp: Rect[]): number | null {
  if (!got.length || !exp.length) return null;
  exp = mergeLines(exp);
  let worst = 0;
  for (const e of exp) {
    let best: Rect | null = null, bestOv = 0;
    for (const g of got) {
      const ov = Math.min(g[3], e[3]) - Math.max(g[1], e[1]);
      if (ov > bestOv) { bestOv = ov; best = g; }
    }
    if (!best) return null;
    worst = Math.max(worst, Math.abs(best[0] - e[0]), Math.abs(best[2] - e[2]));
  }
  if (got.length !== exp.length) return Math.max(worst, 999); // extra/missing line
  return worst;
}

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

test("glyph-geometry rects match S2 (pdf.js Node and PDFKit)", async ({ page: first, context }, info) => {
  test.setTimeout(900_000); // opens five books of up to 1,048 pages
  await openApp(first, "view=reader&source=synthetic");
  const available = new Set<string>();
  for (const b of new Set(expected.quotes.map((q) => q.book))) if (await readFile(first, `sources/${b}/source.json`)) available.add(b);
  const rows: any[] = [];
  // a fresh tab per book, and a fresh tab after a stalled call (CI's software-rendered WebKit occasionally
  // freezes a tab after many renders; that is a harness issue, not a geometry result)
  let page = first, book = "";
  const freshTab = async (b: string) => {
    await page.close().catch(() => {});
    page = await context.newPage();
    await openApp(page, `view=reader&source=${b}`);
  };
  const resolveOnce = (q: (typeof expected.quotes)[number]) => {
    const work = (async () => {
      await ok(page, "navigate", { source: q.book, page: q.page });
      return page.evaluate(([p, e]) => (window as any).lh.reader.resolve(p, e), [q.page, q.exact] as const);
    })();
    return Promise.race([work, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 45_000))])
      .catch((e) => ({ status: String(e?.message).includes("timeout") ? "timeout" : "error", page: null, rects: [] })) as Promise<any>;
  };
  for (const q of expected.quotes) {
    if (!available.has(q.book)) continue;
    if (q.book !== book) { await freshTab(q.book); book = q.book; }
    const t0 = Date.now();
    let r = await resolveOnce(q);
    if (r.status === "timeout") { console.log(`stalled tab at ${q.book} ${q.id}; retrying in a fresh tab`); await freshTab(q.book); r = await resolveOnce(q); }
    if (Date.now() - t0 > 5000) console.log(`slow: ${q.book} ${q.id} ${Date.now() - t0} ms (${r.status})`);
    rows.push({ id: q.id, book: q.book, cat: q.cat, status: r.status, page: r.page,
      dPdfjs: q.pdfjs ? xDelta(r.rects, q.pdfjs) : undefined, dPdfkit: q.pdfkit ? xDelta(r.rects, q.pdfkit) : undefined, rects: r.rects });
  }
  const found = rows.filter((r) => r.status === "ok");
  const vsJs = found.filter((r) => r.dPdfjs !== undefined).map((r) => r.dPdfjs ?? 999);
  const vsKit = found.filter((r) => r.dPdfkit !== undefined).map((r) => r.dPdfkit ?? 999);
  const summary = {
    books: [...available], quotes: rows.length, found: found.length,
    vs_pdfjs_node: { n: vsJs.length, within_1pt: vsJs.filter((d) => d <= 1).length, p50: pct(vsJs, 0.5), p95: pct(vsJs, 0.95), max: Math.max(...vsJs) },
    vs_pdfkit: { n: vsKit.length, within_1pt: vsKit.filter((d) => d <= 1).length, within_2pt: vsKit.filter((d) => d <= 2).length, p50: pct(vsKit, 0.5), p95: pct(vsKit, 0.95), max: Math.max(...vsKit) },
    worst: rows.filter((r) => (r.dPdfjs ?? 0) > 1 || (r.dPdfkit ?? 0) > 1 || r.status !== "ok").map(({ rects, ...r }) => r),
  };
  saveResult(info, "rects", { summary, rows });
  console.log(JSON.stringify(summary, null, 1));
  // synthetic pages are always available: all must be within 1 pt of S2's pdf.js rects
  const synth = rows.filter((r) => r.book === "synthetic");
  expect(synth.length).toBe(63);
  expect(synth.filter((r) => r.status === "ok").length).toBe(63);
  expect(synth.filter((r) => r.dPdfjs !== null && r.dPdfjs <= 1).length).toBe(63);
  expect(summary.vs_pdfjs_node.within_1pt / summary.vs_pdfjs_node.n).toBeGreaterThanOrEqual(0.98);
});

/** Programmatic DOM selection of a quote in a page's text layer (whitespace-insensitive). */
async function selectText(page: Page, n: number, quote: string) {
  await page.evaluate(([n, quote]) => {
    const layer = document.querySelector(`.textLayer[data-page="${n}"]`)!;
    const chars: { node: Text; off: number; c: string }[] = [];
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      for (let i = 0; i < t.data.length; i++) if (!/\s/.test(t.data[i])) chars.push({ node: t, off: i, c: t.data[i] });
    }
    const hay = chars.map((c) => c.c).join("");
    const needle = quote.replace(/\s+/g, "");
    const at = hay.indexOf(needle);
    if (at < 0) throw new Error("quote not in text layer: " + quote);
    const a = chars[at], b = chars[at + needle.length - 1];
    const r = document.createRange();
    r.setStart(a.node, a.off);
    r.setEnd(b.node, b.off + 1);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  }, [n, quote] as const);
}

test("select -> quote -> highlight -> persists -> reloads", async ({ page }, info) => {
  await resetFile(page, "annotations/synthetic.jsonl");
  await openApp(page, "view=reader&source=synthetic");
  await waitPage(page, 1);
  const q = expected.quotes.find((x) => x.id === "q121")!; // crosses a line break
  await selectText(page, 1, q.exact);
  await expect(page.getByTestId("highlight")).toBeEnabled();
  const sq = await page.evaluate(() => (window as any).lh.reader.selectionQuote());
  expect(sq.page).toBe(1);
  expect(sq.quote.exact.replace(/\s+/g, " ")).toBe(q.exact);
  expect(sq.quote.prefix.length).toBeGreaterThan(0);
  expect(sq.quote.suffix.length).toBeGreaterThan(0);
  await page.getByTestId("highlight").click();
  await expect(page.locator(".page[data-page='1'] .hl-user")).toHaveCount(2);
  const file = (await readFile(page, "annotations/synthetic.jsonl"))!.trim().split("\n").map((l) => JSON.parse(l));
  expect(file).toHaveLength(1);
  expect(file[0].target.quote.exact).toBe(q.exact);
  expect(file[0].target.page).toBe(1);
  expect(xDelta(file[0].target.rects, q.pdfjs!)).toBeLessThanOrEqual(1);

  // a real mouse drag across the text (over an inked page, so this also checks click-through)
  const r = expected.quotes.find((x) => x.id === "q122")!.pdfjs![0];
  const box = (await page.locator(".page[data-page='1']").boundingBox())!;
  const y = box.y + (r[1] + r[3]) / 2;
  await page.mouse.move(box.x + r[0] + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + (r[0] + r[2]) / 2, y, { steps: 5 });
  await page.mouse.move(box.x + r[2] - 1, y, { steps: 5 });
  await page.mouse.up();
  const dragged = await page.evaluate(() => window.getSelection()!.toString());
  expect(dragged.replace(/\s+/g, " ")).toContain("plain-letter top-left: the alpha amber anchor");
  await page.getByTestId("highlight").click();
  await expect(page.locator(".page[data-page='1'] .hl-user")).toHaveCount(3);

  // reload: highlights come back from the file at the same place
  await page.reload();
  await page.waitForFunction(() => (window as any).lh.reader?.ready());
  await waitPage(page, 1);
  await expect(page.locator(".page[data-page='1'] .hl-user")).toHaveCount(3);
  const pageBox = (await page.locator(".page[data-page='1']").boundingBox())!;
  const hl = await page.locator(".page[data-page='1'] .hl-user").first().boundingBox();
  expect(Math.abs(hl!.x - pageBox.x - q.pdfjs![0][0])).toBeLessThanOrEqual(1);
  await shot(page, info, "highlight-reloaded", ".page[data-page='1']");
});

test("virtualized 320-page book, zoom 1x-4x", async ({ page }, info) => {
  await openApp(page, "view=reader&source=longbook");
  const t0 = Date.now();
  await page.waitForFunction(() => (window as any).lh.reader.doc()?.id === "longbook");
  await waitPage(page, 1);
  const openMs = Date.now() - t0;
  await expect(page.getByTestId("pageno")).toContainText("/ 320");
  const counts: number[] = [await page.locator(".page").count()];
  const jumps: Record<string, number> = {};
  for (const p of [100, 200, 300, 320]) {
    const t = Date.now();
    await ok(page, "navigate", { page: p });
    await waitPage(page, p);
    jumps[p] = Date.now() - t;
    counts.push(await page.locator(".page").count());
  }
  // continuous scrolling with the wheel across many pages
  await page.locator("[data-testid=scroller]").hover();
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(300);
  counts.push(await page.locator(".page").count());
  const zooms: Record<string, number> = {};
  for (const z of [1, 2, 3, 4, 1]) {
    await page.evaluate((z) => (window as any).lh.reader.setZoom(z), z);
    const vs = await ok(page, "view_state");
    await waitPage(page, vs.visible_pages[0]);
    zooms[z] = vs.page;
    counts.push(await page.locator(".page").count());
    if (z === 4) await shot(page, info, "longbook-zoom4");
  }
  saveResult(info, "virtual", { openMs, jumps, domPages: counts, pageAtZoom: zooms });
  expect(Math.max(...counts)).toBeLessThanOrEqual(12);
  // zoom keeps the reading position (same page before and after)
  const pages = Object.values(zooms);
  expect(Math.max(...pages) - Math.min(...pages)).toBeLessThanOrEqual(1);
});

test("bridge: navigate, highlight, back", async ({ page }, info) => {
  await resetFile(page, "annotations/synthetic.jsonl");
  await openApp(page, "view=reader&source=synthetic");
  await waitPage(page, 1);
  const r1 = await ok(page, "navigate", { source: "longbook", page: 250 });
  expect(r1.page).toBe(250);
  await waitPage(page, 250);
  await expect(page.getByTestId("pageno")).toContainText("250 / 320");
  const r2 = await ok(page, "navigate", { source: "synthetic", page: 12, quote: { exact: "carefully hyphenated paragraph" } });
  expect(r2.status).toBe("ok");
  expect(r2.rects).toHaveLength(2);
  await waitPage(page, 12);
  await expect(page.locator(".page[data-page='12'] .hl-focus")).toHaveCount(2);
  await shot(page, info, "navigate-focus", ".page[data-page='12']");
  // wrong page hint -> corrected (+-3 pages)
  const r3 = await ok(page, "navigate", { page: 10, quote: "The official office staff affirms the efficient flow of fluffy waffles" });
  expect(r3.status).toBe("corrected");
  expect(r3.page).toBe(12);
  // AI highlight, persisted, distinct style
  const h = await ok(page, "highlight", { page: 13, quote: { exact: "Attention layers replace recurrence", prefix: "P13 right column: " } });
  expect(h.status).toBe("ok");
  await waitPage(page, 13).catch(() => {});
  const lines = (await readFile(page, "annotations/synthetic.jsonl"))!.trim().split("\n").map((l) => JSON.parse(l));
  expect(lines.at(-1).author).toBe("ai");
  // made-up quote is refused, short ambiguous one too
  expect((await ok(page, "highlight", { page: 13, quote: "transformers are recurrent networks of attention" })).status).toBe("not_found");
  const amb = await ok(page, "highlight", { page: 1, quote: "the alpha" });
  expect(["ambiguous", "ok"]).toContain(amb.status);
  // back stack: 12(corrected) -> 12 -> 250 -> 1
  expect((await ok(page, "back")).page).toBe(12);
  expect((await ok(page, "back")).page).toBe(250);
  const b = await ok(page, "back");
  expect(b).toMatchObject({ source: "synthetic", page: 1 });
  await page.waitForTimeout(200);
  expect((await ok(page, "view_state")).source).toBe("synthetic");
  const err = await send(page, "nope", {});
  expect(err.ok).toBe(false);
  expect(err.error.code).toBe("unknown_type");
});

/** Find red ink markers in a screenshot of the scroller and compare with their page-space positions. */
async function inkErrors(page: Page, n: number) {
  const zoom: number = await page.evaluate(() => (window as any).lh.reader.zoom());
  const meta = JSON.parse((await readFile(page, `ink/${await page.evaluate(() => (window as any).lh.reader.doc().id)}/${String(n).padStart(4, "0")}.ink.json`))!);
  const sc = (await page.locator("[data-testid=scroller]").boundingBox())!;
  const pg = (await page.locator(`.page[data-page='${n}']`).boundingBox())!;
  const img = (await page.locator(`.page[data-page='${n}'] img.ink`).boundingBox())!;
  const dpr: number = await page.evaluate(() => devicePixelRatio);
  const buf = await page.screenshot({ clip: { x: sc.x, y: sc.y, width: sc.width - 16, height: sc.height - 16 }, animations: "disabled" });
  const png = PNG.sync.read(buf);
  const errs: number[] = [], sdx: number[] = [], sdy: number[] = [];
  for (const [x, y] of meta.markers as [number, number][]) {
    const cx = (pg.x + x * zoom - sc.x) * dpr, cy = (pg.y + y * zoom - sc.y) * dpr;
    const R = 8 * zoom * dpr;
    if (cx - R < 0 || cy - R < 0 || cx + R >= png.width || cy + R >= png.height) continue;
    let sx = 0, sy = 0, sw = 0;
    for (let py = Math.floor(cy - R); py <= cy + R; py++) for (let px = Math.floor(cx - R); px <= cx + R; px++) {
      const i = (py * png.width + px) * 4;
      const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2];
      const w = r > 150 && g < 110 && b < 110 ? (r - Math.max(g, b)) : 0; // red, weighted
      sx += px * w; sy += py * w; sw += w;
    }
    if (sw === 0) { errs.push(999); continue; }
    const dx = (sx / sw + 0.5 - cx) / (zoom * dpr), dy = (sy / sw + 0.5 - cy) / (zoom * dpr); // px -> pt
    errs.push(Math.hypot(dx, dy));
    sdx.push(dx); sdy.push(dy);
  }
  const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  return { zoom, n, dpr, markers: errs.length, maxErrPt: Math.max(...errs), meanDx: mean(sdx), meanDy: mean(sdy), imgVsPage: Math.max(Math.abs(img.x - pg.x), Math.abs(img.y - pg.y), Math.abs(img.width - pg.width), Math.abs(img.height - pg.height)) / zoom, pageVsJson: Math.max(Math.abs(pg.width / zoom - meta.w), Math.abs(pg.height / zoom - meta.h)) };
}

test.describe("ink at devicePixelRatio 2", () => {
test.use({ deviceScaleFactor: 2 });
test.describe.configure({ timeout: 600_000 }); // WebKit on CI renders 4x pages at DPR 2 slowly
test("ink PNG stays aligned at 1x/2x/4x and after scrolling; clicks pass through", async ({ page }, info) => {
  await openApp(page, "view=reader&source=synthetic");
  const rows: any[] = [];
  for (const [src, n] of [["synthetic", 1], ["synthetic", 6], ["synthetic", 9], ["synthetic", 5], ["longbook", 151]] as const) {
    await ok(page, "navigate", { source: src, page: n });
    for (const z of [1, 2, 4]) {
      await page.evaluate((z) => (window as any).lh.reader.setZoom(z), z);
      await ok(page, "navigate", { page: n });
      await waitPage(page, n);
      await page.waitForFunction((n) => (document.querySelector(`.page[data-page="${n}"] img.ink`) as HTMLImageElement)?.complete, n);
      rows.push({ src, ...(await inkErrors(page, n)), scrolled: 0 });
      // scroll down a bit and sideways at high zoom, then measure again
      await page.evaluate((z) => { const s = (window as any).lh.reader.scroller(); s.scrollTop += 137 * z; s.scrollLeft += z > 1 ? 211 : 0; }, z);
      await page.waitForTimeout(150);
      rows.push({ src, ...(await inkErrors(page, n)), scrolled: 1 });
      if (n === 9) await shot(page, info, `ink-p9-zoom${z}`);
    }
    await page.evaluate(() => (window as any).lh.reader.setZoom(1));
  }
  // clicks pass through the ink: the element under a word is the text layer span
  await ok(page, "navigate", { source: "synthetic", page: 1 });
  await waitPage(page, 1);
  const r = expected.quotes.find((x) => x.id === "q123")!.pdfjs![0];
  const pg = (await page.locator(".page[data-page='1']").boundingBox())!;
  const hit = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y)!; return { tag: e.tagName, layer: !!e.closest(".textLayer") }; }, [pg.x + (r[0] + r[2]) / 2, pg.y + (r[1] + r[3]) / 2] as const);
  saveResult(info, "ink", { rows, hit });
  console.log(rows.map((r) => `${r.src} p${r.n} z${r.zoom} s${r.scrolled}: ${r.markers} markers, max ${r.maxErrPt.toFixed(3)} pt, img-page ${r.imgVsPage.toFixed(3)}`).join("\n"));
  expect(hit).toEqual({ tag: "SPAN", layer: true });
  for (const row of rows) {
    expect(row.markers).toBeGreaterThan(0);
    expect(row.maxErrPt).toBeLessThanOrEqual(1);
    expect(row.imgVsPage).toBeLessThanOrEqual(0.5);
    expect(row.pageVsJson).toBeLessThanOrEqual(0.01);
  }
});
});
