// iPad panel mode (`?host=ipad`, contract §iPad bridge) at iPad size with touch: the shell is mocked by an init
// script (window.lhHost + window.webkit.messageHandlers.lh); the tutor by a routed WebSocket.
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { newProject, putFile, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  await putFile(project, "notes/ipad-note.md", "---\ntitle: On the iPad\n---\n\nFirst line.\n", "text/markdown");
});

const DEVICE = "ipad-0000test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript((device) => {
    (window as any).lhHost = { host: "ipad", device, project: "" };
    const log: any[] = [];
    (window as any).__bridge = log;
    (window as any).webkit = { messageHandlers: { lh: { postMessage: async (env: any) => {
      log.push(env);
      if (env.type === "get_view_state") return { id: env.id, ok: true, result: { source: "book", page: 2, visible_pages: [2] } };
      if (env.type === "highlight") return { id: env.id, ok: true, result: { ok: true, annotation_id: "ann_native" } };
      return { id: env.id, ok: true, result: { ok: true } };
    } } } };
  }, DEVICE);
});

test("iPad panels: chat over the bridge, client tools forwarded, notes, no pdf.js reader", async ({ page }, info) => {
  const sent: any[] = [];
  const replies = new Map<string, any>();
  let route: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "hello" || m.type === "chat_send") sent.push(m);
      if (m.type === "chat_send") { ws.send(JSON.stringify({ id: m.id, ok: true, result: { chat_id: "c1", turn_id: `t${sent.length}` } })); return; }
      if (m.id?.startsWith("fake_") && m.ok !== undefined) { replies.set(m.id, m); return; }
      server.send(raw);
    });
  });
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) => r.fulfill({ json: [] }));
  const emit = (type: string, payload: unknown) => route!.send(JSON.stringify({ id: "", type, payload }));
  const bridge = () => page.evaluate(() => (window as any).__bridge as any[]);

  await page.goto(`/p/${project}/chat?host=ipad`);
  await expect(page.locator("[data-chat-panel]")).toBeVisible();
  await expect(page.locator(".page")).toHaveCount(0);
  await expect.poll(() => sent.find((m) => m.type === "hello")?.payload).toMatchObject({ device: DEVICE, kind: "ipad-panel" });

  // the native reader asks the tutor about a selection: quote cards in the composer
  await page.evaluate((source) => (window as any).lhBridge.receive({ id: "n1", type: "ask_tutor", payload: { quotes: [{ source, page: 1, quote: "magical things a program can do" }] } }), source);
  await expect(page.locator("#quote-tray [data-quote-card]")).toHaveCount(1);
  await page.fill("#tutor-input", "Explain");
  await page.click("#chat-send");
  await expect.poll(() => sent.filter((m) => m.type === "chat_send").length).toBe(1);
  expect(sent.find((m) => m.type === "chat_send").payload).toMatchObject({ device: DEVICE, text: "Explain", quotes: [{ source, page: 1 }] });

  // the answer's page chip goes to the shell (the panel doesn't navigate itself)
  emit("chat_done", { chat_id: "c1", turn_id: "t2", message: { role: "assistant", text: `See [p. 2](lh://source/${source}?page=2&q=base%20case).`, walkthrough: { active: true, step: 1, total: 4, title: "Start" } } });
  await page.locator("a.lh-chip").tap();
  await expect.poll(async () => (await bridge()).find((e) => e.type === "open")?.payload.url).toBe(`lh://source/${source}?page=2&q=base%20case`);
  // walkthrough state goes to the shell, and its step buttons come back as walkthrough_step
  await expect.poll(async () => (await bridge()).filter((e) => e.type === "walkthrough").pop()?.payload).toMatchObject({ active: true, step: 1, total: 4 });
  await page.evaluate(() => (window as any).lhBridge.receive({ id: "n2", type: "walkthrough_step", payload: { action: "next" } }));
  await expect.poll(() => sent.filter((m) => m.type === "chat_send").length).toBe(2);
  expect(sent.filter((m) => m.type === "chat_send")[1].payload).toMatchObject({ walkthrough: "next", device: DEVICE });
  emit("chat_done", { chat_id: "c1", turn_id: "t3", message: { role: "assistant", text: "Step two.", walkthrough: { active: true, step: 2, total: 4 } } });
  await expect.poll(async () => (await bridge()).filter((e) => e.type === "walkthrough").pop()?.payload).toMatchObject({ active: true, step: 2 });

  // client tools that reach the panel's connection are forwarded unchanged to the native reader
  route!.send(JSON.stringify({ id: "fake_1", type: "navigate", payload: { source, page: 3, quote: "Draw a stack diagram" } }));
  await expect.poll(() => replies.get("fake_1")).toMatchObject({ ok: true, result: { ok: true } });
  expect((await bridge()).find((e) => e.type === "navigate").payload).toMatchObject({ source, page: 3 });
  route!.send(JSON.stringify({ id: "fake_2", type: "get_view_state", payload: {} }));
  await expect.poll(() => replies.get("fake_2")?.result).toMatchObject({ source: "book", page: 2 });

  // touch-sized controls
  const sendBox = (await page.locator("#chat-send").boundingBox())!;
  expect(sendBox.height).toBeGreaterThanOrEqual(36);
  await page.screenshot({ path: `${SCREENS}/ipad-chat-${info.project.name}.png` });

  // the note panel: editable, and insert_quote from the native reader lands at the cursor
  await page.goto(`/p/${project}/notes/ipad-note.md?host=ipad`);
  await expect(page.locator("#note-title")).toHaveValue("On the iPad");
  await page.locator("[data-note-editor]").tap();
  await page.evaluate((source) => (window as any).lhBridge.receive({ id: "n3", type: "insert_quote", payload: { source, page: 2, quote: "is called the base case" } }), source);
  await expect(page.locator("[data-note-editor] blockquote")).toContainText("is called the base case");
  await expect(page.locator('[data-note-editor] a[href^="lh://source"]')).toHaveText("p. 2");
  await page.screenshot({ path: `${SCREENS}/ipad-note-${info.project.name}.png` });

  // no pdf.js reader in panel mode
  await page.goto(`/p/${project}/read/${source}?host=ipad`);
  await expect(page.getByText("The book opens in the reader.")).toBeVisible();
  await expect(page.locator(".page")).toHaveCount(0);

  // project home works as a panel too
  await page.goto(`/p/${project}?host=ipad`);
  await expect(page.locator('[data-open-note="notes/ipad-note.md"]')).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/ipad-home-${info.project.name}.png` });
});
