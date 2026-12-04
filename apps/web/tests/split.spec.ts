// Split view: two panes, a view picker per pane, a draggable divider, swapping, links into the other pane,
// and the layout remembered per project.
import { expect, test } from "@playwright/test";
import { newProject, putFile, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  const q = encodeURIComponent("Write a function that prints a string n times");
  await putFile(project, "notes/recursion/plan.md", `---\ntitle: Study plan\n---\n\nStart with the exercise on [p. 3](lh://source/${source}?page=3&q=${q}).\n`, "text/markdown");
});

test("split view: picker, divider, swap, links open in the other pane, layout remembered", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.click("[data-split]");
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  // the second pane starts as a second view of the same book; pick the note in its view picker
  const p1 = page.locator('[data-pane="1"]');
  await p1.locator(".switcher").click();
  await page.locator("[data-switcher-menu] input").fill("study");
  await page.locator('[data-switcher-menu] [data-switch="Study plan"]').click();
  await expect(p1.locator("#note-title")).toHaveValue("Study plan");
  await expect(page.locator('[data-pane="0"] [data-reader]')).toBeVisible();

  // a link in the note opens in the other pane (the book), not in place
  await p1.locator('a[href^="lh://source"]').click();
  await expect(page.locator('[data-pane="0"] [data-page-input]')).toHaveValue("3");
  await expect(page.locator('[data-pane="0"] [data-spot]').first()).toBeVisible();
  await expect(p1.locator("#note-title")).toHaveValue("Study plan");

  // drag the divider
  const w0 = (await page.locator('[data-pane="0"]').boundingBox())!.width;
  const d = (await page.locator("#pane-divider").boundingBox())!;
  await page.mouse.move(d.x + 1, d.y + 300);
  await page.mouse.down();
  await page.mouse.move(d.x - 200, d.y + 300, { steps: 5 });
  await page.mouse.up();
  const w1 = (await page.locator('[data-pane="0"]').boundingBox())!.width;
  expect(w0 - w1).toBeGreaterThan(150);
  await page.screenshot({ path: `${SCREENS}/split-${info.project.name}.png` });

  // swap: the note moves to the left
  await page.click('[data-pane="0"] [data-swap]');
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "note");
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "source");

  // remembered per project
  await page.waitForTimeout(400);
  await page.goto(`/p/${project}`);
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "source");
  const w2 = (await page.locator('[data-pane="0"]').boundingBox())!.width; // the left pane keeps the divider position
  expect(Math.abs(w2 - w1)).toBeLessThan(40);

  // close a pane: back to one
  await page.click('[data-pane="0"] [data-close-pane]');
  await expect(page.locator("[data-pane]")).toHaveCount(1);
});
