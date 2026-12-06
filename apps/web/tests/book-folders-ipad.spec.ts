// Book folders on an iPad-sized WebKit with touch: a book goes into a new folder from its ⋯ menu ("New folder…"),
// the folder opens with a tap, and the book goes back to the top level. Touch-sized ⋯ buttons and menu items.
import { expect, test } from "@playwright/test";
import { api, newProject, SCREENS, uploadBook } from "./env";

let project = "";
let book = "";
test.beforeAll(async () => {
  project = await newProject();
  book = (await uploadBook(project, [["Leçon 3: le futur proche", "aller + infinitif"]], "lecon-3.pdf")).id;
});

test("iPad: move a book into a new folder from its ⋯ menu, open it with a tap, move it back out", async ({ page }, info) => {
  await page.goto(`/p/${project}`);
  const card = page.locator(`[data-source="${book}"]`);
  await expect(card).toBeVisible();
  const moreBtn = card.locator("[data-more]");
  expect(Math.round((await moreBtn.boundingBox())!.height)).toBeGreaterThanOrEqual(44);

  await moreBtn.tap();
  const item = page.locator('[role=menu] [data-menu="book-move-to-new"]');
  expect(Math.round((await item.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  await item.tap();
  await page.fill("[data-dialog-input]", "French");
  await page.locator("[data-dialog-ok]").tap();
  const folder = page.locator('[data-book-folder="French"]');
  await expect(folder).toContainText("1 book");
  await expect(card).toHaveCount(0);
  const a = await api();
  await expect.poll(async () => (await (await a.get(`/api/p/${project}/sources/${book}`)).json()).folder).toBe("French");
  await page.screenshot({ path: `${SCREENS}/book-folders-${info.project.name}.png` });

  await folder.locator("button").first().tap();
  await expect(page.locator("[data-book-folder-title]")).toHaveText("French");
  await expect(card).toBeVisible();
  expect(Math.round((await page.locator("[data-book-crumb-up]").boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  await card.locator("[data-more]").tap();
  await page.locator('[role=menu] [data-menu="book-move-to-root"]').tap();
  await expect(card).toHaveCount(0);
  await page.locator("[data-book-crumb-up]").tap();
  await expect(card).toBeVisible();
  await expect(folder).toContainText("0 books");
  const folderMore = folder.locator("[data-more]");
  expect(Math.round((await folderMore.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
});
