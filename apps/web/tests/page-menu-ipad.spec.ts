// The page menu and the margin's "+ New note" on the iPad (iPad-sized WebKit with touch): a trackpad pointer (a
// mouse here) gets the ghost and the right-click menu (WebKit's two-finger click), a finger does not.
import { expect, test, type Page } from "@playwright/test";
import { newProject, openView, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

/** Single page, zoomed out until the margin beside it has room for note cards (the ghost lives there). */
async function openWithMargin(page: Page) {
  await page.goto(`/p/${project}/read/${source}?page=2`);
  await expect(page.locator(".textLayer[data-page='2'][data-ready='1']")).toBeVisible();
  if (await page.locator("#tutor").isVisible()) await page.click(`#tutor [aria-label="Close tutor"]`);
  await openView(page);
  await page.click("[data-view-menu] [data-layout=single]");
  for (let i = 0; i < 3; i++) { await page.click("[data-view-menu] [data-zoom-out]"); await page.waitForTimeout(350); }
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-reader]")).toHaveAttribute("data-spread", "single");
  await page.locator("[data-page-input]").fill("2");
  await page.locator("[data-page-input]").press("Enter");
  await page.waitForTimeout(800);
  const pg = page.locator('.page[data-page="2"]');
  await expect(pg.locator(".textLayer[data-ready='1']")).toBeVisible();
  return (await pg.boundingBox())!;
}

test("iPad: the trackpad pointer shows the margin's New note, a finger does not", async ({ page }) => {
  const b = await openWithMargin(page);
  const ghost = page.locator("#margin-ghost");
  // a finger tap in the margin: no ghost
  await page.touchscreen.tap(b.x + b.width + 60, b.y + b.height * 0.17);
  await page.waitForTimeout(300);
  await expect(ghost).toHaveCount(0);
  // the pointer hovering there: the ghost, and a click makes the note
  await page.mouse.move(b.x + b.width + 70, b.y + b.height * 0.2);
  await page.mouse.move(b.x + b.width + 60, b.y + b.height * 0.17);
  await expect(ghost).toBeVisible();
  await ghost.click();
  await expect(page.locator("#note-title")).toHaveValue("Note on p. 2");
});

test("iPad: a two-finger click opens the page menu with touch-sized items; a tap does not", async ({ page }) => {
  const b = await openWithMargin(page);
  const menu = page.locator("#page-menu");
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height * 0.5);
  await page.waitForTimeout(300);
  await expect(menu).toHaveCount(0);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.5, { button: "right" });
  await expect(menu).toBeVisible();
  const item = (await menu.locator("[data-menu=bookmark-page]").boundingBox())!;
  expect(item.height).toBeGreaterThanOrEqual(44);
  await menu.locator("[data-menu=bookmark-page]").click();
  await expect(page.locator("[data-ribbon='2']")).toBeVisible();
  await page.keyboard.press("Escape");
});
