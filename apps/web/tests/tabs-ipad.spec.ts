// Tabs, the floating chat and full screen on an iPad-sized WebKit with touch (spec 12): the full-screen web app the
// iPad shows. Taps on the search icon and the tabs, a long press opens a tab's menu, the floating card follows a
// finger, full screen from the palette, touch-sized targets.
import { expect, test, type Page } from "@playwright/test";
import { newProject, putFile, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
const BOOK = "Recursion for testers";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  await putFile(project, "notes/plan.md", "---\ntitle: Study plan\n---\n\nRead chapter 1.\n", "text/markdown");
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
});

/** A finger on an element: pointer events of type touch (pointerdown on the element, moves and up on the window). */
async function finger(page: Page, sel: string, path: [number, number][], holdMs = 0) {
  await page.evaluate(async ({ sel, path, holdMs }) => {
    const el = document.querySelector(sel) as HTMLElement;
    const b = el.getBoundingClientRect();
    const x0 = b.left + Math.min(b.width / 2, 40), y0 = b.top + b.height / 2;
    const ev = (type: string, x: number, y: number) => new PointerEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, bubbles: true, cancelable: true });
    el.dispatchEvent(ev("pointerdown", x0, y0));
    if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
    for (const [dx, dy] of path) { el.dispatchEvent(ev("pointermove", x0 + dx, y0 + dy)); await new Promise((r) => setTimeout(r, 16)); }
    const [dx, dy] = path[path.length - 1] ?? [0, 0];
    el.dispatchEvent(ev("pointerup", x0 + dx, y0 + dy));
  }, { sel, path, holdMs });
}

test("iPad: tap to open and switch tabs, long-press menu, touch-sized bar, floating chat follows a finger, full screen", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  // touch sizing from the coarse pointer, without ?host=ipad
  expect(Math.round((await page.locator("#palette-btn").boundingBox())!.height)).toBeGreaterThanOrEqual(40);

  await page.locator("#palette-btn").tap();
  await page.locator("[data-palette] input").fill("study");
  await page.locator('[data-palette] [data-switch="Study plan"]').tap();
  await expect(page.locator("#note-title")).toHaveValue("Study plan");
  await page.locator(`[data-tab-title="${BOOK}"]`).tap();
  await expect(page.locator(`[data-tab-title="${BOOK}"]`)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-page-input]")).toBeVisible();

  // a long press opens the tab's menu: open the note in split
  await finger(page, '[data-tab-title="Study plan"]', [], 700);
  await expect(page.locator("[data-tab-menu]")).toBeVisible();
  await page.locator('[data-tab-menu] [data-menu="split"]').tap();
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "note");
  // the split's controls are on the divider: a tap on it shows them
  await page.locator("#pane-divider").tap();
  await expect(page.locator("#pane-divider")).toHaveAttribute("data-handle", "");
  await page.screenshot({ path: `${SCREENS}/tabs-ipad-${info.project.name}.png` });
  await page.locator("#pane-divider [data-close-pane]").tap();
  await expect(page.locator("[data-pane]")).toHaveCount(1);

  // the floating chat: from the palette, then dragged with a finger
  await page.locator("#palette-btn").tap();
  await page.locator("[data-palette] input").fill("float");
  await page.locator('[data-palette] [data-command="tutor.dock"]').tap();
  const card = page.locator("#tutor");
  await expect(card).toHaveAttribute("data-chat-mode", "floating");
  const b0 = (await card.boundingBox())!;
  await finger(page, "[data-chat-header]", [[-40, 10], [-200, 60], [-300, 100]]);
  const b1 = (await card.boundingBox())!;
  expect(Math.abs(b1.x - (b0.x - 300))).toBeLessThan(4);
  expect(Math.abs(b1.y - (b0.y + 100))).toBeLessThan(4);
  await finger(page, '[data-resize="se"]', [[20, 20], [60, 80]]);
  const b2 = (await card.boundingBox())!;
  expect(Math.abs(b2.width - (b1.width + 60))).toBeLessThan(4);
  await page.locator("#chat-min").tap();
  await expect(page.locator("#chat-pill")).toBeVisible();
  await page.locator("#chat-pill").tap();
  await expect(card).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/chat-floating-ipad-${info.project.name}.png` });

  // full screen from the palette; a tap shows the exit control
  await page.locator("#palette-btn").tap();
  await page.locator("[data-palette] input").fill("full");
  await page.locator('[data-palette] [data-command="view.fullscreen"]').tap();
  await expect(page.locator("#tabbar")).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await page.locator(`[data-pane="0"]`).tap({ position: { x: 30, y: 400 } });
  await expect(page.locator("[data-fs-controls]")).toHaveAttribute("data-shown", "");
  await page.locator("#fs-exit").tap();
  await expect(page.locator("#tabbar")).toBeVisible();
});
