// Notebooks in the iPad app (iPad size, touch, the shell mocked as in ipad.spec.ts): the notebook tab's editor takes
// taps, scrolls inside its frame, and a field in it counts as typing for the keyboard handling (lib/keyboard.ts).
import { expect, test, type Page } from "@playwright/test";
import { newProject, SCREENS } from "./env";
import { marimo, runNotebook, stopSessions, writeNotebook } from "./nbenv";

let project = "";
const LONG = marimo("Long", [
  { defs: ["mo"], code: "import marimo as mo" },
  ...Array.from({ length: 14 }, (_, i) => ({ refs: ["mo"], code: `import random as _r\nmo.md(f"cell ${i + 1} draw {_r.randint(100000, 999999)}")` })),
]);
test.beforeAll(async () => {
  project = await newProject();
  await writeNotebook(project, "long", LONG, "Long");
  await runNotebook(project, "long");
});
test.afterEach(async () => { await stopSessions(project); });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).lhHost = { host: "ipad", device: "ipad-nbtest", ink: true, version: 2 };
    (window as any).webkit = { messageHandlers: { lh: { postMessage: async (env: any) => ({ id: env.id, ok: true, result: { ok: true } }) } } };
  });
});
const emit = (page: Page, type: string, payload: unknown) => page.evaluate(([type, payload]) => (window as any).lhBridge.receive({ id: "", type, payload }), [type, payload] as const);
const frameOf = (page: Page) => page.frameLocator("[data-nb-frame]");

test("iPad: the notebook tab fills its side, takes taps, scrolls inside, and typing in it lifts the app over the keyboard", async ({ page }) => {
  await page.goto(`/p/${project}/notebooks/long`);
  const iframe = page.locator("[data-nb-frame]");
  await expect(iframe).toBeVisible();
  const first = frameOf(page).locator("text=/cell 1 draw \\d+/").first();
  await expect(first).toBeVisible({ timeout: 40_000 });
  // the editor fills the tab's side under the tab bar
  const box = (await iframe.boundingBox())!;
  const main = (await page.locator("#workspace main").boundingBox())!;
  expect(Math.abs(box.width - main.width)).toBeLessThan(2);
  expect(box.height).toBeGreaterThan(main.height - 60);
  await page.screenshot({ path: `${SCREENS}/notebook-ipad.png` });

  // the notebook scrolls inside its frame (the page itself does not move)
  const scrolled = await frameOf(page).locator("body").evaluate(async () => {
    const el = [...document.querySelectorAll<HTMLElement>("*")].find((e) => e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
    if (!el) return -1;
    el.scrollTop = 400;
    await new Promise((r) => setTimeout(r, 50));
    return el.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  expect(await page.evaluate(() => scrollY)).toBe(0);

  // a tap on marimo's run button runs the stale cells: fresh draws
  const before = await frameOf(page).locator("text=/cell 14 draw \\d+/").first().textContent();
  await frameOf(page).locator("[data-testid=run-button]:enabled").last().tap();
  await expect.poll(async () => frameOf(page).locator("text=/cell 14 draw \\d+/").first().textContent(), { timeout: 40_000 }).not.toBe(before);

  // a tap into a cell's code: the editor has the keyboard, so the app ends above the keyboard's strip
  await emit(page, "keyboard", { bottom: 320 });
  await frameOf(page).locator("[data-testid=cell-editor] .cm-content").first().tap();
  await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-nb-frame") ?? false)).toBe(true);
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--kb-full"))).toBe("320px");
  await emit(page, "keyboard", { bottom: 0 });
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--kb-full"))).toBe("0px");

  // the tab bar still works around it: Home and back
  await page.locator("[data-tab-home]").tap();
  await expect(page.locator(`#project-home [data-notebook="notebooks/long.py"]`)).toBeVisible();
  await page.locator(`[data-tab-title="Long"]`).tap();
  await expect(first).toBeVisible();
});
