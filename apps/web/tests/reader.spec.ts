import { expect, test } from "@playwright/test";
import { api, newProject, putFile, redDotPng, selectText, SCREENS, uploadBook, openView, showChrome } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

test("highlight + comment survive a reload; list, bookmark, live updates and ink overlay", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();

  // select a passage → Highlight → comment box → Enter saves
  await selectText(page, 1, "it is also legal for a function to call itself");
  await page.click("#sel-comment");
  await expect(page.locator("#note-box")).toBeVisible();
  await page.fill("#comment-input", "Recursion in one sentence");
  await page.keyboard.press("Enter");
  await expect(page.locator("#note-box")).toHaveCount(0);
  const hl = page.locator("[data-hl]").first();
  await expect(hl).toBeVisible();

  // stored as an annotation record (contract §Annotations)
  const a = await api();
  await expect.poll(async () => (await (await a.get(`/api/p/${project}/file/annotations/${source}.jsonl`)).text())).toContain("Recursion in one sentence");
  const rec = JSON.parse((await (await a.get(`/api/p/${project}/file/annotations/${source}.jsonl`)).text()).trim().split("\n")[0]);
  expect(rec).toMatchObject({ kind: "highlight", author: "you", color: "yellow", comment: "Recursion in one sentence", anchor: { page: 1, quote: "it is also legal for a function to call itself" } });
  expect(rec.anchor.rects.length).toBeGreaterThan(0);

  // bookmark this page (bookmarks/<source>.json)
  await openView(page);
  await page.click("[data-bookmark-toggle]");
  await expect.poll(async () => (await a.get(`/api/p/${project}/file/bookmarks/${source}.json`)).ok()).toBe(true);
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  const box = await page.locator("[data-hl]").first().boundingBox();
  expect(box).not.toBeNull();
  // hover shows the comment
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(page.locator("#hover-note")).toHaveText("Recursion in one sentence");

  // highlights list with search and grouping
  await showChrome(page);
  await page.click("[data-toc-btn]");
  await page.click("[data-side-tab=highlights]");
  await expect(page.locator("[data-highlight-list]")).toContainText("Recursion in one sentence");
  await expect(page.locator("[data-group-title]").first()).toHaveText("Today");
  await page.fill("#hl-search", "nothing like this");
  await expect(page.locator("[data-hl-item]")).toHaveCount(0);
  await page.fill("#hl-search", "sentence");
  await expect(page.locator("[data-hl-item]")).toHaveCount(1);
  await page.click("[data-group=chapter]");
  await expect(page.locator("[data-group-title]").first()).toHaveText("Chapter 1 Recursion");

  // a change from another device arrives live (file_changed with record ops)
  await page.fill("#hl-search", "");
  await a.post(`/api/p/${project}/records/annotations/${source}.jsonl`, { data: { op: "add", id: "ann_remote1", record: { kind: "ai", color: "violet", anchor: { page: 2, quote: "The bottom of the stack, where n=0, is called the base case." }, created: new Date().toISOString(), author: "ai" } } });
  await expect(page.locator('[data-hl-item="ann_remote1"]')).toBeVisible();

  // the iPad's ink PNG for page 1 is overlaid, stretched to the page box
  await putFile(project, `ink/${source}/0001.ink.json`, JSON.stringify({ v: 1, page: 1, size: { w: 612, h: 792, unit: "pt" }, scale: 1 }), "application/json");
  await putFile(project, `ink/${source}/0001.ink.png`, redDotPng(612, 792), "image/png");
  const ink = page.locator('img[data-ink="1"]');
  await expect(ink).toBeVisible();
  const pb = await page.locator('.page[data-page="1"]').boundingBox();
  const ib = await ink.boundingBox();
  expect(Math.abs(pb!.width - ib!.width)).toBeLessThan(1);
  expect(Math.abs(pb!.height - ib!.height)).toBeLessThan(1);

  await page.screenshot({ path: `${SCREENS}/reader-highlights-${info.project.name}.png` });

  // delete the highlight from its comment box
  await page.click("[aria-label='Close contents']");
  await page.locator("[data-hl]").first().click({ force: true });
  await page.click("#delete-highlight");
  await expect.poll(async () => (await (await a.get(`/api/p/${project}/file/annotations/${source}.jsonl`)).text())).not.toContain("Recursion in one sentence");
});

test("selection is a soft tint on the text only (no dark highlight over the canvas)", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}?page=1`);
  const pg = page.locator('.page[data-page="1"]');
  await expect(pg.locator(".textLayer[data-ready='1']")).toBeVisible();
  // drag across several lines
  const b = (await pg.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.14, b.y + b.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.25, { steps: 5 });
  await page.mouse.move(b.x + b.width * 0.65, b.y + b.height * 0.32, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator("#sel-menu")).toBeVisible();
  const look = await page.evaluate(() => {
    const span = document.querySelector('.page[data-page="1"] .textLayer span[data-i]')!;
    // rgba(r, g, b, a) or color(srgb r g b / a) (the tint is mixed from the accent)
    const alpha = (c: string) => { const m = /\/\s*([\d.]+)\s*\)$/.exec(c) ?? /rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/.exec(c); return m ? Number(m[1]) : 1; };
    const sel = getComputedStyle(span, "::selection").backgroundColor;
    const canvas = document.querySelector('.page[data-page="1"] canvas')!;
    return { spanAlpha: alpha(sel), canvasSel: getComputedStyle(canvas).userSelect || (getComputedStyle(canvas) as any).webkitUserSelect, inSel: getSelection()!.containsNode(canvas, true) };
  });
  expect(look.spanAlpha).toBeGreaterThan(0);
  expect(look.spanAlpha).toBeLessThanOrEqual(0.3);
  expect(look.canvasSel).toBe("none");
  expect(look.inSel).toBe(false);
});

test("margin: 'Note here' creates a pinned note shown as a margin card", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}?page=2`);
  await page.click("[aria-label='Close tutor']"); // the margin column has room for cards when the tutor is closed
  await openView(page);
  await page.click("[data-view-menu] [data-layout=single]"); // the full width would make Auto go two-up
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-reader]")).toHaveAttribute("data-spread", "single");
  await page.locator("[data-page-input]").fill("2"); // a spread starts at p. 1: back to p. 2
  await page.locator("[data-page-input]").press("Enter");
  await page.waitForTimeout(800); // the re-layout settles
  const pg = page.locator('.page[data-page="2"]');
  await expect(pg.locator(".textLayer[data-ready='1']")).toBeVisible();
  const b = (await pg.boundingBox())!;
  // hover the margin column right of the page at a line of text
  await page.mouse.move(b.x + b.width + 60, b.y + b.height * 0.17);
  const ghost = page.locator("#margin-ghost");
  await expect(ghost).toBeVisible();
  // a plain click on the page does nothing special
  await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.6);
  await expect(page.locator("#margin-menu")).toHaveCount(0);
  await page.mouse.move(b.x + b.width + 60, b.y + b.height * 0.17);
  await ghost.click();
  await expect(page.locator("#note-title")).toHaveValue("Note on p. 2");
  await expect(page.locator("#note-anchor")).toContainText("p. 2");
  // back to the book: the note is a card in the margin next to its line
  await page.click("#return-go");
  await expect(page.locator("[data-note-card]")).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/reader-margin-${info.project.name}.png` });
});

