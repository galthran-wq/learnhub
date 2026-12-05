// Split view (spec 12): two tabs side by side from a tab's menu, the divider, swapping, links into the other side,
// the layout remembered per project; and the docked tutor panel's width.
import { expect, test } from "@playwright/test";
import { newProject, paletteOpen, putFile, SCREENS, uploadBook, zoomOf } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  const q = encodeURIComponent("Write a function that prints a string n times");
  await putFile(project, "notes/recursion/plan.md", `---\ntitle: Study plan\n---\n\nStart with the exercise on [p. 3](lh://source/${source}?page=3&q=${q}).\n`, "text/markdown");
});

test("split view: a tab's menu opens it in split, divider, swap, links open in the other side, layout remembered", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await paletteOpen(page, "study", "Study plan");
  await expect(page.locator("#note-title")).toHaveValue("Study plan");
  // the book's tab menu (right-click): Open in split
  await page.locator('[data-tab-title="Recursion for testers"]').click({ button: "right" });
  await page.click('[data-tab-menu] [data-menu="split"]');
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  const p0 = page.locator('[data-pane="0"]');
  await expect(p0.locator("#note-title")).toHaveValue("Study plan");
  await expect(page.locator('[data-pane="1"] [data-reader]')).toBeVisible();

  // a link in the note opens in the other side (the book), not in place
  await p0.locator('a[href^="lh://source"]').click();
  await expect(page.locator('[data-pane="1"] [data-page-input]')).toHaveValue("3");
  await expect(page.locator('[data-pane="1"] [data-spot]').first()).toBeVisible();
  await expect(p0.locator("#note-title")).toHaveValue("Study plan");

  // drag the divider
  const w0 = (await p0.boundingBox())!.width;
  const d = (await page.locator("#pane-divider").boundingBox())!;
  await page.mouse.move(d.x + 1, d.y + 300);
  await page.mouse.down();
  await page.mouse.move(d.x + 200, d.y + 300, { steps: 5 });
  await page.mouse.up();
  const w1 = (await p0.boundingBox())!.width;
  expect(w1 - w0).toBeGreaterThan(150);
  await page.screenshot({ path: `${SCREENS}/split-${info.project.name}.png` });

  // swap: the book moves to the left
  await page.click('#pane-divider [data-swap]');
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "source");
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "note");

  // remembered per project
  await page.waitForTimeout(400);
  await page.goto(`/p/${project}`);
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "note");
  const w2 = (await page.locator('[data-pane="0"]').boundingBox())!.width; // the left side keeps the divider position
  expect(Math.abs(w2 - w1)).toBeLessThan(40);

  // close a side: back to one
  await page.click('#pane-divider [data-close-pane]');
  await expect(page.locator("[data-pane]")).toHaveCount(1);
});

test("tutor panel: drag its left edge to resize, clamped, remembered, double-click resets; the reader re-fits", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await page.evaluate(() => localStorage.removeItem("lh.chatWidth"));
  await page.reload();
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  const panel = page.locator("#tutor");
  const width = async () => Math.round((await panel.boundingBox())!.width);
  await expect.poll(width).toBe(380);
  const zoom0 = await zoomOf(page);

  // a visible handle on hover
  const handle = page.locator("#chat-resize");
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await expect(handle.locator("span")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  const drag = async (dx: number) => {
    const b = (await handle.boundingBox())!;
    const x = b.x + b.width / 2, y = b.y + 200;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y, { steps: 4 });
    await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
  };
  await drag(-200);
  await expect.poll(async () => Math.abs((await width()) - 580)).toBeLessThan(4);
  // max 60% of the window, min 320 px
  await drag(-2000);
  await expect.poll(width).toBe(Math.round(page.viewportSize()!.width * 0.6));
  // the reader (fit width, capped at a reading measure) reflows once the pane is narrower than that
  await expect.poll(() => zoomOf(page)).not.toBe(zoom0);
  await drag(3000);
  await expect.poll(width).toBe(320);
  await drag(-130);
  await expect.poll(async () => Math.abs((await width()) - 450)).toBeLessThan(4);
  // remembered
  await page.reload();
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await expect.poll(async () => Math.abs((await width()) - 450)).toBeLessThan(4);
  // double-click resets
  await handle.dblclick();
  await expect.poll(width).toBe(380);
  expect(await page.evaluate(() => localStorage.getItem("lh.chatWidth"))).toBe("380");
});
