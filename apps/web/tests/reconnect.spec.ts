// Spec 11 §Reconnecting: the tutor's turn runs on the server while the page is away (an iPad app in the background
// loses its socket). Back again, the chat shows the finished answer, or the live stream goes on, exactly once, and
// never stays on "Thinking…". The page's WebSocket is routed through a fake tutor (chat_send, chat_sync and the
// numbered turn events); everything else goes to the real server. "Away" closes the page's socket and refuses new
// ones, as a suspended page sees it.
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { newProject, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

type Msg = { id: string; type?: string; payload?: any; ok?: boolean };
type Ev = { type: string; payload: any };

async function fakeTutor(page: import("@playwright/test").Page) {
  const st = {
    away: false,
    sent: [] as Msg[],
    syncs: [] as Msg[],
    stored: [] as any[], // the chat file's messages
    running: null as null | { turn_id: string; events: Ev[] },
    connects: 0,
  };
  let route: WebSocketRoute | null = null;
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) =>
    r.request().method() === "POST" ? r.fulfill({ json: { id: "c1", title: "New chat", source } }) : r.fulfill({ json: [] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title: "Recursion", messages: st.stored } }));
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    if (st.away) { ws.close(); return; } // still away: the connection fails
    st.connects++;
    const server = ws.connectToServer();
    route = ws;
    ws.onClose(() => server.close());
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      if (m.type === "chat_send") {
        st.sent.push(m);
        st.stored.push({ id: m.payload.msg_id, role: "user", turn_id: "t1", text: m.payload.text });
        st.running = { turn_id: "t1", events: [] };
        ws.send(JSON.stringify({ id: m.id, ok: true, result: { chat_id: "c1", turn_id: "t1" } }));
        return;
      }
      if (m.type === "chat_sync") {
        st.syncs.push(m);
        const r = st.running;
        const since = r && m.payload.turn_id === r.turn_id ? m.payload.since ?? 0 : 0;
        const result = { chat_id: "c1", running: r ? { turn_id: r.turn_id, seq: r.events.length, events: r.events.filter((e) => e.payload.seq > since) } : null };
        ws.send(JSON.stringify({ id: m.id, ok: true, result }));
        return;
      }
      server.send(raw);
    });
  });
  /** A turn event: numbered and kept like the server does; sent only while the page is here. */
  const emit = (type: string, payload: any) => {
    const r = st.running!;
    const ev = { type, payload: { chat_id: "c1", turn_id: r.turn_id, ...payload, seq: r.events.length + 1 } };
    r.events.push(ev);
    if (!st.away) route!.send(JSON.stringify({ id: "", ...ev }));
  };
  const finish = (text: string) => {
    const message = { id: "a1", role: "assistant", turn_id: "t1", text };
    st.stored.push(message);
    st.running = null;
    if (!st.away) route!.send(JSON.stringify({ id: "", type: "chat_done", payload: { chat_id: "c1", turn_id: "t1", message } }));
  };
  const goAway = () => { st.away = true; route?.close(); };
  const comeBack = async (how: "visibility" | "pageshow") => {
    st.away = false;
    await page.evaluate((h) => {
      if (h === "visibility") document.dispatchEvent(new Event("visibilitychange"));
      else window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    }, how);
  };
  return { st, emit, finish, goAway, comeBack };
}

const ANSWER = "Recursion is a function calling itself until it reaches the base case.";

async function startTurn(page: import("@playwright/test").Page, t: Awaited<ReturnType<typeof fakeTutor>>) {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#tutor")).toBeVisible();
  await page.fill("#tutor-input", "What is recursion?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.st.sent.length).toBe(1);
  expect(t.st.sent[0].payload.msg_id).toBeTruthy(); // the lost-reply check relies on it
  t.emit("chat_tool", { name: "read_pages", args: { source, start: 1, end: 2 }, offset: 0, status: "started" });
  t.emit("chat_tool", { name: "read_pages", args: { source, start: 1, end: 2 }, offset: 0, status: "done", summary: "p.1–2" });
  t.emit("chat_delta", { text: "Recursion is " });
  await expect(page.locator("[data-streaming]")).toContainText("Recursion is");
}

async function answeredOnce(page: import("@playwright/test").Page) {
  const done = page.locator('[data-role="assistant"]');
  await expect(done).toHaveCount(1);
  await expect(done).toHaveText(new RegExp(ANSWER.replace(/\./g, "\\.")));
  await expect(page.locator("[data-streaming]")).toHaveCount(0);
  await expect(page.locator("#chat")).not.toContainText("Thinking…");
  const shown = await page.locator("#chat").innerText();
  expect(shown.split("Recursion is a function").length - 1).toBe(1);
  await expect(page.locator("#chat-reconnecting")).toHaveCount(0);
}

test("reconnect: the turn finished while the page was away; back, the answer is there once", async ({ page }) => {
  const t = await fakeTutor(page);
  await startTurn(page, t);
  t.goAway();
  await expect(page.locator("#chat-reconnecting")).toBeVisible(); // a slim line, not an error
  t.emit("chat_delta", { text: "a function calling itself " }); // missed
  t.finish(ANSWER); // chat_done missed too
  await page.waitForTimeout(2500); // the backoff has grown meanwhile
  const before = t.st.connects;
  await t.comeBack("visibility");
  await expect.poll(() => t.st.connects, { timeout: 3000 }).toBeGreaterThan(before); // at once, not after the backoff
  await answeredOnce(page);
});

test("reconnect: mid-turn, the missed part is replayed and the stream goes on", async ({ page }) => {
  const t = await fakeTutor(page);
  await startTurn(page, t);
  t.goAway();
  t.emit("chat_delta", { text: "a function calling itself " }); // missed: comes back in chat_sync
  await page.waitForTimeout(1500);
  await t.comeBack("pageshow");
  await expect.poll(() => t.st.syncs.some((m) => m.payload.turn_id === "t1" && m.payload.since === 3)).toBe(true);
  await expect(page.locator("[data-streaming]")).toContainText("Recursion is a function calling itself");
  t.emit("chat_delta", { text: "until it reaches the base case." });
  await expect(page.locator("[data-streaming]")).toContainText("until it reaches");
  t.finish(ANSWER);
  await answeredOnce(page);
});

test("reconnect: a socket that silently died is replaced when the page comes back", async ({ page }) => {
  const t = await fakeTutor(page);
  await startTurn(page, t);
  // the page was suspended: its socket still looks open but nothing gets through any more (no close event)
  await page.evaluate(() => {
    const l = window.lhLive!(location.pathname.split("/")[2]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ws = (l as any).ws as WebSocket;
    ws.send = () => {}; // requests (the resume ping) vanish
    ws.onmessage = null; // and events never arrive
  });
  t.emit("chat_delta", { text: "a function calling itself " }); // lost on the dead socket
  t.finish(ANSWER);
  const before = t.st.connects;
  await t.comeBack("visibility");
  await expect.poll(() => t.st.connects, { timeout: 10_000 }).toBeGreaterThan(before);
  await answeredOnce(page);
});
