// Voice mode in the chat panel: the call button sits at the composer's right (only when the composer is empty) and
// follows GET /api/voice; a failed token is a toast; the voice worker's turns stream into the open chat, the user's
// transcript shows as soon as the server accepts it (chat_user), and during a call the composer becomes the orb row.
// The orb's states are driven through window.__lhVoiceTest (lib/voice.ts): a call without LiveKit, mocked levels.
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

const hook = (page: import("@playwright/test").Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => ((window as any).__lhVoiceTest[f as string] as (...x: unknown[]) => void)(...(a as unknown[])), [fn, args] as const);

test("voice: no call button when voice is off", async ({ page }) => {
  await setup(page, false);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#chat-title")).toHaveText("Voice chat");
  await expect(page.locator("#voice-call")).toHaveCount(0);
  await expect(page.locator("#chat-send")).toBeVisible();
});

test("voice: call button at the composer, token error toast, a voice turn streams in", async ({ page }) => {
  const t = await setup(page, true);
  await page.goto(`/p/${project}/read/${source}`);
  // not in the header; at the composer's right while it is empty, replaced by send while typing
  await expect(page.locator("#voice-call")).toBeVisible();
  await expect(page.locator("#tutor form #voice-call")).toHaveCount(1);
  await page.fill("#tutor-input", "hello");
  await expect(page.locator("#voice-call")).toHaveCount(0);
  await expect(page.locator("#chat-send")).toBeVisible();
  await page.fill("#tutor-input", "");
  await page.click("#voice-call");
  await expect(page.getByText("voice worker is down")).toBeVisible();
  await expect(page.locator("#call-orb")).toHaveCount(0);
  await expect(page.locator("#voice-call")).toBeVisible();

  // the voice worker's turn: this tab never sent it. The transcript shows when the server accepts it (chat_user).
  t.emit("chat_user", { chat_id: "c1", turn_id: "tv1", message: { id: "u1", role: "user", turn_id: "tv1", text: "What is recursion?", voice: true } });
  await expect(page.locator("[data-role=user]")).toContainText("What is recursion?");
  await expect(page.locator("[data-role=user] [data-voice]")).toHaveCount(1);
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
  await expect(page.locator("[data-role=user]")).toHaveCount(1);
  await expect(page.locator("[data-role=user]")).toContainText("What is recursion?");
  await expect(page.locator("[data-role=assistant]")).toContainText("a function calls itself");
});

test("voice: the orb replaces the composer and follows the call's state", async ({ page }) => {
  const t = await setup(page, true);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#voice-call")).toBeVisible();
  await hook(page, "enter", "connecting", "c1");
  const orb = page.locator("#call-orb");
  await expect(orb).toHaveAttribute("data-state", "connecting");
  await expect(page.locator("#tutor-input")).toHaveCount(0); // the composer is gone during the call
  await expect(page.locator("#voice-call")).toHaveCount(0);
  // only mute and end call next to the orb
  await expect(page.locator("#call-dock button")).toHaveCount(2);
  await expect(page.locator("#call-mute")).toBeDisabled();

  await hook(page, "connected");
  await expect(orb).toHaveAttribute("data-state", "listening");
  await hook(page, "setLevels", 0.6, 0);
  await expect(orb).toHaveAttribute("data-state", "user");
  // the learner's final transcript shows before the server has the message; chat_user replaces it
  await hook(page, "setPending", "What is a base case?");
  await expect(page.locator("[data-pending]")).toContainText("What is a base case?");
  await hook(page, "setLevels", 0, 0);
  await hook(page, "setPhase", "thinking");
  await expect(orb).toHaveAttribute("data-state", "thinking");
  t.emit("chat_user", { chat_id: "c1", turn_id: "tv2", message: { id: "u2", role: "user", turn_id: "tv2", text: "What is a base case?", voice: true } });
  await expect(page.locator("[data-pending]")).toHaveCount(0);
  await expect(page.locator("[data-role=user]").last()).toContainText("What is a base case?");
  await hook(page, "setPhase", "speaking");
  await hook(page, "setLevels", 0, 0.7);
  await expect(orb).toHaveAttribute("data-state", "speaking");

  await expect(page.locator("#call-mute")).toHaveAttribute("aria-pressed", "false");
  await page.click("#call-mute");
  await expect(page.locator("#call-mute")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#call-enable-audio")).toHaveCount(0);
  await hook(page, "setAudioBlocked", true);
  await expect(page.locator("#call-enable-audio")).toBeVisible();

  await page.click("#call-hangup");
  await expect(page.locator("#call-orb")).toHaveCount(0);
  await expect(page.locator("#tutor-input")).toBeVisible();
  await expect(page.locator("#voice-call")).toBeVisible();
});
