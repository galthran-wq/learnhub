import { expect, test } from "@playwright/test";
import { makePdf, BOOK_PAGES, nextCode, PASSWORD, SCREENS } from "./env";

test.use({ storageState: { cookies: [], origins: [] } });

test("login with password and TOTP, create a project, upload a PDF", async ({ page }, info) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.fill("#password", PASSWORD);
  await page.fill("#totp", "000000");
  await page.click("button[type=submit]");
  await expect(page.getByRole("alert")).toContainText("Wrong password or code");
  await page.screenshot({ path: `${SCREENS}/login-${info.project.name}.png` });

  await page.fill("#totp", await nextCode());
  await page.click("button[type=submit]");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();

  await page.click("#new-project");
  const title = `Upload ${info.project.name} ${Date.now().toString(36)}`;
  await page.fill("#project-title", title);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.locator("#project-home")).toBeVisible();

  // upload a small generated PDF; it shows as processing, then ready (source_status over the live channel)
  await page.setInputFiles("#upload-input", { name: "recursion.pdf", mimeType: "application/pdf", buffer: makePdf(BOOK_PAGES, [["Chapter 1 Recursion", 1]]) });
  const card = page.locator("[data-source]").first();
  await expect(card).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
  await expect(card).toContainText("3 pages");
  await page.screenshot({ path: `${SCREENS}/home-${info.project.name}.png` });

  await card.click();
  await expect(page).toHaveURL(/\/read\//);
  await expect(page.locator('.page[data-page="1"] canvas[data-rendered]')).toBeVisible();
  await expect(page.locator(".textLayer[data-page='1']")).toContainText("legal for one function");
  await page.screenshot({ path: `${SCREENS}/reader-${info.project.name}.png` });
});
