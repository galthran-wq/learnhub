// The back pill returns to the exact reading position and stays there: no delayed second jump.
// A long generated book with varied page sizes; after each Back the scroll position and current page are sampled
// for 2 s (every frame) and must settle on the target without moving again.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { newProject, putFile, uploadBook } from "./env";

let project = "";
let source = "";
const N = 90;
const SHAPES: [number, number][] = [[612, 792], [792, 612], [420, 595], [612, 1008], [500, 500]];
const SIZES = Array.from({ length: N }, (_, i) => SHAPES[(i * 7 + (i >> 2)) % SHAPES.length]);
const PAGES = Array.from({ length: N }, (_, i) => [`Section ${i + 1}`, "", `This is the marker sentence for page ${i + 1} of the long book.`, "Some filler text so the page has a few lines."]);
const TITLE = "Recursion for testers"; // makePdf's document title

test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project, PAGES, "long.pdf", [["Part A", 5], ["Part B", 40], ["Part C", 80]], SIZES)).id;
  await putFile(project, "maps/side.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Side", elements: [{ type: "rectangle", id: "r1", x: 0, y: 0, width: 200, height: 60, label: { text: "box" } }] }), "application/json");
});

type Sample = { t: number; top: number; page: string };
/** Scroll top and page field of a reader, every frame for `ms`. */
async function sample(page: Page, root = "", ms = 2000): Promise<Sample[]> {
  return page.evaluate(({ root, ms }) => new Promise<Sample[]>((res) => {
    const out: Sample[] = [];
    const t0 = performance.now();
    const tick = () => {
      const v = document.querySelector(`${root} [data-viewer]`) as HTMLElement | null;
      const inp = document.querySelector(`${root} [data-page-input]`) as HTMLInputElement | null;
      out.push({ t: Math.round(performance.now() - t0), top: Math.round(v?.scrollTop ?? -1), page: inp?.value ?? "" });
      if (performance.now() - t0 < ms) requestAnimationFrame(tick); else res(out);
    };
    tick();
  }), { root, ms });
}
const scrollTop = (page: Page, root = "") => page.locator(`${root} [data-viewer]`).evaluate((e) => Math.round(e.scrollTop));

/** After Back: the page settles on `want` and then neither the page nor the scroll position moves again. */
async function expectSettled(page: Page, want: number, root = "") {
  const s = await sample(page, root);
  const i = s.findIndex((x) => x.page === String(want));
  const trace = s.map((x) => `${x.t}:${x.top}/${x.page}`).join(" ");
  expect(i, `never reached p. ${want}: ${trace}`).toBeGreaterThanOrEqual(0);
  expect(i, `reached p. ${want} late: ${trace}`).toBeLessThan(s.length / 3);
  const tail = s.slice(i);
  expect(tail.every((x) => x.page === String(want)), `left p. ${want}: ${trace}`).toBe(true);
  expect(Math.max(...tail.map((x) => x.top)) - Math.min(...tail.map((x) => x.top)), `scroll moved after Back: ${trace}`).toBeLessThanOrEqual(2);
}

async function openAt(page: Page, n: number) {
  await page.goto(`/p/${project}/read/${source}?page=${n}`);
  await expect(page.locator("[data-page-input]")).toHaveValue(String(n));
  await page.waitForTimeout(600); // the page report settles (URL, view state)
}
async function goToPage(page: Page, n: number, root = "") {
  await page.locator(`${root} [data-page-input]`).fill(String(n));
  await page.locator(`${root} [data-page-input]`).press("Enter");
  await expect(page.locator(`${root} [data-page-input]`)).toHaveValue(String(n));
}
/** Scroll a little inside the page, so Back has an offset within the page to restore. */
async function nudge(page: Page, dy = 137, root = "") {
  await page.locator(`${root} [data-viewer]`).evaluate((e, dy) => { e.scrollTop += dy; }, dy);
  await page.waitForTimeout(150);
}
async function back(page: Page, root = "") {
  // force: the pill is centered in its pane, which may still be settling its width on a cold start (tutor panel)
  await page.locator(`${root} #return-go`).click({ force: true });
}

async function tutor(page: Page) {
  const replies = new Map<string, unknown>();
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
    return replies.get(id);
  };
}

/** The reading line (one third down the pane) as page + fraction of that page's height: independent of the zoom. */
const readingLine = (page: Page, root = "") => page.locator(`${root} [data-viewer]`).evaluate((v) => {
  const at = v.scrollTop + v.clientHeight / 3;
  for (const el of v.querySelectorAll<HTMLElement>(".page")) {
    const top = parseFloat(el.style.top), h = parseFloat(el.style.height);
    if (at >= top && at < top + h + 14) return { page: Number(el.dataset.page), frac: Math.round(((at - top) / h) * 1000) / 1000 };
  }
  return null;
});
async function expectLine(page: Page, line: { page: number; frac: number } | null, root = "") {
  const now = await readingLine(page, root);
  expect(now?.page, `reading line ${JSON.stringify(now)} vs ${JSON.stringify(line)}`).toBe(line!.page);
  expect(Math.abs(now!.frac - line!.frac), `reading line ${JSON.stringify(now)} vs ${JSON.stringify(line)}`).toBeLessThan(0.01);
}

test("back after a page jump returns to the exact spot and stays", async ({ page }) => {
  await openAt(page, 28);
  await nudge(page);
  const line = await readingLine(page);
  await goToPage(page, 75);
  await page.waitForTimeout(700);
  await back(page);
  await expectSettled(page, 28);
  await expectLine(page, line);
});

test("back after a contents jump", async ({ page }) => {
  await openAt(page, 28);
  await nudge(page);
  await page.click("[data-toc-btn]"); // the side panel narrows the pane, and closes after the jump: two fit-width zooms
  await page.waitForTimeout(400);
  const line = await readingLine(page);
  await page.getByText("Part C").click();
  await expect(page.locator("[data-page-input]")).toHaveValue("80");
  await page.waitForTimeout(700);
  await back(page);
  await expectSettled(page, 28);
  await expectLine(page, line);
});

test("back after a tutor navigate, slow and right away", async ({ page }) => {
  const call = await tutor(page);
  await openAt(page, 28);
  await nudge(page);
  const line = await readingLine(page);
  await call("navigate", { source, page: 75, quote: "This is the marker sentence for page 75" });
  await expect(page.locator("[data-page-input]")).toHaveValue("75");
  await page.waitForTimeout(1200);
  await back(page);
  await expectSettled(page, 28);
  await expectLine(page, line);
  // again, Back while the smooth scroll and the page report are still in flight
  await call("navigate", { source, page: 75, quote: "This is the marker sentence for page 75" });
  await back(page);
  await expectSettled(page, 28);
  await expectLine(page, line);
});

test("back after a zoom change keeps the position within the page", async ({ page }) => {
  await openAt(page, 28);
  await nudge(page, 300);
  const line = await readingLine(page);
  await goToPage(page, 75);
  await page.waitForTimeout(500);
  await page.click("[aria-label='Zoom in']");
  await page.waitForTimeout(500);
  await back(page);
  await expectSettled(page, 28);
  await expectLine(page, line);
});

test("back right after load", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}?page=28`);
  await expect(page.locator("[data-page-input]")).toHaveValue("28");
  await goToPage(page, 75);
  await back(page);
  await expectSettled(page, 28);
});

test("a page typed while the book is still scrolling is the page you get", async ({ page }) => {
  const call = await tutor(page);
  await openAt(page, 10);
  // a long smooth scroll (the tutor's navigate) is under way while the page number is typed
  await call("navigate", { source, page: 85, quote: "This is the marker sentence for page 85" });
  const input = page.locator("[data-page-input]");
  await input.fill("33");
  await page.waitForTimeout(150); // more scrolling while the field has focus: the typed value stays
  await expect(input).toHaveValue("33");
  await page.keyboard.press("Enter");
  await expectSettled(page, 33);
});

test("back after switching the pane to a map and returning", async ({ page }) => {
  const toMap = async () => {
    await page.locator(".switcher").click();
    await page.locator("[data-switcher-menu] input").fill("side");
    await page.locator('[data-switcher-menu] [data-switch="Side"]').click();
    await expect(page.locator("[data-map-canvas]")).toBeVisible({ timeout: 30_000 });
  };
  const toBook = async () => {
    await page.locator(".switcher").click();
    await page.locator("[data-switcher-menu] input").fill("Recursion");
    await page.locator(`[data-switcher-menu] [data-switch="${TITLE}"]`).first().click();
    await expect(page.locator("[data-reader]:not([data-active=false]) .textLayer[data-ready='1']").first()).toBeVisible();
  };
  await openAt(page, 28);
  await toMap(); // once first, so the map code is loaded: the pill of an in-book jump fades after 9 s
  await toBook();
  await goToPage(page, 28);
  await page.waitForTimeout(500);
  await nudge(page);
  const line = await readingLine(page);
  await goToPage(page, 75);
  await page.waitForTimeout(500);
  await toMap();
  await toBook();
  await expect(page.locator("#return-go")).toContainText("Back to p. 28");
  await back(page);
  await expectSettled(page, 28);
  await expectLine(page, line);
});

test("split with the same book twice: back in one pane does not move the other", async ({ page }) => {
  await openAt(page, 17);
  await page.click("[data-split]");
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  const P0 = '[data-pane="0"]', P1 = '[data-pane="1"]';
  await expect(page.locator(`${P1} .textLayer[data-ready='1']`).first()).toBeVisible();
  await page.waitForTimeout(600);
  const top0 = await scrollTop(page, P0);
  // the right pane jumps around; the left one stays on p. 17
  await goToPage(page, 28, P1);
  await page.waitForTimeout(600);
  await nudge(page, 137, P1);
  const line1 = await readingLine(page, P1);
  await goToPage(page, 75, P1);
  await page.waitForTimeout(600);
  await expect(page.locator(`${P0} [data-page-input]`)).toHaveValue("17");
  await back(page, P1);
  const [s0] = await Promise.all([sample(page, P0), expectSettled(page, 28, P1)]);
  expect(s0.every((x) => x.page === "17" && Math.abs(x.top - top0) <= 2), s0.map((x) => `${x.top}/${x.page}`).join(" ")).toBe(true);
  await expectLine(page, line1, P1);
  await expect(page).toHaveURL(/page=28/); // the URL follows the active pane

  // and the other way round: Back in the left pane leaves the right one alone
  const line0 = await readingLine(page, P0);
  await goToPage(page, 60, P0);
  await page.waitForTimeout(600);
  const top1 = await scrollTop(page, P1);
  await back(page, P0);
  const [s1] = await Promise.all([sample(page, P1), expectSettled(page, 17, P0)]);
  expect(s1.every((x) => x.page === "28" && Math.abs(x.top - top1) <= 2), s1.map((x) => `${x.top}/${x.page}`).join(" ")).toBe(true);
  await expectLine(page, line0, P0);
  await expect(page).toHaveURL(/page=17/);
});
