// Two-page spreads and Pages navigation in the PC reader, plus readers kept alive when the pane shows another view.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { api, makePdf, newProject, paletteOpen, paletteRun, putFile, redDotPng, SCREENS, openView, showChrome, zoomOf } from "./env";

let project = "";
let source = "";
const N = 10;
const PAGES = Array.from({ length: N }, (_, i) => [
  `Section ${i + 1}`,
  "",
  `On page ${i + 1} the quick brown fox jumps over the lazy dog again and again.`,
  `Spread marker ${i + 1}: every page has a line of its own to find.`,
  "A function that calls itself needs a base case, or it never stops.",
  "",
  `Closing line of page ${i + 1}.`,
]);

test.beforeAll(async () => {
  project = await newProject();
  const a = await api();
  const r = await a.post(`/api/p/${project}/sources`, { multipart: { file: { name: "spreads.pdf", mimeType: "application/pdf", buffer: makePdf(PAGES) } } });
  source = (await r.json()).id;
  for (let i = 0; i < 100; i++) {
    const g = await (await a.get(`/api/p/${project}/sources/${source}`)).json();
    if (g.status === "ready") break;
    await new Promise((res) => setTimeout(res, 200));
  }
  await putFile(project, "maps/plan.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Plan map", elements: [{ type: "rectangle", id: "r1", x: 0, y: 0, width: 200, height: 60, label: { text: "Plan" } }] }), "application/json");
});

const reader = (p: Page, pane = 0) => p.locator(`[data-pane="${pane}"] [data-reader]:not([data-active="false"])`);
const box = async (p: Page, sel: string) => (await p.locator(sel).first().boundingBox())!;

async function open(page: Page, w: number, h = 1000, path = `/p/${project}/read/${source}`) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(path);
  await ready(page);
}
async function ready(page: Page) {
  await expect(page.locator(".textLayer[data-ready='1']").first()).toBeVisible();
  if (await page.locator("#tutor").isVisible()) await page.click(`#tutor [aria-label="Close tutor"]`); // the pane gets the full width
  await expect(page.locator("#tutor")).toHaveCount(0);
}
async function setLayout(page: Page, opts: { layout?: "auto" | "single" | "two"; cover?: boolean; nav?: "scroll" | "pages" }) {
  await openView(page);
  const menu = page.locator("[data-layout-menu]");
  if (opts.layout) await menu.locator(`[data-layout="${opts.layout}"]`).click();
  if (opts.cover !== undefined && (await menu.locator("[data-cover]").getAttribute("aria-pressed")) !== String(opts.cover)) await menu.locator("[data-cover]").click();
  if (opts.nav) await menu.locator(`[data-nav-mode="${opts.nav}"]`).click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
}
const shown = async (page: Page) => (await page.locator("[data-viewer] .page").evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.page)))).sort((a, b) => a - b);

/** The server's client-tool requests, faked over the page's WebSocket (as in chat.spec). */
async function fakeServer(page: Page) {
  const replies = new Map<string, { ok?: boolean; result?: any }>();
  let route: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.id?.startsWith("fake_") && m.ok !== undefined) { replies.set(m.id, m); return; }
      server.send(raw);
    });
  });
  let n = 0;
  return async (type: string, payload: unknown) => {
    const id = `fake_${++n}`;
    await expect.poll(() => !!route).toBe(true);
    route!.send(JSON.stringify({ id, type, payload }));
    await expect.poll(() => replies.has(id), { timeout: 15_000 }).toBe(true);
    return replies.get(id)!;
  };
}

test("Auto: two-up in a wide pane, single in a narrow one and in split panes; book cover vs pairs", async ({ page }, info) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
  await open(page, 1600);
  await expect(reader(page)).toHaveAttribute("data-spread", "two");
  await expect(reader(page)).toHaveAttribute("data-cover", "false"); // a short document: plain pairs
  const p1 = await box(page, '.page[data-page="1"]'), p2 = await box(page, '.page[data-page="2"]');
  expect(Math.abs(p1.y - p2.y)).toBeLessThan(2);
  expect(p2.x).toBeGreaterThan(p1.x + p1.width);
  expect(p1.width).toBeGreaterThan(612 * 0.9); // each page still at ≥ 0.9×
  await page.screenshot({ path: `${SCREENS}/spreads-auto-two-${info.project.name}.png` });
  await openView(page);
  await expect(page.locator("[data-layout-menu]")).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/spreads-menu-${info.project.name}.png`, clip: { x: 1100, y: 0, width: 500, height: 420 } });
  await page.keyboard.press("Escape");

  // book cover: page 1 alone (on the right), then 2–3
  await setLayout(page, { cover: true });
  await expect(reader(page)).toHaveAttribute("data-cover", "true");
  const c1 = await box(page, '.page[data-page="1"]'), c2 = await box(page, '.page[data-page="2"]'), c3 = await box(page, '.page[data-page="3"]');
  expect(c2.y).toBeGreaterThan(c1.y + c1.height - 2);
  expect(Math.abs(c2.y - c3.y)).toBeLessThan(2);
  expect(c3.x).toBeGreaterThan(c2.x + c2.width);
  expect(Math.abs(c1.x - c3.x)).toBeLessThan(2); // the cover sits in the right-hand slot
  await page.screenshot({ path: `${SCREENS}/spreads-cover-${info.project.name}.png` });

  // remembered per source
  await page.reload();
  await ready(page);
  await expect(reader(page)).toHaveAttribute("data-cover", "true");
  await setLayout(page, { cover: false });

  // a narrow window: single (the pane re-evaluates on resize)
  await page.setViewportSize({ width: 900, height: 1000 });
  await expect(reader(page)).toHaveAttribute("data-spread", "single");
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(reader(page)).toHaveAttribute("data-spread", "two");

  // split panes on a wide screen: each pane decides from its own width
  await page.setViewportSize({ width: 1800, height: 1000 });
  await paletteRun(page, "duplicate", "tab.duplicate"); // the same book on both sides
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  await expect(reader(page, 0)).toHaveAttribute("data-spread", "single");
  await expect(reader(page, 1)).toHaveAttribute("data-spread", "single");
  // drag the divider far right: the left pane gets wide enough for two-up again
  const d = await box(page, "#pane-divider");
  await page.mouse.move(d.x + 1, d.y + 300);
  await page.mouse.down();
  await page.mouse.move(1800 * 0.85, d.y + 300, { steps: 6 });
  await page.mouse.up();
  await expect(reader(page, 0)).toHaveAttribute("data-spread", "two");
  await expect(reader(page, 1)).toHaveAttribute("data-spread", "single");
  await page.screenshot({ path: `${SCREENS}/spreads-split-${info.project.name}.png` });
  await page.click('#pane-divider [data-close-pane]');
});

test("Pages mode: fit page, flips with keys and edge clicks, selection still works, navigate lands on the spread", async ({ page }, info) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
  const call = await fakeServer(page);
  await open(page, 1600);
  await setLayout(page, { layout: "two", cover: false, nav: "pages" });
  await expect(reader(page)).toHaveAttribute("data-nav", "pages");
  await expect.poll(() => shown(page)).toEqual([1, 2]);
  // fit page: the whole spread is on screen, nothing to scroll
  const v = await box(page, "[data-viewer]");
  const p2 = await box(page, '.page[data-page="2"]');
  expect(p2.y + p2.height).toBeLessThanOrEqual(v.y + v.height + 1);
  expect(await page.locator("[data-viewer]").evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SCREENS}/spreads-pages-${info.project.name}.png` });

  // keys
  await page.mouse.click(p2.x + p2.width / 2, p2.y + p2.height * 0.8); // focus the book (not an edge)
  await expect.poll(() => shown(page)).toEqual([1, 2]);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  await page.keyboard.press("PageDown");
  await expect.poll(() => shown(page)).toEqual([5, 6]);
  await page.keyboard.press(" ");
  await expect.poll(() => shown(page)).toEqual([7, 8]);
  await page.keyboard.press("Shift+ ");
  await expect.poll(() => shown(page)).toEqual([5, 6]);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  await page.keyboard.press("End");
  await expect.poll(() => shown(page)).toEqual([9, 10]);
  await page.keyboard.press("Home");
  await expect.poll(() => shown(page)).toEqual([1, 2]);
  await expect(page.locator("[data-page-input]")).toHaveValue("1");
  await expect(page.locator("[data-back-pill]")).toHaveCount(0); // flips are not jumps

  // edge zones: the outer edge of the right page flips forward, of the left page back
  let r = await box(page, '.page[data-page="2"]');
  await page.mouse.move(r.x + r.width - 6, r.y + r.height / 2);
  await expect(page.locator("[data-flip-hint='1']")).toBeVisible();
  await page.mouse.click(r.x + r.width - 6, r.y + r.height / 2);
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  r = await box(page, '.page[data-page="3"]');
  await page.mouse.click(r.x - 20, r.y + r.height / 2); // just outside the left page works too
  await expect.poll(() => shown(page)).toEqual([1, 2]);
  // the toolbar arrows flip as well
  await showChrome(page);
  await page.click("[data-next-page]");
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  // a horizontal trackpad swipe flips
  const c = await box(page, '.page[data-page="4"]');
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.wheel(80, 0);
  await expect.poll(() => shown(page)).toEqual([5, 6]);
  await page.waitForTimeout(500);
  await page.mouse.wheel(-80, 0);
  await expect.poll(() => shown(page)).toEqual([3, 4]);

  // text selection: a drag starting in the edge zone doesn't flip; a drag over a line selects it
  const tl = page.locator('.textLayer[data-page="3"] span', { hasText: "Spread marker 3" }).first();
  const s = (await tl.boundingBox())!;
  r = await box(page, '.page[data-page="3"]');
  await page.mouse.move(r.x + 4, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width * 0.6, s.y + s.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  await page.mouse.move(s.x + 1, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width * 0.6, s.y + s.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator("#sel-menu")).toBeVisible();
  expect(await page.evaluate(() => getSelection()!.toString())).toContain("Spread marker");
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  await page.screenshot({ path: `${SCREENS}/spreads-pages-select-${info.project.name}.png` });
  await page.mouse.click(c.x + c.width / 2, c.y + c.height * 0.85);

  // navigate (client tool): to the spread with the page, the passage spot-highlighted; a jump gets a back pill
  const nav = await call("navigate", { source, page: 7, quote: "Spread marker 7: every page has a line of its own to find." });
  expect(nav.result).toMatchObject({ ok: true, page: 7, found: true });
  await expect.poll(() => shown(page)).toEqual([7, 8]);
  await expect(page.locator('.page[data-page="7"] [data-spot]').first()).toBeVisible();
  const vs = await call("get_view_state", {});
  expect(vs.result.visible_pages).toEqual([7, 8]);
  // the visible region: both pages of the spread, whole (fit page)
  expect(vs.result.visible).toEqual([{ page: 7, top: 0, bottom: 1 }, { page: 8, top: 0, bottom: 1 }]);
  // zoomed in, the region is the part of the spread on screen
  await openView(page);
  await page.click("[data-zoom-in]");
  await page.click("[data-zoom-in]");
  await expect.poll(() => zoomOf(page)).toBeGreaterThan(130);
  await page.waitForTimeout(300);
  const vz = (await call("get_view_state", {})).result;
  expect(vz.visible_pages).toEqual([7, 8]);
  expect(vz.visible).toHaveLength(2);
  for (const r of vz.visible) { expect(r.top).toBeGreaterThanOrEqual(0); expect(r.bottom).toBeLessThan(1); expect(r.bottom).toBeGreaterThan(r.top); }
  await page.click("[data-fit=page]"); // back to fit page
  await page.keyboard.press("Escape");
  // two-up scrolling: both pages of each row on screen are reported
  await setLayout(page, { nav: "scroll" });
  await expect(reader(page)).toHaveAttribute("data-nav", "scroll");
  const vsc = (await call("get_view_state", {})).result;
  expect(vsc.visible_pages).toEqual(expect.arrayContaining([7, 8]));
  expect(vsc.visible.filter((r: any) => r.page === 7 || r.page === 8)).toHaveLength(2);
  await setLayout(page, { nav: "pages" });
  await expect.poll(() => shown(page)).toEqual([7, 8]);
  await expect(page.locator("[data-back-pill]")).toBeVisible();
  await page.click("#return-go");
  await expect.poll(() => shown(page)).toEqual([3, 4]);
});

test("spreads: margin cards on the outer side, a cross-page arrow across the gutter, ink overlay aligned", async ({ page }, info) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
  const call = await fakeServer(page);
  await putFile(project, "notes/left.md", `---\ntitle: Left page note\nanchor:\n  source: ${source}\n  page: 3\n  quote: "Spread marker 3: every page has a line of its own to find."\n---\n\nOn the left.\n`, "text/markdown");
  await putFile(project, "notes/right.md", `---\ntitle: Right page note\nanchor:\n  source: ${source}\n  page: 4\n  quote: "Spread marker 4: every page has a line of its own to find."\n---\n\nOn the right.\n`, "text/markdown");
  await putFile(project, `ink/${source}/0004.ink.json`, JSON.stringify({ v: 1, page: 4, size: { w: 612, h: 792, unit: "pt" }, scale: 1 }), "application/json");
  await putFile(project, `ink/${source}/0004.ink.png`, redDotPng(612, 792), "image/png");

  await open(page, 1920, 1080, `/p/${project}/read/${source}?page=3`);
  await setLayout(page, { layout: "two", cover: false, nav: "pages" });
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  const left = await box(page, '.page[data-page="3"]'), right = await box(page, '.page[data-page="4"]');
  const lc = page.locator('[data-note-card="notes/left.md"]'), rc = page.locator('[data-note-card="notes/right.md"]');
  await expect(lc).toBeVisible();
  await expect(rc).toBeVisible();
  const lb = (await lc.boundingBox())!, rb = (await rc.boundingBox())!;
  expect(lb.x + lb.width).toBeLessThanOrEqual(left.x + 1); // the left page's card in the left margin
  expect(rb.x).toBeGreaterThanOrEqual(right.x + right.width - 1); // the right page's card in the right margin

  // ink PNG of the right page: stretched exactly to its page box
  const ink = page.locator('img[data-ink="4"]');
  await expect(ink).toBeVisible();
  const ib = (await ink.boundingBox())!;
  for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(ib[k] - right[k])).toBeLessThan(1);

  // a tutor arrow from the left page to the right page goes straight across the gutter
  const ann = await call("annotate", { source, items: [
    { kind: "arrow", from: { page: 3, quote: "Spread marker 3" }, to: { page: 4, quote: "Spread marker 4" }, label: "same idea" },
    { kind: "margin_note", at: { page: 3, quote: "Closing line of page 3." }, text: "Left margin note." },
  ] });
  expect(ann.result.ok).toBe(true);
  const arrow = page.locator('#cross-arrows [data-arrow-route="gutter"] path');
  await expect(arrow).toBeVisible();
  const ab = (await arrow.boundingBox())!;
  expect(ab.x).toBeLessThan(left.x + left.width); // starts on the left page
  expect(ab.x + ab.width).toBeGreaterThan(right.x); // ends on the right page
  expect(ab.x + ab.width).toBeLessThan(right.x + right.width); // never detours through the right margin
  const mn = (await page.locator("[data-margin-note]").boundingBox())!;
  expect(mn.x + mn.width).toBeLessThanOrEqual(left.x + 1);
  await page.waitForTimeout(1500); // let the drawings draw in
  await page.screenshot({ path: `${SCREENS}/spreads-margins-arrow-${info.project.name}.png` });

  // the same in scrolling two-up at a narrower width (compact cards inside the page, on the outer side)
  await setLayout(page, { nav: "scroll" });
  await page.setViewportSize({ width: 1500, height: 1000 });
  await expect(reader(page)).toHaveAttribute("data-spread", "two");
  const l2 = await box(page, '.page[data-page="3"]'), r2 = await box(page, '.page[data-page="4"]');
  const lb2 = (await lc.boundingBox())!, rb2 = (await rc.boundingBox())!;
  expect(lb2.x - l2.x).toBeLessThan(l2.width / 2);
  expect(rb2.x + rb2.width).toBeGreaterThan(r2.x + r2.width / 2);
  const ib2 = (await ink.boundingBox())!;
  for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(ib2[k] - r2[k])).toBeLessThan(1);
  await page.screenshot({ path: `${SCREENS}/spreads-scroll-narrow-${info.project.name}.png` });
});

test("annotation labels stay on screen and off the other page: braces and margin notes, single and two-up", async ({ page }, info) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
  const call = await fakeServer(page);
  const LONG = "the line every page has, which the rest of the chapter builds on";
  const inside = async (what: string, lo: number, hi: number) => {
    const labels = page.locator("[data-ann] text");
    await expect(labels.first()).toBeVisible();
    for (const b of await labels.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, r: r.right, t: e.textContent }; }))) {
      expect(b.x, `${what}: "${b.t}" starts at ${b.x}`).toBeGreaterThanOrEqual(lo - 1);
      expect(b.r, `${what}: "${b.t}" ends at ${b.r}`).toBeLessThanOrEqual(hi + 1);
    }
    for (const m of await page.locator("[data-margin-note]").all()) {
      const b = (await m.boundingBox())!;
      expect(b.x, `${what}: margin note`).toBeGreaterThanOrEqual(lo - 1);
    }
  };

  // single page, the page against the viewer's left edge: a long brace label has ~30 px on the left
  await open(page, 840, 1000, `/p/${project}/read/${source}?page=1`);
  await setLayout(page, { layout: "single", nav: "scroll" });
  await expect(reader(page)).toHaveAttribute("data-spread", "single");
  expect((await call("annotate", { source, items: [
    { kind: "brace", span: { page: 1, quote: "Spread marker 1: every page has a line of its own to find." }, label: LONG },
    { kind: "brace", span: { page: 1, quote: "A function that calls itself needs a base case" }, label: "base case" },
    { kind: "margin_note", at: { page: 1, quote: "Closing line of page 1." }, text: "A note in the margin." },
  ] })).result.ok).toBe(true);
  await expect(page.locator('[data-ann-kind="brace"]')).toHaveCount(2);
  const viewer = await box(page, "[data-viewer]");
  await inside("single", viewer.x, viewer.x + viewer.width);
  // a label that fits stays on the left; the long one moves right, with its brace
  await expect(page.locator('[data-ann-kind="brace"]', { hasText: "base case" })).toHaveAttribute("data-brace-side", "left");
  await expect(page.locator('[data-ann-kind="brace"]', { hasText: "builds on" })).toHaveAttribute("data-brace-side", "right");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SCREENS}/ann-labels-single-${info.project.name}.png` });
  expect((await call("clear_annotations", { source })).result.ok).toBe(true);

  // two-up with narrow outer margins: the left page's labels stay on screen, the right page's off the left page
  await page.setViewportSize({ width: 1200, height: 1000 });
  await setLayout(page, { layout: "two", cover: false, nav: "pages" });
  await page.locator("[data-page-input]").fill("3");
  await page.keyboard.press("Enter");
  await expect.poll(() => shown(page)).toEqual([3, 4]);
  expect((await call("annotate", { source, items: [
    { kind: "brace", span: { page: 3, quote: "Spread marker 3: every page has a line of its own to find." }, label: LONG },
    { kind: "margin_note", at: { page: 3, quote: "Closing line of page 3." }, text: "Left margin note." },
  ] })).result.ok).toBe(true);
  const v2 = await box(page, "[data-viewer]"), left = await box(page, '.page[data-page="3"]'), right = await box(page, '.page[data-page="4"]');
  await inside("two-up, left page", v2.x, left.x + left.width + 10);
  expect((await call("clear_annotations", { source })).result.ok).toBe(true);
  expect((await call("annotate", { source, items: [
    { kind: "brace", span: { page: 4, quote: "Spread marker 4: every page has a line of its own to find." }, label: LONG },
  ] })).result.ok).toBe(true);
  await inside("two-up, right page", right.x - 10, v2.x + v2.width);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SCREENS}/ann-labels-two-up-${info.project.name}.png` });
  expect((await call("clear_annotations", { source })).result.ok).toBe(true);
});

test("a pane switched to a map and back keeps the reader: same offset, zoom and rendered pages", async ({ page }, info) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
  await open(page, 1200, 900);
  await expect(reader(page)).toHaveAttribute("data-spread", "single");
  await openView(page);
  await page.click("[data-zoom-in]");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  const zoom = await zoomOf(page);
  await page.locator("[data-page-input]").fill("5");
  await page.keyboard.press("Enter");
  await page.locator("[data-viewer]").evaluate((e) => e.scrollBy(0, 137));
  await expect(page.locator('.page[data-page="5"] canvas[data-render-seq]')).toHaveCount(1);
  await page.waitForTimeout(600);
  const before = await page.locator("[data-viewer]").evaluate((e) => ({ top: e.scrollTop, left: e.scrollLeft }));
  const seqs = () => page.locator("[data-reader] canvas[data-render-seq]").evaluateAll((els) => els.map((e) => `${(e.parentElement as HTMLElement).dataset.page}:${(e as HTMLElement).dataset.renderSeq}`).sort());
  const s0 = await seqs();
  expect(s0.length).toBeGreaterThan(0);

  // the map's tab
  await paletteOpen(page, "plan", "Plan");
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "map");
  await expect(page.locator("[data-map-canvas]")).toBeVisible({ timeout: 30_000 });

  // and the book's tab again: instant, same place, nothing re-rendered
  await page.locator("[data-tab-title]").first().click();
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "source");
  await expect(reader(page)).toBeVisible();
  const after = await page.locator("[data-viewer]").evaluate((e) => ({ top: e.scrollTop, left: e.scrollLeft }));
  expect(after).toEqual(before);
  expect(await zoomOf(page)).toBe(zoom);
  await page.waitForTimeout(500);
  expect(await seqs()).toEqual(s0);
  await expect(page.locator("[data-page-input]")).toHaveValue("5");
  await page.screenshot({ path: `${SCREENS}/reader-kept-alive-${info.project.name}.png` });
});
