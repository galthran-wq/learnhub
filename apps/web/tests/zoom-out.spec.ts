// Zooming out never shows a blank page: during the gesture (a CSS transform that shrinks the page layer and brings
// pages into view) and through the commit (the re-render at the new zoom), every page on screen has a painted
// bitmap, in every frame (lib/probe counts the frames that don't). Scroll and Pages, single and two-up.
import { expect, test, type Page } from "@playwright/test";
import { newProject, uploadBook, zoomOf } from "./env";

let project = "";
let source = "";
const PAGES = 30;
test.beforeAll(async () => {
  project = await newProject("Zoom out");
  const pages = Array.from({ length: PAGES }, (_, i) => [`Page ${i + 1}`, "", ...Array.from({ length: 30 }, (_, k) => `Line ${k + 1} of page ${i + 1}: the quick brown fox jumps over the lazy dog.`)]);
  source = (await uploadBook(project, pages, "long.pdf", [["Start", 1]])).id;
});

interface Probe { frames: number; blankFrames: number; maxOnScreen: number; samples: { t: number; pages: number[] }[] }
const start = (page: Page) => page.evaluate(() => (window as unknown as { lhProbe: { start(): boolean } }).lhProbe.start());
const stop = (page: Page) => page.evaluate(() => (window as unknown as { lhProbe: { stop(): Probe } }).lhProbe.stop());
const layerScaled = (page: Page) => page.locator("[data-page-layer]").evaluate((e) => /scale\(/.test(e.getAttribute("style") ?? ""));

/** A Ctrl+wheel zoom gesture at the pane's centre, `steps` wheel events of `dy` (positive = out), then the settle. */
async function wheelZoom(page: Page, dy: number, steps: number) {
  const v = (await page.locator("[data-viewer]").boundingBox())!;
  await page.mouse.move(v.x + v.width / 2, v.y + v.height / 2);
  const z0 = await zoomOf(page);
  await page.keyboard.down("Control");
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy); await page.waitForTimeout(40); }
  await page.keyboard.up("Control");
  await expect.poll(() => layerScaled(page)).toBe(false);
  await expect.poll(() => zoomOf(page)).not.toBe(z0);
  await page.waitForTimeout(700); // the re-render after the commit
}

async function expectNoBlank(page: Page, what: string, run: () => Promise<void>) {
  await start(page);
  await run();
  const p = await stop(page);
  test.info().annotations.push({ type: what, description: JSON.stringify(p) });
  expect(p.frames, `${what}: frames sampled`).toBeGreaterThan(10);
  expect(p.maxOnScreen, `${what}: pages on screen`).toBeGreaterThan(0);
  expect(p.blankFrames, `${what}: frames with a blank page on screen: ${JSON.stringify(p.samples)}`).toBe(0);
}

async function openAt(page: Page, n: number) {
  await page.goto(`/p/${project}/read/${source}?page=${n}`);
  await expect(page.locator(`.page[data-page='${n}'] canvas[data-rendered]`)).toHaveCount(1);
  await page.waitForTimeout(500);
}

test("zoom out to the minimum, to half of fit and back to fit: no frame shows a blank page", async ({ page }) => {
  await openAt(page, 12);
  const fit = await zoomOf(page);
  // the pages on screen keep their canvas through the zoom (not unmounted and mounted blank again at the commit)
  const tag = () => page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>(".page canvas.page-canvas")].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((c) => { (c as unknown as { lhTag: number }).lhTag = 1; return Number(c.closest<HTMLElement>(".page")!.dataset.page); }));
  const kept = (ns: number[]) => page.evaluate((ns) => ns.filter((n) => (document.querySelector(`.page[data-page="${n}"] canvas.page-canvas`) as unknown as { lhTag?: number } | null)?.lhTag === 1), ns);
  const before = await tag();
  await expectNoBlank(page, "to the minimum", () => wheelZoom(page, 60, 12));
  expect(await zoomOf(page)).toBe(30);
  expect(await kept(before), "same canvas elements").toEqual(before);
  // every page on screen re-rendered at the new zoom (sharp, not the stretched thumbnail)
  await expect.poll(() => page.evaluate(() => {
    const p = (window as unknown as { lhProbe: { blankPages(): { onScreen: number; blank: number[] } } }).lhProbe.blankPages();
    const shown = [...document.querySelectorAll<HTMLCanvasElement>(".page canvas.page-canvas")].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
    return p.blank.length === 0 && shown.length >= 3 && shown.every((c) => c.dataset.rendered === "0.3");
  })).toBe(true);
  await expectNoBlank(page, "in to half of fit", () => wheelZoom(page, -40, 3));
  await expectNoBlank(page, "out again, slowly", () => wheelZoom(page, 15, 10));
  await expectNoBlank(page, "back to fit (Ctrl+0)", async () => {
    await page.keyboard.press("Control+0");
    await expect.poll(() => zoomOf(page)).toBe(fit);
    await page.waitForTimeout(700);
  });
});

test("zooming out after a long jump, in two-up and in Pages mode: no blank page", async ({ page }) => {
  await openAt(page, 24);
  await expectNoBlank(page, "far into the book", () => wheelZoom(page, 80, 8));
  await page.keyboard.press("Control+0");
  await page.waitForTimeout(600);
  // two-up spreads (View menu), then Pages
  await page.locator("[data-viewer]").click({ position: { x: 10, y: 300 } });
  await page.keyboard.press("v");
  await page.locator("[data-view-menu]").locator("[data-layout=two]").click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);
  await expectNoBlank(page, "two-up", () => wheelZoom(page, 70, 8));
  await page.keyboard.press("v");
  await page.locator("[data-view-menu]").locator("[data-nav-mode=pages]").click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);
  await expectNoBlank(page, "Pages mode", () => wheelZoom(page, 70, 6));
});
