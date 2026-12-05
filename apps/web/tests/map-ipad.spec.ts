// A map in the iPad app (decision 0023): the full workspace in the shell's WKWebView (window.lhHost with `ink: true`,
// the WKWebView user agent, the bridge). The Excalidraw board must fill its pane below the pane bar (in the old panel
// mode it was once 0 px tall), also after a note was open in the same pane.
import { expect, test } from "@playwright/test";
import { newProject, putFile, SCREENS } from "./env";

// WKWebView (no "Version/… Safari/…", unlike Safari)
test.use({ userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" });

let project = "";
test.beforeAll(async () => {
  project = await newProject();
  await putFile(project, "maps/board.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Board", elements: [{ type: "rectangle", id: "r1", x: 0, y: 0, width: 200, height: 60, label: { text: "countdown" } }] }), "application/json");
  await putFile(project, "notes/first.md", "---\ntitle: First\n---\n\nA note before the map.\n", "text/markdown");
});

test("iPad app: a map renders and fills its pane", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    (window as any).lhHost = { host: "ipad", device: "ipad-0000map", ink: true, version: 2 };
    (window as any).webkit = { messageHandlers: { lh: { postMessage: async (env: any) => ({ id: env.id, ok: true, result: { ok: true } }) } } };
  });
  const vh = page.viewportSize()!.height;
  const sizes = () => page.evaluate(() => {
    const host = document.querySelector("[data-map-canvas]")!.getBoundingClientRect();
    const canvas = document.querySelector("[data-map-canvas] canvas")!.getBoundingClientRect();
    return { host: host.height, canvas: canvas.height, width: canvas.width };
  });

  await page.goto(`/p/${project}/maps/board.excalidraw`);
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeAttached({ timeout: 30_000 });
  // the board fills the pane below the 48 px pane bar
  await expect.poll(async () => (await sizes()).host).toBeGreaterThan(vh - 100);
  expect((await sizes()).canvas).toBeGreaterThan(vh - 100);
  expect((await sizes()).width).toBeGreaterThan(600);
  await page.screenshot({ path: `${SCREENS}/map-ipad-app-${info.project.name}.png` });

  // a note first, then the map in the same pane
  await page.goto(`/p/${project}/notes/first.md`);
  await expect(page.locator("[data-note-editor]")).toContainText("A note before the map.");
  await page.evaluate((p) => { history.pushState(null, "", `/p/${p}/maps/board.excalidraw`); dispatchEvent(new PopStateEvent("popstate")); }, project);
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeAttached({ timeout: 30_000 });
  await expect.poll(async () => (await sizes()).host).toBeGreaterThan(vh - 100);
  expect(errors).toEqual([]);
});
