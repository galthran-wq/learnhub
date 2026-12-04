// iPad-sized WebKit with touch (approximates the iPad WKWebView). Runs in the "webkit-ipad" project.
// Touch/pen input is synthetic PointerEvents (Playwright has no multi-touch API); taps use the real touchscreen.
import { expect, test, type Page } from "@playwright/test";
import { allowSyntheticPointers, ok, pointers, saveResult, shot, waitPage } from "./util";

test.beforeEach(async ({ page }) => { await allowSyntheticPointers(page); });

async function open(page: Page, map: string, view = "split") {
  const t0 = Date.now();
  await page.goto(`/?view=${view}&map=${map}&source=synthetic`);
  await page.waitForFunction(() => (window as any).lh?.map?.ready?.(), null, { timeout: 60_000 });
  const mapMs = Date.now() - t0;
  if (view !== "map") await page.waitForFunction(() => (window as any).lh?.reader?.ready?.());
  return mapMs;
}
const appState = (page: Page) => page.evaluate(() => { const s = (window as any).lh.map.api().getAppState(); return { zoom: s.zoom.value, scrollX: s.scrollX, scrollY: s.scrollY, penMode: s.penMode }; });
const center = (page: Page, id: string) => page.evaluate((id) => { const m = (window as any).lh.map; const [a, b, c, d] = m.bounds(id); return m.toClient((a + c) / 2, (b + d) / 2); }, id);
const nextFrames = (page: Page, n: number) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(() => r(null))); }, n);
const canvasBox = async (page: Page) => (await page.locator(".excalidraw canvas.interactive").boundingBox())!;

async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number, kind: "touch" | "pen", steps = 10, id = 1) {
  await pointers(page, "pointerdown", [{ id, ...from }], kind);
  for (let i = 1; i <= steps; i++) {
    await pointers(page, "pointermove", [{ id, x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }], kind);
    await nextFrames(page, 2);
  }
  await nextFrames(page, 4); // Excalidraw batches pointermove per animation frame: let the last move land before lifting
  await pointers(page, "pointerup", [{ id, x: from.x + dx, y: from.y + dy }], kind);
  await page.waitForTimeout(100);
}

test("iPad split view: load time, link badge tap opens the reader", async ({ page }, info) => {
  const mapMs = await open(page, "overview", "map");
  const t0 = Date.now();
  await page.goto("/?map=overview&source=synthetic");
  await page.waitForFunction(() => (window as any).lh?.map?.ready?.() && (window as any).lh?.reader?.ready?.(), null, { timeout: 60_000 });
  await waitPage(page, 1);
  const splitMs = Date.now() - t0;
  await page.locator(".link-badge[data-el='n_rot']").tap();
  await waitPage(page, 6);
  await expect(page.locator(".page[data-page='6'] .hl-focus")).toHaveCount(1);
  await shot(page, info, "ipad-split");
  saveResult(info, "ipad-load", { mapOnlyMs: mapMs, splitMs, viewport: page.viewportSize() });
});

test("touch: one-finger node drag, pinch zoom, two-finger pan", async ({ page }, info) => {
  await open(page, "overview", "map");
  const res: any = {};
  // drag a node with one finger (selection tool)
  const before = await page.evaluate(() => (window as any).lh.map.bounds("n_long"));
  const s0 = await appState(page);
  const c = await center(page, "n_long");
  await drag(page, { x: c.x - 30, y: c.y }, 90, 45, "touch");
  const after = await page.evaluate(() => (window as any).lh.map.bounds("n_long"));
  res.drag = { dx: (after[0] - before[0]) * s0.zoom, dy: (after[1] - before[1]) * s0.zoom };
  // pinch: two fingers apart from 80 px to 240 px
  const box = await canvasBox(page);
  // put the content top-left at zoom 1 so the gestures start on empty canvas
  await page.evaluate(() => (window as any).lh.map.api().updateScene({ appState: { zoom: { value: 1 }, scrollX: 40, scrollY: 40, selectedElementIds: {} } }));
  await nextFrames(page, 3);
  const cx = box.x + box.width * 0.75, cy = box.y + box.height * 0.75;
  const z0 = (await appState(page)).zoom;
  await pointers(page, "pointerdown", [{ id: 11, x: cx - 40, y: cy }], "touch");
  await pointers(page, "pointerdown", [{ id: 12, x: cx + 40, y: cy }], "touch");
  for (let i = 1; i <= 10; i++) {
    await pointers(page, "pointermove", [{ id: 11, x: cx - 40 - 8 * i, y: cy }, { id: 12, x: cx + 40 + 8 * i, y: cy }], "touch");
    await nextFrames(page, 2);
  }
  await nextFrames(page, 4);
  await pointers(page, "pointerup", [{ id: 11, x: cx - 120, y: cy }, { id: 12, x: cx + 120, y: cy }], "touch");
  const z1 = (await appState(page)).zoom;
  res.pinch = { z0, z1, ratio: z1 / z0 };
  // two-finger pan
  const p0 = await appState(page);
  await pointers(page, "pointerdown", [{ id: 21, x: cx - 40, y: cy }], "touch");
  await pointers(page, "pointerdown", [{ id: 22, x: cx + 40, y: cy }], "touch");
  for (let i = 1; i <= 10; i++) {
    await pointers(page, "pointermove", [{ id: 21, x: cx - 40 + 10 * i, y: cy + 6 * i }, { id: 22, x: cx + 40 + 10 * i, y: cy + 6 * i }], "touch");
    await nextFrames(page, 2);
  }
  await nextFrames(page, 4);
  await pointers(page, "pointerup", [{ id: 21, x: cx + 60, y: cy + 60 }, { id: 22, x: cx + 140, y: cy + 60 }], "touch");
  const p1 = await appState(page);
  res.pan = { dxPx: (p1.scrollX - p0.scrollX) * p1.zoom, dyPx: (p1.scrollY - p0.scrollY) * p1.zoom };
  await shot(page, info, "touch-after-gestures");
  saveResult(info, "touch", res);
  console.log(JSON.stringify(res));
  expect(Math.abs(res.drag.dx - 90)).toBeLessThan(3);
  expect(Math.abs(res.drag.dy - 45)).toBeLessThan(3);
  expect(res.pinch.ratio).toBeGreaterThan(2);
  expect(Math.abs(res.pan.dxPx - 100)).toBeLessThan(15);
  expect(Math.abs(res.pan.dyPx - 60)).toBeLessThan(15);
});

test("pen mode: the pen draws, a finger pans; text and math editing by touch", async ({ page }, info) => {
  await open(page, "overview", "map");
  const res: any = {};
  const fdCount = () => page.evaluate(() => (window as any).lh.map.api().getSceneElements().filter((e: any) => e.type === "freedraw").length);
  const fd0 = await fdCount();
  await page.evaluate(() => (window as any).lh.map.api().setActiveTool({ type: "freedraw" }));
  const box = await canvasBox(page);
  const start = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.8 };
  await drag(page, start, 160, -40, "pen", 20, 31);
  const s1 = await appState(page);
  const fd = (await fdCount()) - fd0; // new strokes (the map file persists across runs)
  res.pen = { freedraw: fd, penMode: s1.penMode };
  // finger in pen mode with the freedraw tool: pans, does not draw
  await drag(page, { x: box.x + box.width * 0.5, y: box.y + box.height * 0.5 }, -120, -50, "touch", 10, 32);
  const s2 = await appState(page);
  const fd2 = (await fdCount()) - fd0;
  res.fingerInPenMode = { freedraw: fd2, panPx: [(s2.scrollX - s1.scrollX) * s2.zoom, (s2.scrollY - s1.scrollY) * s2.zoom] };
  // text: text tool, tap, type (hardware keyboard on iPad)
  await page.evaluate(() => (window as any).lh.map.api().setActiveTool({ type: "text" }));
  const tp = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.85 };
  await pointers(page, "pointerdown", [{ id: 41, ...tp }], "pen");
  await pointers(page, "pointerup", [{ id: 41, ...tp }], "pen");
  await page.waitForTimeout(200);
  await page.keyboard.type("Typed on iPad");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  res.text = await page.evaluate(() => (window as any).lh.map.api().getSceneElements().some((e: any) => e.type === "text" && e.text === "Typed on iPad"));
  // long-press on the math image opens the TeX editor
  await page.evaluate(() => (window as any).lh.map.api().setActiveTool({ type: "selection" }));
  const m = await center(page, "m_euler");
  await pointers(page, "pointerdown", [{ id: 51, ...m }], "touch");
  await page.waitForTimeout(800);
  await pointers(page, "pointerup", [{ id: 51, ...m }], "touch");
  res.longPressEditor = await page.getByTestId("math-editor").isVisible();
  await shot(page, info, "pen-text-math");
  saveResult(info, "pen", res);
  console.log(JSON.stringify(res));
  expect(res.pen).toEqual({ freedraw: 1, penMode: true });
  expect(res.fingerInPenMode.freedraw).toBe(1);
  expect(Math.hypot(...res.fingerInPenMode.panPx as [number, number])).toBeGreaterThan(50);
  expect(res.text).toBe(true);
  expect(res.longPressEditor).toBe(true);
});
