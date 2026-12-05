// The tutor composer's slash commands (11 §Chat commands, §Compaction): the menu, /compact and its divider, /new
// and /model. Runs against a fake responder (the page's WebSocket and the chat REST routed through Playwright).
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { newProject, SCREENS, uploadBook } from "./env";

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
];
const MESSAGES = [
  { id: "u1", role: "user", turn_id: "t1", text: "What is recursion?", at: "2026-12-05T10:00:00Z" },
  { id: "a1", role: "assistant", turn_id: "t1", text: "A function calling itself.", context: 34_210, at: "2026-12-05T10:00:05Z" },
];

type Msg = { id: string; type?: string; payload?: any };

async function fakeTutor(page: Page) {
  const sent: Msg[] = [];
  const posts: any[] = [];
  const patches: any[] = [];
  let route: WebSocketRoute | null = null;
  await page.route(/\/api\/voice$/, (r) => r.fulfill({ json: { enabled: false } }));
  await page.route(/\/api\/tutor$/, (r) => r.fulfill({ json: { configured: true, model: MODELS[0].id, models: MODELS, costs: {} } }));
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") { posts.push(r.request().postDataJSON()); return r.fulfill({ json: { id: "c20261205-100000-beef", title: "New chat", source, model: MODELS[0].id } }); }
    return r.fulfill({ json: [{ id: "c1", title: "About recursion", model: MODELS[0].id }] });
  });
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => {
    if (r.request().method() === "PATCH") { patches.push(r.request().postDataJSON()); return r.fulfill({ json: { id: "c1", title: "About recursion", model: patches.at(-1).model } }); }
    return r.fulfill({ json: { id: "c1", title: "About recursion", model: MODELS[0].id, messages: MESSAGES } });
  });
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      if (m.type === "chat_compact" || m.type === "chat_send") {
        sent.push(m);
        const result = m.type === "chat_compact" ? { chat_id: m.payload.chat_id, status: "started" } : { chat_id: m.payload.chat_id ?? "c1", turn_id: "t9" };
        return ws.send(JSON.stringify({ id: m.id, ok: true, result }));
      }
      server.send(raw);
    });
  });
  const emit = (type: string, payload: any) => route!.send(JSON.stringify({ id: "", type, payload: { chat_id: "c1", ...payload } }));
  return { sent, posts, patches, emit };
}

const menuItems = (page: Page) => page.locator("#chat-slash-menu [data-slash-cmd]").evaluateAll((els) => els.map((e) => e.getAttribute("data-slash-cmd")));

test("slash menu: opens on /, filters as you type, keyboard moves and Esc closes", async ({ page }, info) => {
  await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#chat-title")).toHaveText("About recursion");
  const input = page.locator("#tutor-input");
  await input.click();
  await page.keyboard.type("/");
  await expect(page.locator("#chat-slash-menu")).toBeVisible();
  const all = await menuItems(page);
  expect(all).toEqual(expect.arrayContaining(["new", "model", "compact", "help"]));
  expect(all).not.toContain("voice"); // voice is off on this server
  await page.screenshot({ path: `${SCREENS}/slash-menu-${info.project.name}.png` });
  // the first row is selected; ↓ moves
  await expect(page.locator('#chat-slash-menu [aria-selected="true"]')).toHaveAttribute("data-slash-cmd", all[0]!);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('#chat-slash-menu [aria-selected="true"]')).toHaveAttribute("data-slash-cmd", all[1]!);
  // filters
  await page.keyboard.type("comp");
  await expect.poll(() => menuItems(page)).toEqual(["compact"]);
  await expect(page.locator("#chat-slash-menu")).toContainText("[instructions]");
  // Esc closes it and keeps the text; typing more opens it again
  await page.keyboard.press("Escape");
  await expect(page.locator("#chat-slash-menu")).toHaveCount(0);
  await expect(input).toHaveValue("/comp");
  await page.keyboard.press("Backspace");
  await expect(page.locator("#chat-slash-menu")).toBeVisible();
  // no match: no menu, and the text is an ordinary message (the tutor's skills, "/quiz")
  await input.fill("/quiz");
  await expect(page.locator("#chat-slash-menu")).toHaveCount(0);
  // /help lists the commands in the chat, without sending anything
  await input.fill("/hel");
  await page.locator('#chat-slash-menu [data-slash-cmd="help"]').click();
  await expect(page.locator('#chat [data-role="system"]').last()).toContainText("/compact [instructions]");
  await expect(input).toHaveValue("");
});

test("/compact: compacts the chat, shows the divider with the summary and the context size", async ({ page }, info) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#chat-title")).toHaveText("About recursion");
  // the model chip's menu tells how full the context is
  await expect(page.locator('#chat-model option[value="__context"]')).toHaveText(/Context: 34k tokens/);

  await page.locator("#tutor-input").fill("/compact keep the exercise details");
  await expect(page.locator("[data-slash-hint]")).toContainText("/compact");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  expect(t.sent[0]).toMatchObject({ type: "chat_compact", payload: { chat_id: "c1", instructions: "keep the exercise details" } });
  await expect(page.locator("#tutor-input")).toHaveValue("");
  await expect(page.locator("[data-compacting]")).toBeVisible();
  t.emit("chat_compact", { status: "running" });
  t.emit("chat_compact", { status: "done", compaction: { kind: "manual", upto: "a1", text: "## Covered\n- Recursion, [p. 1](lh://source/x?page=1)", tokens_before: 34_210, tokens_after: 2_140, instructions: "keep the exercise details", at: "2026-12-05T10:01:00Z" } });
  const div = page.locator('#chat [data-role="compaction"]');
  await expect(div).toHaveText(/Context compacted · ~34k tokens → 2.1k/);
  await expect(page.locator("[data-compacting]")).toHaveCount(0);
  // right after the answer it summarizes
  expect(await page.locator("#chat [data-role]").evaluateAll((els) => els.map((e) => e.getAttribute("data-role")))).toEqual(["user", "assistant", "compaction"]);
  await div.locator("button").click();
  await expect(div.locator("[data-compaction-summary]")).toContainText("Recursion");
  await expect(div.locator("[data-compaction-summary]")).toContainText("keep the exercise details");
  await expect(page.locator('#chat-model option[value="__context"]')).toHaveText(/Context: ~2.1k tokens after compacting/);
  await page.screenshot({ path: `${SCREENS}/slash-compact-${info.project.name}.png` });

  // picked from the menu with no instructions: it runs at once
  await page.locator("#tutor-input").fill("/compa");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(2);
  expect(t.sent[1].payload).toEqual({ chat_id: "c1" });
  t.emit("chat_compact", { status: "error", message: "Nothing new to compact since the last summary." });
  await expect(page.locator('#chat [data-role="system"]').last()).toHaveText("Nothing new to compact since the last summary.");
});

test("/new and /model: a new chat; the model from the sub-options", async ({ page }) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#chat-title")).toHaveText("About recursion");
  const input = page.locator("#tutor-input");

  // /model shows the models as sub-options, filtered by what follows
  await input.click();
  await page.keyboard.type("/mo");
  await page.keyboard.press("Enter"); // completes the command
  await expect(input).toHaveValue("/model ");
  await expect(page.locator("#chat-slash-menu [data-slash-option]")).toHaveCount(3);
  await expect(page.locator('#chat-slash-menu [data-slash-option="model.moonshotai/kimi-k3.1-pro"] [aria-label="Current"]')).toBeVisible();
  await page.keyboard.type("grok");
  await expect(page.locator("#chat-slash-menu [data-slash-option]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect.poll(() => t.patches.at(-1)?.model).toBe("x-ai/grok-4.7");
  await expect(page.locator("#chat-model-name")).toHaveText("Grok 4.7");
  await expect(input).toHaveValue("");
  // typed in full and sent: the same
  await input.fill("/model flash");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.patches.at(-1)?.model).toBe("deepseek/deepseek-v4.1-flash");

  // /new starts a new chat
  await input.fill("/new");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.posts.length).toBe(1);
  await expect(page.locator("#chat-title")).toHaveText("New chat");
  await expect(input).toHaveValue("");
  expect(t.sent.filter((m) => m.type === "chat_send")).toHaveLength(0); // nothing went to the tutor
});
