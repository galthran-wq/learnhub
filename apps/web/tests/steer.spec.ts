// Steering and the model picker (11 §Steering, §Models). Steering runs against a fake responder (the page's
// WebSocket routed through Playwright, as in chat.spec.ts); the picker also against the real server.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { api, newProject, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

const MODELS = [
  { id: "moonshotai/kimi-k3.1-pro", name: "Kimi K3.1 Pro", price_in: 0.253, price_out: 8.8, vision: true, tools: true },
  { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", price_in: 0.05, price_out: 0.48, vision: true, tools: true },
  { id: "x-ai/grok-4.7", name: "Grok 4.7", price_in: 2, price_out: 6, vision: true, tools: true },
  { id: "qwen/qwen3.8-max-0902", name: "Qwen3.8 Max (0902)", price_in: 2, price_out: 6, vision: true, tools: true },
  { id: "venice:claude-opus-5-5", name: "Claude Opus 5.5", provider: "Venice", price_in: 4, price_out: 20, vision: true, tools: true },
];

type Msg = { id: string; type?: string; payload?: any };

/** chat_send is answered here like the server does: while a turn runs, a send steers it. */
async function fakeTutor(page: Page) {
  const sent: Msg[] = [];
  const state = { running: "" as string, turns: 0, lastModel: MODELS[0].id };
  const patches: any[] = [];
  let route: WebSocketRoute | null = null;
  await page.route(/\/api\/tutor$/, (r) => r.fulfill({ json: { configured: true, model: state.lastModel, models: MODELS, costs: {} } }));
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) =>
    r.request().method() === "POST" ? r.fulfill({ json: { id: "c2", title: "New chat", source, model: state.lastModel } }) : r.fulfill({ json: [{ id: "c1", title: "About recursion", model: MODELS[0].id }] }));
  await page.route(new RegExp(`/api/p/${project}/chats/(c1|c2)$`), (r) => {
    if (r.request().method() === "PATCH") {
      const body = r.request().postDataJSON();
      patches.push(body);
      state.lastModel = body.model;
      return r.fulfill({ json: { id: "c1", title: "About recursion", model: body.model } });
    }
    return r.fulfill({ json: { id: "c1", title: "About recursion", model: MODELS[0].id, messages: [] } });
  });
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      if (m.type === "chat_send") {
        sent.push(m);
        const chat_id = m.payload.chat_id ?? "c1";
        if (state.running) return ws.send(JSON.stringify({ id: m.id, ok: true, result: { chat_id, turn_id: state.running, steer: m.payload.msg_id } }));
        state.running = `t${++state.turns}`;
        return ws.send(JSON.stringify({ id: m.id, ok: true, result: { chat_id, turn_id: state.running } }));
      }
      if (m.type === "chat_stop") return ws.send(JSON.stringify({ id: m.id, ok: true, result: { stopped: true } }));
      if (m.type === "chat_sync") return ws.send(JSON.stringify({ id: m.id, ok: true, result: { chat_id: m.payload.chat_id, running: state.running ? { turn_id: state.running, seq: 0, events: [] } : null } }));
      server.send(raw);
    });
  });
  const emit = (type: string, payload: any) => {
    if (type === "chat_done") state.running = "";
    route!.send(JSON.stringify({ id: "", type, payload: { chat_id: "c1", ...payload } }));
  };
  return { sent, emit, state, patches };
}

const roles = (page: Page) => page.locator("#chat [data-role]").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-role")}${e.hasAttribute("data-streaming") ? "*" : ""}${e.getAttribute("data-steer") ? ":" + e.getAttribute("data-steer") : ""}`));

test("steering: a message sent while the tutor answers is queued, read mid-turn and shown in order", async ({ page }, info) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#chat-title")).toHaveText("About recursion");

  await page.fill("#tutor-input", "Explain recursion");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  t.emit("chat_delta", { turn_id: "t1", text: "Recursion is a function calling itself. " });
  await expect(page.locator("[data-streaming]")).toContainText("calling itself");

  // the composer stays open while the tutor answers: Stop, and Send adds to the question
  await expect(page.locator("#chat-stop")).toBeVisible();
  await expect(page.locator("#tutor-input")).toHaveAttribute("placeholder", "Add to your question…");
  await page.fill("#tutor-input", "Compare it with a loop");
  await page.click("#chat-send");
  await expect.poll(() => t.sent.length).toBe(2);
  const steer = t.sent[1].payload;
  expect(steer).toMatchObject({ chat_id: "c1", text: "Compare it with a loop" });
  expect(steer.msg_id).toMatch(/^u_[0-9a-f]{12}$/);
  // queued under the answer until the turn reads it
  await expect(page.locator('[data-steer="queued"]')).toContainText("Compare it with a loop");
  await expect(page.locator('[data-steer="queued"]')).toContainText("Queued");
  expect(await roles(page)).toEqual(["user", "assistant*", "user:queued"]);
  await page.screenshot({ path: `${SCREENS}/steer-queued-${info.project.name}.png` });

  // the turn reads it at its next step: the answer so far stays above it, and the reply adapts below it
  t.emit("chat_tool", { turn_id: "t1", name: "read_pages", status: "started" });
  t.emit("chat_tool", { turn_id: "t1", name: "read_pages", status: "done", summary: "Read page 1" });
  t.emit("chat_steer", { turn_id: "t1", message: { id: steer.msg_id, role: "user", turn_id: "t1", text: "Compare it with a loop", steer: true } });
  await expect(page.locator('[data-steer="taken"]')).toBeVisible();
  await expect(page.locator('[data-steer="queued"]')).toHaveCount(0);
  t.emit("chat_delta", { turn_id: "t1", text: "Compared with a loop, each call gets its own frame." });
  await expect(page.locator("[data-streaming]")).toHaveText("Compared with a loop, each call gets its own frame.");
  expect((await roles(page)).filter((r) => r !== "action")).toEqual(["user", "assistant", "user:taken", "assistant*"]);
  t.emit("chat_done", { turn_id: "t1", message: { id: "a2", role: "assistant", turn_id: "t1", text: "Compared with a loop, each call gets its own frame." } });
  await expect(page.locator("[data-streaming]")).toHaveCount(0);
  const order = (await roles(page)).filter((r) => r !== "action");
  expect(order).toEqual(["user", "assistant", "user:taken", "assistant"]);
  const assistants = page.locator('#chat [data-role="assistant"]');
  await expect(assistants.nth(0)).toContainText("Recursion is a function calling itself.");
  await expect(assistants.nth(0).locator("[data-tool-group]")).toHaveCount(1); // the tool call stays with the text before the steer
  await expect(assistants.nth(1).locator("[data-tool-group]")).toHaveCount(0);
  await expect(assistants.nth(1)).toContainText("Compared with a loop");
  await page.screenshot({ path: `${SCREENS}/steer-taken-${info.project.name}.png` });

  // a steer the turn never read (it had made its last request) is sent as a turn of its own
  await page.fill("#tutor-input", "Why the stack?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(3);
  t.emit("chat_delta", { turn_id: "t2", text: "Because each call waits. " });
  await page.fill("#tutor-input", "And an example?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(4);
  const late = t.sent[3].payload;
  t.emit("chat_done", { turn_id: "t2", message: { id: "a3", role: "assistant", turn_id: "t2", text: "Because each call waits." }, steers_unused: [{ id: late.msg_id, text: "And an example?" }] });
  await expect.poll(() => t.sent.length).toBe(5);
  expect(t.sent[4].payload).toMatchObject({ chat_id: "c1", text: "And an example?" });
  // a new message of its own (every chat_send carries a msg_id: spec 11 §Reconnecting), not the steer's id
  expect(t.sent[4].payload.msg_id).toBeTruthy();
  expect(t.sent[4].payload.msg_id).not.toBe(late.msg_id);
  await expect(page.locator('#chat [data-role="user"]').last()).toHaveText("And an example?");
  await expect(page.locator('[data-steer="queued"]')).toHaveCount(0);

  // after a stop, unread steers go back into the composer instead
  await page.fill("#tutor-input", "Shorter, please");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(6);
  const unread = t.sent[5].payload;
  await page.click("#chat-stop");
  t.emit("chat_done", { turn_id: "t3", message: { id: "a4", role: "assistant", turn_id: "t3", text: "For exam", stopped: true }, steers_unused: [{ id: unread.msg_id, text: "Shorter, please" }] });
  await expect(page.locator("#tutor-input")).toHaveValue("Shorter, please");
  await expect(page.locator('[data-steer="queued"]')).toHaveCount(0);
  await expect(page.locator("#chat-send")).toHaveAttribute("aria-label", "Send");
});

test("model picker: the chat's model is changed from the header, new chats take the last pick", async ({ page }) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  const picker = page.locator("#chat-model");
  await expect(picker).toHaveValue(MODELS[0].id);
  await expect(picker.locator("option")).toHaveText(MODELS.map((m) => new RegExp(`^${m.name.replace(/[()]/g, "\\$&")}${m.provider ? ` · ${m.provider}` : ""} · \\$`)));
  await expect(picker.locator('option[value="venice:claude-opus-5-5"]')).toHaveText("Claude Opus 5.5 · Venice · $4 / $20 per M tokens");
  // a Venice model is picked like any other
  await picker.selectOption("venice:claude-opus-5-5");
  await expect.poll(() => t.patches).toEqual([{ model: "venice:claude-opus-5-5" }]);
  await expect(page.locator("#chat-model-name")).toHaveText("Claude Opus 5.5");
  t.patches.length = 0;
  await picker.selectOption("x-ai/grok-4.7");
  await expect.poll(() => t.patches).toEqual([{ model: "x-ai/grok-4.7" }]);
  await expect(picker).toHaveValue("x-ai/grok-4.7");
  // a new chat runs on the last pick
  await page.click("#new-chat");
  await expect(picker).toHaveValue("x-ai/grok-4.7");
  await page.fill("#tutor-input", "hi");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  expect(t.sent[0].payload).toMatchObject({ chat_id: "c2", model: "x-ai/grok-4.7" });
});

test("model picker against the real server: the pick is the default, New chat saves nothing", async ({ page }) => {
  const a = await api();
  const status = await (await a.get("/api/tutor")).json();
  expect(status.models.map((m: { id: string }) => m.id)).toEqual([...MODELS.map((m) => m.id), "venice:claude-sonnet-5-5"]);
  expect(status.models.find((m: { id: string }) => m.id === "venice:claude-opus-5-5")).toMatchObject({ name: "Claude Opus 5.5", provider: "Venice" });
  expect(status.models.some((m: { id: string }) => /^(anthropic|openai|google)\//.test(m.id))).toBe(false);
  await page.goto(`/p/${project}/read/${source}`);
  const before = (await (await a.get(`/api/p/${project}/chats`)).json()).length;
  await page.click("#new-chat");
  await expect(page.locator("#chat-model")).toBeVisible();
  await expect(page.locator('#chat-model option[value="venice:claude-opus-5-5"]')).toHaveText(/^Claude Opus 5\.5 · Venice/);
  await page.locator("#chat-model").selectOption("deepseek/deepseek-v4.1-flash");
  // the pick is the default for new chats; New chat itself saves nothing until the first message (no empty chats)
  await expect.poll(async () => (await (await a.get("/api/tutor")).json()).model).toBe("deepseek/deepseek-v4.1-flash");
  expect((await (await a.get(`/api/p/${project}/chats`)).json()).length).toBe(before);
  // reloaded, the new chat shows the pick
  await page.reload();
  await expect(page.locator("#chat-model")).toHaveValue("deepseek/deepseek-v4.1-flash");
});
