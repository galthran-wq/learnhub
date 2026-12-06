// The reader's page menu: a right-click on a page or its margin (New note here, Ask about this page, Bookmark,
// Highlight with a selection), and the ⌘K command "New note on this page".
import { expect, test, type Page } from "@playwright/test";
import { api, newProject, openView, paletteRun, selectText, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

/** Open the book on a page in single-page layout and wait for that page's text. */
async function openSingle(page: Page, n: number) {
  await page.goto(`/p/${project}/read/${source}?page=${n}`);
  await openView(page);
  await page.click("[data-view-menu] [data-layout=single]");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-reader]")).toHaveAttribute("data-spread", "single");
  await page.locator("[data-page-input]").fill(String(n));
  await page.locator("[data-page-input]").press("Enter");
  await page.waitForTimeout(800); // the re-layout settles
  const pg = page.locator(`.page[data-page="${n}"]`);
  await expect(pg.locator(".textLayer[data-ready='1']")).toBeVisible();
  return (await pg.boundingBox())!;
}

test("right-click on a page: bookmark, ask about this page, new note here; Esc, outside click and arrow keys", async ({ page }) => {
  const b = await openSingle(page, 2);
  const menu = page.locator("#page-menu");
  const at = { x: b.x + b.width / 2, y: b.y + b.height * 0.5 };

  // Esc closes; no Highlight without a selection; arrow keys move between the items
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.locator("[role=menuitem]")).toHaveText(["New note here", "Ask about this page", /Bookmark this page/]);
  await expect(menu.locator("[data-menu=highlight]")).toHaveCount(0);
  await expect(menu.locator("[data-menu=note-here]")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.locator("[data-menu=ask-page]")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(menu.locator("[data-menu=bookmark-page]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // an outside click closes
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu).toBeVisible();
  await page.mouse.click(b.x + 12, b.y + 12);
  await expect(menu).toHaveCount(0);

  // Bookmark this page, then Remove bookmark
  await page.mouse.click(at.x, at.y, { button: "right" });
  await menu.locator("[data-menu=bookmark-page]").click();
  await expect(page.locator("[data-ribbon='2']")).toBeVisible();
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(menu.locator("[data-menu=bookmark-page]")).toContainText("Remove bookmark");
  await menu.locator("[data-menu=bookmark-page]").click();
  await expect(page.locator("[data-ribbon='2']")).toHaveCount(0);

  // Ask about this page: the page's text goes to the quote tray, marked as the whole page
  await page.mouse.click(at.x, at.y, { button: "right" });
  await menu.locator("[data-menu=ask-page]").click();
  const card = page.locator("#quote-tray [data-quote-card]");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("The whole page: p. 2");
  await expect(card).toContainText("Every time a function gets called");
  await expect(page.locator("#quote-tray")).toContainText("Asking about this page");
  await expect(page.locator("#tutor-input")).toBeFocused();
  await page.click("#quote-tray [aria-label='Remove quote']");

  // the margin beside the page opens it too: New note here, anchored to the line clicked
  if (await page.locator("#tutor").isVisible()) await page.click(`#tutor [aria-label="Close tutor"]`);
  await page.waitForTimeout(500);
  const b2 = (await page.locator('.page[data-page="2"]').boundingBox())!;
  // the pointer there shows the margin's "+ New note" under it: a right-click on it is a right-click on the margin
  await page.mouse.move(b2.x + b2.width + 30, b2.y + b2.height * 0.17);
  await expect(page.locator("#margin-ghost")).toBeVisible();
  await page.mouse.click(b2.x + b2.width + 30, b2.y + b2.height * 0.17, { button: "right" });
  await expect(menu).toBeVisible();
  await menu.locator("[data-menu=note-here]").click();
  await expect(page.locator("#note-title")).toHaveValue("Note on p. 2");
  await expect(page.locator("#note-anchor")).toContainText("p. 2");
  await page.click("#return-go");
  await expect(page.locator("[data-note-card]")).toHaveCount(1);
});

test("right-click on a selection offers Highlight", async ({ page }) => {
  await openSingle(page, 2);
  await selectText(page, 2, "Python creates a frame");
  const r = await page.evaluate(() => { const b = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
  await page.mouse.click(r.x, r.y, { button: "right" });
  const menu = page.locator("#page-menu");
  await expect(menu.locator("[data-menu=highlight]")).toBeVisible();
  await expect(page.locator("#sel-menu")).toHaveCount(0); // the selection bar waits behind the menu
  await menu.locator("[data-menu=highlight]").click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.page[data-page="2"] [data-hl]').first()).toBeVisible();
  const a = await api();
  await expect.poll(async () => (await (await a.get(`/api/p/${project}/file/annotations/${source}.jsonl`)).text())).toContain("frame");
});

test("⌘K: New note on this page anchors a margin note near the top of the view", async ({ page }) => {
  await openSingle(page, 2);
  const a = await api();
  const notes = async () => ((await (await a.get(`/api/p/${project}/tree?prefix=notes/`)).json()) as { path: string }[]).map((e) => e.path);
  const before = await notes();
  await paletteRun(page, "New note on this page", "reader.note.here");
  await expect(page.locator("#note-title")).toHaveValue("Note on p. 2");
  await expect(page.locator("#note-anchor")).toContainText("p. 2");
  // anchored to the first line of text from the top of the view: the chapter heading
  let added = "";
  await expect.poll(async () => (added = (await notes()).find((p) => !before.includes(p)) ?? "")).not.toBe("");
  const text = await (await a.get(`/api/p/${project}/file/${added}`)).text();
  expect(text).toMatch(/quote: "?Chapter 2 Stacks/);
});
