// Full screen (spec 12): F (or the palette) hides the tab bar, the toolbars and the docked chat; a small control
// fades in to open the tutor (floating) or leave; Esc leaves. F in a text field types an F.
import { expect, test } from "@playwright/test";
import { newProject, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
});

test("full screen: F hides the chrome, the control opens the floating tutor, Esc leaves", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await expect(page.locator("#tutor")).toHaveAttribute("data-chat-mode", "docked");

  // F in a text field types
  await page.click("#tutor-input");
  await page.keyboard.press("f");
  await expect(page.locator("#tutor-input")).toHaveValue("f");
  await page.fill("#tutor-input", "");
  await page.locator("[data-viewer]").click({ position: { x: 20, y: 300 } });

  await page.keyboard.press("f");
  await expect(page.locator("#workspace")).toHaveAttribute("data-fullscreen", "");
  await expect(page.locator("#tabbar")).toHaveCount(0);
  await expect(page.locator("[data-pane-bar]")).toHaveCount(0);
  await expect(page.locator("#tutor")).toHaveCount(0);
  // the content is edge to edge
  const v = (await page.locator("[data-viewer]").boundingBox())!;
  expect(v.y).toBeLessThan(2);
  expect(v.width).toBeGreaterThan(1430);
  await page.mouse.move(700, 400);
  await page.mouse.move(720, 420);
  await expect(page.locator("[data-fs-controls]")).toHaveAttribute("data-shown", "");
  await page.screenshot({ path: `${SCREENS}/fullscreen-${info.project.name}.png` });

  // the tutor opens floating, also with ⌘J
  await page.click("#fs-chat");
  await expect(page.locator("#tutor")).toHaveAttribute("data-chat-mode", "floating");
  await expect(page.locator("#chat-dock")).toHaveCount(0); // no docking in full screen
  await page.click('#tutor [aria-label="Close tutor"]');
  await expect(page.locator("#tutor")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.locator("#tutor")).toHaveAttribute("data-chat-mode", "floating");
  await page.screenshot({ path: `${SCREENS}/fullscreen-chat-${info.project.name}.png` });
  await page.locator("[data-viewer]").click({ position: { x: 20, y: 300 } });

  // Esc leaves: the chrome and the docked chat are back
  await page.keyboard.press("Escape");
  await expect(page.locator("#workspace")).not.toHaveAttribute("data-fullscreen", "");
  await expect(page.locator("#tabbar")).toBeVisible();
  await expect(page.locator("[data-reader-chrome]")).toHaveCount(1);
  await expect(page.locator("#tutor")).toHaveAttribute("data-chat-mode", "docked");

  // the palette command and the exit control
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[data-palette] input").fill("full screen");
  await page.locator('[data-palette] [data-command="view.fullscreen"]').click();
  await expect(page.locator("#workspace")).toHaveAttribute("data-fullscreen", "");
  await page.mouse.move(600, 300);
  await page.mouse.move(620, 320);
  await page.click("#fs-exit");
  await expect(page.locator("#tabbar")).toBeVisible();
});
