// ui-v4: the focus reader's controls and keys, smooth zoom, Home with ⋯ menus (rename, delete with undo), the
// project menu, not-found states, chat rename/delete, and linking a map box by dropping a passage on it.
import { expect, test } from "@playwright/test";
import { getFile, newProject, putFile, SCREENS, selectText, showChrome, uploadBook, zoomOf } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject("Ui four");
  source = (await uploadBook(project)).id;
  await putFile(project, "notes/keep.md", "---\ntitle: Keep me\n---\n\nA note to rename.\n", "text/markdown");
  await putFile(project, "notes/gone.md", "---\ntitle: Delete me\n---\n\nA note to delete.\n", "text/markdown");
  await putFile(project, "maps/drop.excalidraw", `{"appState":{"viewBackgroundColor":"#ffffff"},"lh":{"title":"Drop map","v":1},"source":"learnhub","type":"excalidraw","version":2,\n "elements": [\n\n ]}\n`, "application/json");
});

test("focus reader: no toolbar until the top edge, keys G and V, the ? overlay", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  const chrome = page.locator("[data-reader-chrome]");
  await expect(chrome).not.toHaveAttribute("data-on", "");
  await expect(page.locator("[data-pane-bar]")).toHaveCount(0);
  await showChrome(page);
  await expect(chrome).toHaveAttribute("data-on", "");
  await expect(chrome.locator("[data-tutor-btn]")).toBeVisible();
  await expect(chrome.locator("[data-pencil-slot]")).toHaveCount(1); // the iPad's Pencil strip goes here
  await page.screenshot({ path: `${SCREENS}/v4-reader-controls-${info.project.name}.png` });
  // away from the top it hides again
  await page.mouse.move(600, 600);
  await expect(chrome).not.toHaveAttribute("data-on", "", { timeout: 6000 });
  // G: the page field, with focus
  await page.locator("[data-viewer]").click({ position: { x: 10, y: 300 } });
  await page.keyboard.press("g");
  await expect(page.locator("[data-page-input]")).toBeFocused();
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-page-input]")).toHaveValue("3");
  // ← Back in the capsule returns to page 1
  await showChrome(page);
  await page.click("[data-back-btn]");
  await expect(page.locator("[data-page-input]")).toHaveValue("1");
  // V: the View menu
  await page.locator("[data-viewer]").click({ position: { x: 10, y: 300 } });
  await page.keyboard.press("v");
  await expect(page.locator("[data-view-menu]")).toBeVisible();
  await page.keyboard.press("Escape");
  // ?: every hotkey
  await page.keyboard.press("?");
  await expect(page.locator("[data-shortcuts]")).toBeVisible();
  await expect(page.locator("[data-shortcuts]")).toContainText("Go to page");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-shortcuts]")).toHaveCount(0);
});

test("smooth zoom: Ctrl+wheel scales with a transform, then commits once, keeping the point under the pointer", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  const z0 = await zoomOf(page);
  const pg = (await page.locator('.page[data-page="1"]').boundingBox())!;
  const x = pg.x + pg.width * 0.3, y = pg.y + pg.height * 0.4;
  const rel = (b: { x: number; y: number; width: number; height: number }) => ({ fx: (x - b.x) / b.width, fy: (y - b.y) / b.height });
  const before = rel(pg);
  await page.mouse.move(x, y);
  // one gesture: Ctrl+wheel steps a frame apart, as a trackpad pinch sends them. (Playwright's own wheel steps came
  // more than 150 ms apart on the WebKit runner, so each committed on its own, and a page centred at fit can't keep
  // its point under the pointer through a commit that would need a negative scrollLeft.)
  const during = await page.evaluate(async ([x, y]) => {
    const el = document.elementFromPoint(x, y)!;
    for (let i = 0; i < 4; i++) {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 16));
    }
    return document.querySelector("[data-page-layer]")!.getAttribute("style") ?? "";
  }, [x, y] as const);
  // during the gesture: only a transform on the page layer
  expect(during).toMatch(/scale\(/);
  // committed: no transform, a larger zoom, the same point of the page under the pointer
  await expect.poll(() => zoomOf(page)).toBeGreaterThan(z0 + 5);
  await expect(page.locator("[data-page-layer]")).not.toHaveAttribute("style", /scale\(/);
  const after = rel((await page.locator('.page[data-page="1"]').boundingBox())!);
  expect(Math.abs(after.fx - before.fx)).toBeLessThan(0.02);
  expect(Math.abs(after.fy - before.fy)).toBeLessThan(0.02);
});

test("selection menu and highlight box are one compact row; delete has an undo", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await selectText(page, 1, "it is also legal for a function to call itself");
  const menu = page.locator("#sel-menu");
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())!.height).toBeLessThanOrEqual(34);
  await menu.locator("[data-sel-color=green]").click();
  await expect(page.locator("[data-hl]").first()).toBeVisible();
  await page.locator("[data-hl]").first().click({ force: true });
  const box = page.locator("#note-box");
  await expect(box).toBeVisible();
  expect((await box.boundingBox())!.height).toBeLessThanOrEqual(34);
  await page.click("#delete-highlight");
  await expect(page.locator("[data-hl]")).toHaveCount(0);
  await page.click("[data-toast-action]");
  await expect(page.locator("[data-hl]")).toHaveCount(1);
});

test("home: project menu, rename a note, delete one and undo", async ({ page }, info) => {
  await page.goto(`/p/${project}`);
  await expect(page.locator("#project-menu")).toContainText("Ui four");
  await page.click("#project-menu");
  for (const id of ["all-projects", "settings", "logout", "rename-project"]) await expect(page.locator(`[role=menu] [data-menu="${id}"]`)).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/v4-project-menu-${info.project.name}.png` });
  await page.keyboard.press("Escape");

  const keep = page.locator('[data-open-note="notes/keep.md"]');
  await keep.hover();
  await keep.locator("[data-more]").click();
  await page.click('[role=menu] [data-menu="rename"]');
  await page.fill("[data-dialog-input]", "Kept and renamed");
  await page.click("[data-dialog-ok]");
  await expect(keep).toContainText("Kept and renamed");
  expect(await getFile(project, "notes/keep.md")).toContain("title: Kept and renamed");

  const gone = page.locator('[data-open-note="notes/gone.md"]');
  await gone.hover();
  await gone.locator("[data-more]").click();
  await page.click('[role=menu] [data-menu="delete"]');
  await expect(gone).toHaveCount(0);
  expect(await getFile(project, "notes/gone.md")).toBeNull();
  await page.click("[data-toast-action]");
  await expect(gone).toBeVisible();
  await expect.poll(() => getFile(project, "notes/gone.md")).toContain("Delete me");
});

test("not-found states: a project and a note that aren't there", async ({ page }) => {
  await page.goto("/p/no-such-project-here");
  await expect(page.locator("[data-not-found]")).toContainText("No project called");
  await page.click("[data-all-projects]");
  await expect(page.locator("#new-project")).toBeVisible();
  await page.goto(`/p/${project}/notes/does-not-exist`);
  await expect(page.locator("[data-not-found]")).toContainText("This note isn't here");
  await page.click("[data-gone-home]");
  await expect(page.locator("#project-home")).toBeVisible();
});

test("map: dropping a passage from the book makes a box linked to it", async ({ page }) => {
  await page.goto(`/p/${project}/maps/drop`);
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-map-hint]")).toBeVisible();
  await expect(page.locator("[data-link-btn]")).toHaveCount(0); // no link tool
  const c = (await page.locator("[data-map-canvas]").boundingBox())!;
  await page.evaluate(({ x, y, source }) => {
    const host = document.querySelector("[data-map-canvas]")!;
    const dt = new DataTransfer();
    dt.setData("application/x-lh-passage", JSON.stringify({ source, page: 2, quote: "The bottom of the stack, where n=0, is called the base case." }));
    for (const type of ["dragenter", "dragover", "drop"]) host.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
  }, { x: c.x + c.width / 2, y: c.y + c.height / 2, source });
  await expect(page.locator("[data-badge]")).toHaveText("p. 2");
  await expect.poll(async () => await getFile(project, "maps/drop.excalidraw"), { timeout: 10_000 }).toContain(`lh://source/${source}?page=2`);
});
