// The floating chat (spec 12): docked ↔ floating, drag by the header, resize from edges and corners, kept inside the
// window, minimise to a pill, out of the way of the tutor's marks, remembered per device.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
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

async function fakeTutor(page: Page) {
  const replies = new Map<string, any>();
  let route: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.id?.startsWith("fake_") && m.ok !== undefined) { replies.set(m.id, m); return; }
      server.send(raw);
    });
  });
  let n = 0;
  return async (type: string, payload: unknown) => {
    const id = `fake_${++n}`;
    await expect.poll(() => !!route).toBe(true);
    route!.send(JSON.stringify({ id, type, payload }));
    await expect.poll(() => replies.has(id), { timeout: 15_000 }).toBe(true);
    return replies.get(id);
  };
}

const card = (page: Page) => page.locator("#tutor");
const rect = async (page: Page) => { const b = (await card(page).boundingBox())!; return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
async function drag(page: Page, sel: string, dx: number, dy: number) {
  const b = (await page.locator(sel).boundingBox())!;
  const x = b.x + Math.min(b.width / 2, 120), y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}
const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.w && a.y < b.y + b.height && b.y < a.y + a.h;

test("floating chat: toggle, drag, resize, clamp, minimise, remembered; everything in the chat still works", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-chat-mode", "docked");
  await page.click("#chat-dock");
  await expect(card(page)).toHaveAttribute("data-chat-mode", "floating");
  await expect(card(page)).toHaveCSS("position", "fixed");
  const r0 = await rect(page);

  // drag by the header (not by its buttons)
  await drag(page, "[data-chat-header]", -500, 120);
  const r1 = await rect(page);
  expect(Math.abs(r1.x - (r0.x - 500))).toBeLessThan(4);
  expect(Math.abs(r1.y - (r0.y + 120))).toBeLessThan(4);
  // resize from the bottom-right corner and from the left edge
  await drag(page, '[data-resize="se"]', 80, 60);
  const r2 = await rect(page);
  expect(Math.abs(r2.w - (r1.w + 80))).toBeLessThan(4);
  expect(Math.abs(r2.h - (r1.h + 60))).toBeLessThan(4);
  await drag(page, '[data-resize="w"]', -50, 0);
  const r3 = await rect(page);
  expect(Math.abs(r3.w - (r2.w + 50))).toBeLessThan(4);
  expect(Math.abs(r3.x - (r2.x - 50))).toBeLessThan(4);
  // not below the minimum size, and never out of the window
  await drag(page, '[data-resize="se"]', -2000, -2000);
  expect((await rect(page)).w).toBe(300);
  await drag(page, "[data-chat-header]", -3000, -3000);
  let r = await rect(page);
  expect(r.x).toBeGreaterThanOrEqual(8);
  expect(r.y).toBeGreaterThanOrEqual(8);
  await drag(page, "[data-chat-header]", 5000, 5000);
  r = await rect(page);
  const vp = page.viewportSize()!;
  expect(r.x + r.w).toBeLessThanOrEqual(vp.width - 7);
  expect(r.y + r.h).toBeLessThanOrEqual(vp.height - 7);
  await drag(page, "[data-chat-header]", -400, -300);
  await drag(page, '[data-resize="se"]', 120, 200);
  const kept = await rect(page);
  // the reader takes the full width while the chat floats
  const viewer = (await page.locator("[data-viewer]").boundingBox())!;
  expect(viewer.width).toBeGreaterThan(vp.width - 40);

  // the chat works as before: chat list and back, the composer
  await page.click("#chat-history");
  await expect(page.locator("#chat-list")).toBeVisible();
  await page.click('[aria-label="Back to the chat"]');
  await page.fill("#tutor-input", "hello");
  await expect(page.locator("#chat-send")).toBeVisible();
  await page.fill("#tutor-input", "");
  await page.screenshot({ path: `${SCREENS}/chat-floating-${info.project.name}.png` });

  // minimise to a pill and back
  await page.click("#chat-min");
  await expect(card(page)).toBeHidden();
  await expect(page.locator("#chat-pill")).toBeVisible();
  await page.click("#chat-pill");
  await expect(card(page)).toBeVisible();
  expect(await rect(page)).toEqual(kept);

  // remembered per device
  await page.waitForTimeout(300);
  await page.reload();
  await expect(card(page)).toHaveAttribute("data-chat-mode", "floating");
  expect(await rect(page)).toEqual(kept);
  // a small window keeps it inside
  await page.setViewportSize({ width: 900, height: 600 });
  r = await rect(page);
  expect(r.x + r.w).toBeLessThanOrEqual(900 - 7);
  expect(r.y + r.h).toBeLessThanOrEqual(600 - 7);
  await page.setViewportSize(vp);

  // Alt+J docks it again
  await page.keyboard.press("Alt+KeyJ");
  await expect(card(page)).toHaveAttribute("data-chat-mode", "docked");
  await expect(card(page)).not.toHaveCSS("position", "fixed");
});

test("floating chat moves out of the way of the tutor's highlight; a drag is remembered, the move is not", async ({ page }, info) => {
  const call = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.click("#chat-dock");
  await expect(card(page)).toHaveAttribute("data-chat-mode", "floating");

  // where the passage is: let the tutor show it once
  const quote = "It is legal for one function to call another";
  await call("navigate", { source, page: 1, quote });
  const spot = page.locator("[data-spot]").first();
  await expect(spot).toBeVisible();
  await page.waitForTimeout(1500); // the card was not over it
  const s = (await spot.boundingBox())!;
  // put the card over it (by its header)
  const c = await rect(page);
  await drag(page, "[data-chat-header]", s.x + 40 - (c.x + Math.min(c.w / 2, 120)), s.y - 20 - (c.y + 24));
  const covering = await rect(page);
  expect(overlap(covering, s)).toBe(true);

  // the tutor highlights it: the card slides off the passage
  const res = await call("highlight", { source, page: 1, quote });
  expect(res.result.ok).toBe(true);
  const hl = page.locator(`[data-hl="${res.result.annotation_id}"]`).first();
  await expect(hl).toBeVisible();
  await expect.poll(async () => overlap(await rect(page), (await hl.boundingBox())!), { timeout: 5000 }).toBe(false);
  const moved = await rect(page);
  expect(moved.w).toBe(covering.w);
  await page.screenshot({ path: `${SCREENS}/chat-floating-avoid-${info.project.name}.png` });

  // the drag was remembered, the move out of the way was not
  await page.waitForTimeout(300);
  await page.reload();
  await expect(card(page)).toHaveAttribute("data-chat-mode", "floating");
  expect(await rect(page)).toEqual(covering);
});
