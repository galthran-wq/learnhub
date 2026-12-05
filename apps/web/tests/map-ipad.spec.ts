// A map in an iPad pane panel, configured as the shell configures it (WebPanelController): `?host=ipad`, the
// injected window.lhHost with `noteInk: true` (every pane panel says so), the mobile-content-mode WKWebView user
// agent, and the bridge. The Excalidraw board must fill the panel below the toolbar (it used to be 0 px tall).
import { expect, test } from "@playwright/test";
import { newProject, putFile, SCREENS } from "./env";

// WKWebView in mobile content mode (no "Version/… Safari/…", unlike Safari)
test.use({ userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" });

let project = "";
test.beforeAll(async () => {
  project = await newProject();
  await putFile(project, "maps/board.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Board", elements: [{ type: "rectangle", id: "r1", x: 0, y: 0, width: 200, height: 60, label: { text: "countdown" } }] }), "application/json");
  await putFile(project, "notes/first.md", "---\ntitle: First\n---\n\nA note before the map.\n", "text/markdown");
});

for (const noteInk of [true, false]) test(`iPad panel map renders (noteInk: ${noteInk})`, async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((noteInk) => {
    (window as any).lhHost = { host: "ipad", device: "ipad-0000map", project: "", noteInk };
    (window as any).webkit = { messageHandlers: { lh: { postMessage: async (env: any) => ({ id: env.id, ok: true, result: { ok: true } }) } } };
  }, noteInk);
  const vh = page.viewportSize()!.height;
  const sizes = () => page.evaluate(() => {
    const host = document.querySelector("[data-map-canvas]")!.getBoundingClientRect();
    const canvas = document.querySelector("[data-map-canvas] canvas")!.getBoundingClientRect();
    return { host: host.height, canvas: canvas.height, width: canvas.width };
  });

  await page.goto(`/p/${project}/maps/board.excalidraw?host=ipad`);
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeAttached({ timeout: 30_000 });
  // the board fills the panel below the 48 px toolbar
  await expect.poll(async () => (await sizes()).host).toBeGreaterThan(vh - 100);
  expect((await sizes()).canvas).toBeGreaterThan(vh - 100);
  expect((await sizes()).width).toBeGreaterThan(600);
  await page.screenshot({ path: `${SCREENS}/map-ipad-panel-${noteInk ? "ink" : "plain"}-${info.project.name}.png` });

  // a note first (ink-host layout in noteInk panels), then the map in the same panel
  await page.goto(`/p/${project}/notes/first.md?host=ipad`);
  await expect(page.locator("[data-note-editor]")).toContainText("A note before the map.");
  await page.evaluate((p) => { history.pushState(null, "", `/p/${p}/maps/board.excalidraw?host=ipad`); dispatchEvent(new PopStateEvent("popstate")); }, project);
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator("html")).not.toHaveClass(/note-ink-host/);
  await expect.poll(async () => (await sizes()).host).toBeGreaterThan(vh - 100);
  expect(errors).toEqual([]);
});
