// Book folders on Home: make one from + New, drag a book in, move one with its ⋯ menu, open the folder (newest
// first), move a book back out, rename and delete the folder. The folder is a field in source.json; files never move.
import { expect, test, type Page } from "@playwright/test";
import { api, newProject, SCREENS, uploadBook } from "./env";

let project = "";
let older = "";
let newer = "";
test.beforeAll(async () => {
  project = await newProject();
  older = (await uploadBook(project, [["Leçon 1: le passé composé", "avec être et avoir"]], "lecon-1.pdf")).id;
  await new Promise((r) => setTimeout(r, 1100)); // `added` has one-second resolution
  newer = (await uploadBook(project, [["Leçon 2: l'imparfait", "les terminaisons"]], "lecon-2.pdf")).id;
});

async function sourceFolder(id: string) {
  const a = await api();
  return (await (await a.get(`/api/p/${project}/sources/${id}`)).json()).folder as string | undefined;
}
async function more(page: Page, card: ReturnType<Page["locator"]>) {
  await card.hover();
  await card.locator("[data-more]").click();
}

test("book folders: create, drag in, move by menu, open newest first, move out, rename, delete", async ({ page }, info) => {
  await page.goto(`/p/${project}`);
  await expect(page.locator(`[data-source="${older}"]`)).toBeVisible();

  await page.click("#home-new");
  await page.click('[role=menu] [data-menu="new-book-folder"]');
  await page.fill("[data-dialog-input]", "French");
  await page.click("[data-dialog-ok]");
  const folder = page.locator('[data-book-folder="French"]');
  await expect(folder).toContainText("0 books");
  // an empty folder persists (sources/folders.json)
  await page.reload();
  await expect(folder).toContainText("0 books");

  // drag a book onto the folder
  await page.locator(`[data-source="${older}"]`).dragTo(folder.locator("button").first());
  await expect(folder).toContainText("1 book");
  await expect(page.locator(`[data-source="${older}"]`)).toHaveCount(0);
  await expect.poll(() => sourceFolder(older)).toBe("French");

  // the ⋯ menu: Move to folder → French
  await more(page, page.locator(`[data-source="${newer}"]`));
  await page.click('[role=menu] [data-menu="book-move-to-French"]');
  await expect(folder).toContainText("2 books");
  await expect.poll(() => sourceFolder(newer)).toBe("French");
  await page.screenshot({ path: `${SCREENS}/book-folders-${info.project.name}.png` });

  // open it: newest first
  await folder.locator("button").first().click();
  await expect(page.locator("[data-book-folder-title]")).toHaveText("French");
  await expect(page.locator("[data-source]")).toHaveCount(2);
  expect(await page.locator("[data-source]").evaluateAll((els) => els.map((e) => e.getAttribute("data-source")))).toEqual([newer, older]);
  await expect(page.locator("#upload-btn")).toContainText("PDF, in French");
  await page.screenshot({ path: `${SCREENS}/book-folder-open-${info.project.name}.png` });

  // back to the top level from the menu
  await more(page, page.locator(`[data-source="${older}"]`));
  await page.click('[role=menu] [data-menu="book-move-to-root"]');
  await expect(page.locator(`[data-source="${older}"]`)).toHaveCount(0);
  await expect.poll(() => sourceFolder(older)).toBeUndefined();
  await page.click("[data-book-crumb-up]");
  await expect(page.locator(`[data-source="${older}"]`)).toBeVisible();
  await expect(folder).toContainText("1 book");

  // rename; delete only when empty
  await more(page, folder);
  await page.click('[role=menu] [data-menu="rename"]');
  await page.fill("[data-dialog-input]", "Français");
  await page.click("[data-dialog-ok]");
  const renamed = page.locator('[data-book-folder="Français"]');
  await expect(renamed).toContainText("1 book");
  await expect.poll(() => sourceFolder(newer)).toBe("Français");
  await more(page, renamed);
  await expect(page.locator('[role=menu] [data-menu="delete"]')).toBeDisabled();
  await page.keyboard.press("Escape");
  await renamed.locator("button").first().click();
  await more(page, page.locator(`[data-source="${newer}"]`));
  await page.click('[role=menu] [data-menu="book-move-to-root"]');
  await expect(page.locator("[data-source]")).toHaveCount(0);
  await page.click("[data-book-crumb-up]");
  await expect(renamed).toContainText("0 books");
  await more(page, renamed);
  await page.click('[role=menu] [data-menu="delete"]');
  await expect(renamed).toHaveCount(0);
  await expect(page.locator("[data-source]")).toHaveCount(2);
});
