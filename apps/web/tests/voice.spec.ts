// Voice mode (S9) in the chat panel: the call button follows GET /api/voice, a failed token is a toast, and turns
// this tab did not start (the voice worker's) stream into the open chat; then the stored transcript shows a mic.
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { newProject, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

async function setup(page: import("@playwright/test").Page, enabled: boolean) {
  let route: WebSocketRoute | null = null;
  let stored: unknown[] = [];
  await page.route("**/api/voice", (r) => r.fulfill({ json: { enabled, mode: "cascade", provider: "test" } }));
  await page.route(`**/api/p/${project}/voice/token`, (r) => r.fulfill({ status: 503, json: { detail: "voice worker is down" } }));
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) =>
    r.request().method() === "POST" ? r.fulfill({ json: { id: "c1", title: "New chat", source } }) : r.fulfill({ json: [{ id: "c1", title: "Voice chat" }] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title: "Voice chat", messages: stored } }));
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => { const server = ws.connectToServer(); route = ws; ws.onMessage((raw) => server.send(raw)); });
  const emit = (type: string, payload: unknown) => route!.send(JSON.stringify({ id: "", type, payload }));
  return { emit, store: (m: unknown[]) => { stored = m; } };
}

test("voice: no call button when voice is off", async ({ page }) => {
  await setup(page, false);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#chat-title")).toHaveText("Voice chat");
  await expect(page.locator("#voice-call")).toHaveCount(0);
});

test("voice: call button, token error toast, a voice turn streams in", async ({ page }) => {
  const t = await setup(page, true);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#voice-call")).toBeVisible();
  await page.click("#voice-call");
  await expect(page.getByText("voice worker is down")).toBeVisible();
  await expect(page.locator("#call-bar")).toHaveCount(0);
  await expect(page.locator("#voice-call")).toBeVisible();

  // the voice worker's turn: this tab never sent it
  t.emit("chat_delta", { chat_id: "c1", turn_id: "tv1", text: "Recursion means " });
  await expect(page.locator("[data-streaming]")).toContainText("Recursion means");
  t.emit("chat_tool", { chat_id: "c1", turn_id: "tv1", name: "read_pages", status: "started" });
  t.emit("chat_tool", { chat_id: "c1", turn_id: "tv1", name: "read_pages", status: "done", summary: "Read page 1" });
  t.store([
    { id: "u1", role: "user", turn_id: "tv1", text: "What is recursion?", voice: true },
    { id: "a1", role: "assistant", turn_id: "tv1", text: "Recursion means a function calls itself.", voice: true },
  ]);
  t.emit("chat_done", { chat_id: "c1", turn_id: "tv1", message: { id: "a1", role: "assistant", turn_id: "tv1", text: "Recursion means a function calls itself.", voice: true } });
  await expect(page.locator("[data-streaming]")).toHaveCount(0);
  await expect(page.locator("[data-role=user]")).toContainText("What is recursion?");
  await expect(page.locator("[data-role=user] [data-voice]")).toHaveCount(1);
  await expect(page.locator("[data-role=assistant]")).toContainText("a function calls itself");
});
