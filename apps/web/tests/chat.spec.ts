// The chat contract (11 §Chat, §Client tools) against a tiny fake responder: the page's WebSocket is routed
// through Playwright; chat_send is answered here, everything else goes to the real server.
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { api, BOOK_PAGES, getFile, newProject, SCREENS, selectText, uploadBook, openView } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

type Msg = { id: string; type?: string; payload?: any; ok?: boolean; result?: any; error?: any };

async function fakeTutor(page: import("@playwright/test").Page) {
  const sent: Msg[] = [];
  const replies = new Map<string, Msg>();
  let route: WebSocketRoute | null = null;
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) =>
    r.request().method() === "POST" ? r.fulfill({ json: { id: "c1", title: "New chat", source } }) : r.fulfill({ json: [] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title: "About recursion", messages: [] } }));
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      if (m.type === "chat_send" || m.type === "chat_stop") {
        sent.push(m);
        ws.send(JSON.stringify({ id: m.id, ok: true, result: m.type === "chat_send" ? { chat_id: "c1", turn_id: `t${sent.length}` } : {} }));
        return;
      }
      if (m.id?.startsWith("fake_") && m.ok !== undefined) { replies.set(m.id, m); return; }
      server.send(raw);
    });
  });
  const emit = (type: string, payload: unknown) => route!.send(JSON.stringify({ id: "", type, payload }));
  let n = 0;
  const call = async (type: string, payload: unknown) => {
    const id = `fake_${++n}`;
    route!.send(JSON.stringify({ id, type, payload }));
    await expect.poll(() => replies.has(id), { timeout: 15_000 }).toBe(true);
    return replies.get(id)!;
  };
  return { sent, emit, call };
}

test("chat: send with quotes, streamed reply with page chips, walkthrough pill, client tools", async ({ page }, info) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#tutor")).toBeVisible();
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();

  // a passage goes to the quote tray, then the message carries it
  await selectText(page, 1, "it is also legal for a function to call itself");
  await page.click("#sel-ask");
  await expect(page.locator("#quote-tray [data-quote-card]")).toHaveCount(1);
  await page.fill("#tutor-input", "What does this mean?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  expect(t.sent[0].payload).toMatchObject({ text: "What does this mean?", source, quotes: [{ source, page: 1, quote: "it is also legal for a function to call itself" }] });
  expect(t.sent[0].payload.device).toMatch(/^web-/);
  await expect(page.locator('[data-role="user"]')).toContainText("What does this mean?");

  // streamed answer: tool calls grouped where they happened, deltas, then the final message (Markdown, lh:// chip)
  const q2 = "The bottom of the stack, where n=0, is called the base case.";
  const base = { chat_id: "c1", turn_id: "t1" };
  const part1 = "A function may call **itself**.";
  const tRead = { name: "read_pages", args: { source, start: 1, end: 2 }, offset: 0 };
  const tSearch = { name: "search", args: { query: "base case" }, offset: 0 };
  const tNav = { name: "navigate", args: { source, page: 2 }, offset: part1.length + 1 };
  const tHl = { name: "highlight", args: { source, quote: "a sentence that is not there", page: 2 }, offset: part1.length + 1 };
  t.emit("chat_tool", { ...base, ...tRead, status: "started" });
  const live = page.locator("[data-streaming]");
  await expect(live.locator("[data-tool-summary]")).toHaveText("Read pages 1–2");
  await expect(live.locator("[data-tool-group] .animate-spin")).toHaveCount(1); // the live call spins
  t.emit("chat_tool", { ...base, ...tRead, status: "done", summary: "p.1–2" });
  t.emit("chat_tool", { ...base, ...tSearch, status: "started" });
  t.emit("chat_tool", { ...base, ...tSearch, status: "done", summary: "4 matches" });
  await expect(live.locator("[data-tool-summary]")).toHaveText("Read pages 1–2, searched");
  t.emit("chat_delta", { ...base, text: part1 + " " });
  await expect(live).toContainText("A function may call itself.");
  t.emit("chat_tool", { ...base, ...tNav, status: "started" });
  t.emit("chat_tool", { ...base, ...tNav, status: "done", summary: `${source} p.2` });
  t.emit("chat_tool", { ...base, ...tHl, status: "started" });
  t.emit("chat_tool", { ...base, ...tHl, status: "error", summary: "quote not found on p.2" });
  await expect(live.locator("[data-tool-group]")).toHaveCount(2);
  const text = `${part1} It stops at the base case, see [p. 2](lh://source/${source}?page=2&q=${encodeURIComponent(q2)}) and $T(n)=n$.`;
  // the tutor's bookkeeping (mode switch, step mark, quick replies) is never shown as a tool line
  const tUse = { name: "use_skill", args: { name: "walkthrough" }, offset: 0, status: "done", summary: "walkthrough" };
  const tStep = { name: "walkthrough_step", args: { step: 1, total: 3 }, offset: text.length, status: "done", summary: "step 1/3" };
  const tSuggest = { name: "suggest_replies", args: { replies: ["Quiz me"] }, offset: text.length, status: "done" };
  const tools = [tUse, { ...tRead, status: "done", summary: "p.1–2" }, { ...tSearch, status: "done", summary: "4 matches" }, { ...tNav, status: "done", summary: `${source} p.2` }, { ...tHl, status: "error", summary: "quote not found on p.2" }, tStep, tSuggest];
  t.emit("chat_done", { ...base, message: { id: "m1", role: "assistant", turn_id: "t1", text, tools, walkthrough: { active: true, step: 1, total: 3, title: "A function can call itself" }, suggestions: ["Why reverse order?", "Quiz me"] } });
  const msg = page.locator('[data-role="assistant"]').last();
  await expect(msg.locator("a.lh-chip")).toHaveText("p. 2");
  await expect(msg.locator(".katex")).toBeVisible();
  await expect(page.locator("[data-suggestions] [data-say]")).toHaveCount(2);
  // interleaved: tools, text, tools, text, in that order
  const groups = msg.locator("[data-tool-group]");
  await expect(groups).toHaveCount(2);
  const order = await msg.evaluate((el) => [...el.querySelectorAll("[data-tool-group], p")].map((n) => (n.hasAttribute("data-tool-group") ? "tools" : n.textContent!.slice(0, 12))));
  expect(order).toEqual(["tools", "A function m", "tools", "It stops at "]);
  // collapsed by default; a click expands one specific line per call; errors in red with the reason
  await expect(groups.nth(0).locator("[data-tool-summary]")).toHaveText("Read pages 1–2, searched");
  await expect(groups.nth(1).locator("[data-tool-summary]")).toHaveText("Showed p. 2, tried to highlight (1 failed)");
  await expect(msg.locator('[data-step="1"]')).toContainText("Step 1 of 3"); // the step header
  await expect(msg.locator("[data-tool]")).toHaveCount(0);
  await groups.nth(0).locator("[data-tool-summary]").click();
  await expect(groups.nth(0).locator('[data-tool="read_pages"]')).toHaveText("Read pages 1–2 of Recursion for testers");
  await expect(groups.nth(0).locator('[data-tool="search"]')).toHaveText("Searched for “base case” (4 hits)");
  await groups.nth(1).locator("[data-tool-summary]").click();
  await expect(groups.nth(1).locator('[data-tool="navigate"]')).toHaveText("Turned to p. 2 of Recursion for testers");
  const failedCall = groups.nth(1).locator('[data-tool="highlight"]');
  await expect(failedCall).toHaveAttribute("data-status", "error");
  await expect(failedCall).toContainText("Highlighted “a sentence that is not there” on p. 2: quote not found on p.2");
  await expect(failedCall).toHaveClass(/text-red-600/);
  await groups.nth(0).locator("[data-tool-summary]").click();
  await expect(groups.nth(0).locator("[data-tool]")).toHaveCount(0);

  // the page chip opens the passage and highlights it
  await msg.locator("a.lh-chip").click();
  await expect(page.locator('[data-spot]').first()).toBeVisible();
  await expect(page.locator("[data-page-input]")).toHaveValue("2");

  // walkthrough: the persistent step control near the book drives the chat
  await expect(page.locator("#walk-pill")).toContainText("Step 1 of 3");
  await page.click("#walk-next");
  await expect.poll(() => t.sent.length).toBe(2);
  expect(t.sent[1].payload).toMatchObject({ chat_id: "c1", text: "Next", walkthrough: "next" });
  // a control press is a thin divider with the step it moves to, not a user bubble
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  const divider = page.locator('[data-role="control"]');
  await expect(divider).toHaveText("→ Step 2");
  t.emit("chat_done", { chat_id: "c1", turn_id: "t2", message: { role: "assistant", turn_id: "t2", text: "Step two.", walkthrough: { active: true, step: 2, total: 3, title: "The base case" }, suggestions: ["Quiz me"] } });
  await expect(page.locator("#walk-pill")).toContainText("Step 2 of 3");
  await expect(divider).toHaveText("→ Step 2 · The base case");
  await expect(page.locator('[data-role="assistant"]').last().locator('[data-step="2"]')).toContainText("Step 2 of 3");
  await page.locator("#tutor").screenshot({ path: `${SCREENS}/chat-step-divider-${info.project.name}.png` });
  // arrow keys work too (focus outside inputs)
  await page.locator("[data-viewer]").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => t.sent.length).toBe(3);
  expect(t.sent[2].payload).toMatchObject({ walkthrough: "next" });
  t.emit("chat_done", { chat_id: "c1", turn_id: "t3", message: { role: "assistant", text: "Step three.", walkthrough: { active: true, step: 3, total: 3 } } });

  // client tools: server → this tab
  const vs = await t.call("get_view_state", {});
  expect(vs.ok).toBe(true);
  expect(vs.result).toMatchObject({ source, page: 2 });
  expect(vs.result.visible_pages).toContain(2);

  const nav = await t.call("navigate", { source, page: 3, quote: "Draw a stack diagram" });
  expect(nav).toMatchObject({ ok: true, result: { ok: true } });
  await expect(page.locator("[data-page-input]")).toHaveValue("3");

  const hl = await t.call("highlight", { source, quote: q2, page: 2 });
  expect(hl.result.ok).toBe(true);
  expect(hl.result.annotation_id).toMatch(/^ann_/);
  await expect.poll(async () => await getFile(project, `annotations/${source}.jsonl`)).toContain('"kind": "ai"');
  const bad = await t.call("highlight", { source, quote: "a sentence that is not in this book at all", page: 2 });
  expect(bad.result).toMatchObject({ ok: false, reason: "not_found" });

  const ann = await t.call("annotate", { source, items: [
    { kind: "underline", span: { page: 1, quote: "it is also legal for a function to call itself" } },
    { kind: "arrow", from: { page: 1, quote: "def countdown(n)" }, to: { page: 1, quote: "a function named countdown, itself" }, label: "calls itself" },
    { kind: "brace", span: { page: 1, quote: "If n is 0 or negative" }, label: "base case" },
    { kind: "margin_note", at: { page: 1, quote: "magical things a program can do" }, text: "This is the whole idea." },
    { kind: "underline", span: { page: 1, quote: "nowhere in this book" } },
  ] });
  expect(ann.result.ok).toBe(true);
  expect(ann.result.missing).toHaveLength(1);
  await page.locator("[data-page-input]").fill("1");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-ann-kind="underline"]')).toHaveCount(1);
  await expect(page.locator('[data-ann-kind="arrow"] path')).toBeVisible();
  await expect(page.locator('[data-ann-kind="brace"]')).toHaveCount(1);
  await expect(page.locator("[data-margin-note]")).toHaveAttribute("aria-label", /This is the whole idea\./); // a marker in the page margin (the tutor panel leaves no room for cards)
  await page.waitForTimeout(1500); // let the drawings draw themselves in
  await page.screenshot({ path: `${SCREENS}/chat-annotate-${info.project.name}.png` });

  expect((await t.call("clear_annotations", { source })).result.ok).toBe(true);
  await expect(page.locator("[data-ann-kind]")).toHaveCount(0);

  // the pill's × ends the walkthrough
  await page.click("#walk-end");
  await expect(page.locator("#walk-pill")).toHaveCount(0);
  await expect.poll(() => t.sent.length).toBe(4);
  expect(t.sent[3].payload).toMatchObject({ text: "End walkthrough", walkthrough: "exit" });
  await expect(divider.last()).toHaveText("Walkthrough ended");
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);

  // errors: chat_error then chat_done for the same turn
  t.emit("chat_error", { chat_id: "c1", turn_id: "t4", code: "cost_cap", message: "Daily cap reached" });
  t.emit("chat_done", { chat_id: "c1", turn_id: "t4", message: { role: "assistant", text: "", error: { code: "cost_cap", message: "Daily cap reached" } } });
  await expect(page.locator('[data-chat-error="cost_cap"]')).toContainText("spending cap");

  // a suggestion chip sends its text
  t.emit("chat_done", { chat_id: "c1", turn_id: "t5", message: { role: "assistant", text: "Anything else?", suggestions: ["Quiz me"] } });
  await page.click('[data-say="Quiz me"]');
  await expect.poll(() => t.sent.length).toBe(5);
  expect(t.sent[4].payload.text).toBe("Quiz me");
});

test("walkthrough: a step's passage at the foot of the page stays clear of the step pill (scroll and Pages)", async ({ page }, info) => {
  const FOOT = "Foot marker: the step's passage sits on the last line of the page.";
  const lines = [...Array.from({ length: 43 }, (_, i) => `Filler line ${i + 1} of the long first page, to push the marker down.`), FOOT];
  const foot = (await uploadBook(project, [lines, ["Page two.", "", "Nothing else here."]], "foot.pdf", [["Chapter 1 Foot", 1]])).id;
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${foot}?page=1`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.fill("#tutor-input", "Walk me through this page");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  t.emit("chat_done", { chat_id: "c1", turn_id: "t1", message: { id: "m1", role: "assistant", turn_id: "t1", text: "Step one.", walkthrough: { active: true, step: 1, total: 2, title: "The foot" } } });
  const pill = page.locator("#walk-pill");
  await expect(pill).toBeVisible();
  const clear = async (sel: string) => {
    await expect.poll(async () => {
      const p = (await pill.boundingBox())!, rs = await page.locator(sel).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { t: r.top, b: r.bottom, l: r.left, r: r.right }; }));
      return rs.length > 0 && rs.every((r) => r.b <= p.y || r.t >= p.y + p.height || r.r <= p.x || r.l >= p.x + p.width);
    }, { message: `${sel} clear of the pill` }).toBe(true);
  };
  const layout = async (nav: "scroll" | "pages") => {
    await openView(page);
    await page.locator(`[data-layout-menu] [data-nav-mode="${nav}"]`).click();
    await page.keyboard.press("Escape");
  };

  // scroll: navigating to the passage puts all of it above the pill
  await layout("scroll");
  await page.locator("[data-page-input]").fill("2");
  await page.keyboard.press("Enter");
  expect((await t.call("navigate", { source: foot, page: 1, quote: FOOT })).result.found).toBe(true);
  await clear("[data-spot]");
  await expect(page.locator("[data-walk-pos]")).toHaveAttribute("data-walk-pos", "bottom");

  // Pages (the whole page fits, nothing to scroll): the pill moves to the top instead
  await layout("pages");
  expect((await t.call("navigate", { source: foot, page: 1, quote: FOOT })).result.found).toBe(true);
  expect((await t.call("highlight", { source: foot, page: 1, quote: FOOT })).result.ok).toBe(true);
  await expect(page.locator('[data-hl-kind="ai"]').first()).toBeVisible();
  await expect(page.locator("[data-walk-pos]")).toHaveAttribute("data-walk-pos", "top");
  await clear("[data-spot]");
  await clear('[data-hl-kind="ai"]');
  const pb = (await pill.boundingBox())!, vb = (await page.locator("[data-viewer]").boundingBox())!;
  expect(pb.y).toBeGreaterThanOrEqual(vb.y); // at the top of the viewer, not over the toolbar
  expect(pb.y + pb.height).toBeLessThan(vb.y + vb.height / 3);
  await page.screenshot({ path: `${SCREENS}/walk-pill-dodges-${info.project.name}.png` });
  // the passage gone (marks cleared, another page): back at the bottom
  expect((await t.call("clear_annotations", { source: foot })).result.ok).toBe(true);
  await page.locator("[data-page-input]").fill("2");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-walk-pos]")).toHaveAttribute("data-walk-pos", "bottom");
});

test("iPad keyboard: the shell's `keyboard` strip lifts the step pill, the back pill and the floating chat above it", async ({ page }, info) => {
  // the iPad app (contract 11 `keyboard`): the shell reports the strip its keyboard or compact shortcut bar covers
  await page.addInitScript(() => { (window as unknown as { lhHost: unknown }).lhHost = { host: "ipad", device: "ipad-0000kbd0", ink: false, version: 2 }; });
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}?page=1`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.keyboard.press("/");
  await page.fill("#tutor-input", "Walk me through this page");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  t.emit("chat_done", { chat_id: "c1", turn_id: "t1", message: { id: "m1", role: "assistant", turn_id: "t1", text: "Step one.", walkthrough: { active: true, step: 1, total: 3, title: "The start" } } });
  const pill = page.locator("#walk-pill");
  await expect(pill).toBeVisible();
  // a jump inside the book: "Back to p. 1" above the step pill
  await page.locator("[data-viewer]").click({ position: { x: 10, y: 300 } });
  await page.keyboard.press("g");
  await page.locator("[data-page-input]").fill("2");
  await page.keyboard.press("Enter");
  const back = page.locator("#return-chip");
  await expect(back).toBeVisible();
  const bottomOf = async (sel: string) => { const b = (await page.locator(sel).boundingBox())!; return b.y + b.height; };
  const vh = await page.evaluate(() => innerHeight);
  await page.waitForTimeout(600); // the pills' entry animation
  const pill0 = await bottomOf("#walk-pill"), back0 = await bottomOf("#return-chip");
  const send = (bottom: number) => page.evaluate((b) => window.lhBridge!.receive({ id: "", type: "keyboard", payload: { bottom: b } }), bottom);
  // a keyboard for something outside the page (a native field), or the shortcut bar with nothing in the page typing
  // (the Pencil): the app keeps its height
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const kb of [340, 70]) {
    await send(kb);
    await expect.poll(async () => Math.round((await page.locator("#root").boundingBox())!.height)).toBe(vh);
  }
  await send(0);
  // typing into the page: the compact shortcut bar of a hardware keyboard (about 70 px), then the full keyboard. The
  // app ends above either (the shell never shifts the page), so the caret is never under them: with the composer
  // under the bar, WebKit scrolled the whole page to reveal the caret on every keystroke, the shell pinned it back,
  // and the tab row, the book and the chat went blank and repainted as you typed
  await page.focus("#tutor-input");
  for (const kb of [70, 340]) {
    await send(kb);
    await expect.poll(() => bottomOf("#walk-pill"), { message: `step pill above a ${kb} px keyboard` }).toBeLessThanOrEqual(vh - kb - 8);
    expect(await bottomOf("#return-chip")).toBeLessThanOrEqual((await pill.boundingBox())!.y);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--kb").trim())).toBe(`${kb}px`);
    const root = (await page.locator("#root").boundingBox())!;
    expect(root.y).toBe(0);
    expect(Math.round(root.height), `the app ends above a ${kb} px keyboard`).toBe(vh - kb);
    expect(await bottomOf("#tutor-input"), `the composer above a ${kb} px keyboard`).toBeLessThanOrEqual(vh - kb);
    // keystrokes change nothing more: the app keeps its height
    await page.keyboard.type("abc");
    expect(Math.round((await page.locator("#root").boundingBox())!.height)).toBe(vh - kb);
  }
  await page.screenshot({ path: `${SCREENS}/keyboard-lift-${info.project.name}.png` });
  // the floating chat card: inside the room above the keyboard
  await page.evaluate(() => (document.querySelector("[aria-label='Float the tutor']") as HTMLElement | null)?.click());
  const card = page.locator("[data-chat-mode='floating']");
  if (await card.count()) {
    await expect.poll(async () => { const b = (await card.boundingBox())!; return b.y + b.height; }).toBeLessThanOrEqual(vh - 340);
  }
  // hidden: back where they were
  await send(0);
  await expect.poll(async () => Math.round((await page.locator("#root").boundingBox())!.height)).toBe(vh);
  await expect.poll(async () => Math.abs((await bottomOf("#walk-pill")) - pill0)).toBeLessThan(4);
  expect(Math.abs((await bottomOf("#return-chip")) - back0)).toBeLessThan(4);
});

test("a three-line tutor margin note and a three-line comment show whole when clicked (card, marker, comment box)", async ({ page }) => {
  const NOTE = "First line of the tutor's note.\nSecond line, which used to be cut off.\nThird line: the end of the note.";
  const COMMENT = "Comment line one.\nComment line two.\nComment line three.";
  const own = (await uploadBook(project, BOOK_PAGES.map((p) => [...p, "An own copy for the margin test."]), "lines.pdf")).id; // its own book: the other tests' highlights stay theirs
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${own}?page=1`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.fill("#tutor-input", "Annotate this");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  const ann = await t.call("annotate", { source: own, items: [{ kind: "margin_note", at: { page: 1, quote: "magical things a program can do" }, text: NOTE }] });
  expect(ann.result.ok).toBe(true);
  const fully = (sel: string) => page.locator(sel).evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { text: (e as HTMLElement).innerText, clipped: e.scrollHeight > e.clientHeight + 1, h: r.height };
  });
  // a card in the margin (wide pane) or a marker in the page's margin (narrow): either way all three lines on a click
  const card = page.locator("[data-margin-note]").first();
  await expect(card).toBeVisible();
  await card.click();
  if (await card.getAttribute("data-marker")) {
    const p = await fully("[data-marker-text]");
    expect(p.text).toBe(NOTE);
    expect(p.clipped).toBe(false);
  } else {
    await expect(card).toHaveAttribute("data-open", "");
    const p = await fully(`[data-margin-note] [data-card-text]`);
    expect(p.text).toBe(NOTE);
    expect(p.clipped).toBe(false);
    expect(p.h).toBeGreaterThan(40); // three lines, not one
  }
  // a comment of three lines (Shift+Enter): the comment box shows it whole when opened again from its card
  await page.keyboard.press("Escape");
  await selectText(page, 1, "it is also legal for a function to call itself");
  await page.click("#sel-comment");
  await page.fill("#comment-input", COMMENT);
  await page.keyboard.press("Enter");
  await expect(page.locator("#note-box")).toHaveCount(0);
  const opener = page.locator("[data-comment-card], [data-marker='comment']").first();
  await expect(opener).toBeVisible();
  await opener.click();
  await expect(page.locator("#comment-input")).toHaveValue(COMMENT);
  const box = await fully("#comment-input");
  expect(box.clipped, "the comment box shows every line").toBe(false);
  expect(box.h).toBeGreaterThan(50);
});

test("keyboard fallback (no shell): the visual viewport's hidden bottom lifts the step pill", async ({ page }) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}?page=1`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.keyboard.press("/");
  await page.fill("#tutor-input", "Walk me through this page");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  t.emit("chat_done", { chat_id: "c1", turn_id: "t1", message: { id: "m1", role: "assistant", turn_id: "t1", text: "Step one.", walkthrough: { active: true, step: 1, total: 3, title: "The start" } } });
  await expect(page.locator("#walk-pill")).toBeVisible();
  // a browser that overlays its keyboard shrinks the visual viewport, not the layout viewport
  const vh = await page.evaluate(() => innerHeight);
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => innerHeight - 300 });
    vv.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => { const b = (await page.locator("#walk-pill").boundingBox())!; return b.y + b.height; }).toBeLessThanOrEqual(vh - 300 - 8);
});

test("stored chats: step presses as dividers (older chats too), no header on the ending message, chat_title renames", async ({ page }) => {
  const t = await fakeTutor(page);
  const stored = [
    { id: "u1", role: "user", text: "Walk me through this", turn_id: "t1" },
    { id: "a1", role: "assistant", turn_id: "t1", text: "Step one.", walkthrough: { active: true, step: 1, total: 2, title: "Calling itself" }, tools: [{ name: "use_skill", args: { name: "walkthrough" }, status: "done", offset: 0 }, { name: "suggest_replies", args: { replies: ["Why?"] }, status: "done", offset: 9 }] },
    { id: "u2", role: "user", text: "Next", turn_id: "t2", walkthrough: "next", to: { active: true, step: 2, total: 2, title: "Base case" } },
    { id: "a2", role: "assistant", turn_id: "t2", text: "Step two.", walkthrough: { active: true, step: 2, total: 2, title: "Base case" } },
    { id: "u3", role: "user", text: "Stop", turn_id: "t3", walkthrough: "exit" }, // stored by an older server: no `to`
    { id: "a3", role: "assistant", turn_id: "t3", text: "We stopped at step 2.", walkthrough: { active: false, step: 2, total: 2 } },
  ];
  let title = "Walk me through this";
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) => r.fulfill({ json: [{ id: "c1", title, source, updated: "2026-12-05T10:00:00Z" }] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title, messages: stored } }));
  await page.goto(`/p/${project}/read/${source}`);
  await page.click("#chat-history");
  await page.click('[data-chat="c1"]');
  await expect(page.locator("#chat-title")).toHaveText("Walk me through this");
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  await expect(page.locator('[data-role="control"]')).toHaveText(["→ Step 2 · Base case", "Walkthrough ended"]);
  const answers = page.locator('[data-role="assistant"]');
  await expect(answers.nth(0).locator("[data-step]")).toContainText("Step 1 of 2");
  await expect(answers.nth(1).locator("[data-step]")).toContainText("Step 2 of 2");
  await expect(answers.nth(2).locator("[data-step]")).toHaveCount(0); // the message that ends it has no step header
  await expect(page.locator("[data-tool-group]")).toHaveCount(0); // use_skill and suggest_replies are not shown
  // the memory model named the chat
  title = "Recursion step by step";
  t.emit("chat_title", { chat_id: "c1", title });
  await expect(page.locator("#chat-title")).toHaveText("Recursion step by step");
});

test("long reference chips wrap inside the panel and clamp their text", async ({ page }) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#tutor")).toBeVisible();
  await page.fill("#tutor-input", "Where?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  const long = "The setup — Thinking About Data Systems, Reliability, Scalability and Maintainability of applications in practice";
  const text = `See [${long}](lh://source/${source}?page=2&q=${encodeURIComponent("The bottom of the stack")}) and [${"x".repeat(50)}](lh://source/${source}?page=3).`;
  t.emit("chat_done", { chat_id: "c1", turn_id: "t1", message: { id: "m1", role: "assistant", turn_id: "t1", text } });
  const chips = page.locator('[data-role="assistant"] a.lh-chip');
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toHaveText(/…$/);
  await expect(chips.first()).toHaveAttribute("title", new RegExp(`^${long}`));
  const panel = (await page.locator("#chat").boundingBox())!;
  for (const c of await chips.all()) {
    for (const r of await c.evaluate((el) => [...el.getClientRects()].map((x) => ({ left: x.left, right: x.right })))) {
      expect(r.left).toBeGreaterThanOrEqual(panel.x - 1);
      expect(r.right).toBeLessThanOrEqual(panel.x + panel.width + 1);
    }
  }
  expect(await page.locator("#chat").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("get_view_state: visible regions and the clicked highlight (active_annotation)", async ({ page }) => {
  const quote = "it is also legal for a function to call itself";
  const a = await api();
  await a.post(`/api/p/${project}/records/annotations/${source}.jsonl`, { data: { op: "add", id: "ann_view1", record: { kind: "highlight", color: "green", anchor: { page: 1, quote }, comment: "the key idea", created: new Date().toISOString(), author: "you" } } });
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}?page=1`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await page.locator("[data-page-input]").fill("1");
  await page.keyboard.press("Enter");
  const hl = page.locator('[data-hl="ann_view1"]').first();
  await expect(hl).toBeVisible();

  let vs = (await t.call("get_view_state", {})).result;
  expect(vs.active_annotation).toBeUndefined();
  const first = vs.visible.find((v: any) => v.page === vs.page);
  expect(first.top).toBeGreaterThanOrEqual(0);
  expect(first.bottom).toBeGreaterThan(first.top);
  expect(first.bottom).toBeLessThanOrEqual(1);

  // click the highlight: it becomes the active one (also after its box closes)
  const box = (await hl.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator("#note-box")).toBeVisible();
  vs = (await t.call("get_view_state", {})).result;
  expect(vs.active_annotation).toEqual({ id: "ann_view1", quote, comment: "the key idea", page: 1 });
  await page.keyboard.press("Escape");
  await expect(page.locator("#note-box")).toHaveCount(0);
  expect((await t.call("get_view_state", {})).result.active_annotation?.id).toBe("ann_view1");

  // a click elsewhere clears it
  await page.locator("[data-viewer]").click({ position: { x: 5, y: 5 } });
  await page.mouse.move(0, 0);
  expect((await t.call("get_view_state", {})).result.active_annotation).toBeUndefined();
});

test("chat against the real server without an API key: not configured", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#tutor")).toBeVisible();
  await expect(page.locator("#tutor-not-configured")).toBeVisible();
  await page.fill("#tutor-input", "Hello?");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-chat-error="not_configured"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#chat-send")).toBeVisible(); // the turn is over (chat_done followed)
});

test("chat: streaming follows the bottom only until the reader scrolls up; Latest jumps back", async ({ page }) => {
  const t = await fakeTutor(page);
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#tutor")).toBeVisible();
  await page.fill("#tutor-input", "Explain recursion at length.");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  const base = { chat_id: "c1", turn_id: "t1" };
  const para = (i: number) => `Paragraph ${i}: a function that calls itself needs a base case, or the stack keeps growing until it overflows.\n\n`;
  const list = page.locator("#chat");
  const gap = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  for (let i = 1; i <= 25; i++) t.emit("chat_delta", { ...base, text: para(i) });
  await expect(page.locator("[data-streaming]")).toContainText("Paragraph 25");
  await expect.poll(gap).toBeLessThan(48); // at the bottom: it follows
  await expect(page.locator("#chat-latest")).toHaveCount(0);

  // the reader scrolls up to read: new tokens don't pull them down
  await list.evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(page.locator("#chat-latest")).toBeVisible();
  for (let i = 26; i <= 40; i++) t.emit("chat_delta", { ...base, text: para(i) });
  await expect(page.locator("[data-streaming]")).toContainText("Paragraph 40");
  await page.waitForTimeout(300);
  expect(await list.evaluate((el) => el.scrollTop)).toBe(0);

  // Latest jumps back and following resumes
  await page.click("#chat-latest");
  await expect.poll(gap).toBeLessThan(48);
  await expect(page.locator("#chat-latest")).toHaveCount(0);
  for (let i = 41; i <= 45; i++) t.emit("chat_delta", { ...base, text: para(i) });
  await expect(page.locator("[data-streaming]")).toContainText("Paragraph 45");
  await expect.poll(gap).toBeLessThan(48);
});

test("chat: selecting part of a tutor answer quotes it into the next message", async ({ page }) => {
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator("#tutor")).toBeVisible();
  await page.fill("#tutor-input", "What stops recursion?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  t.emit("chat_done", { chat_id: "c1", turn_id: "t1", message: { id: "m9", role: "assistant", turn_id: "t1", text: "A base case stops the recursion before the stack overflows." } });
  const answer = page.locator('[data-role="assistant"][data-msg-id="m9"]');
  await expect(answer).toContainText("A base case stops");
  await answer.evaluate((el) => {
    const node = [...el.querySelectorAll("*")].map((n) => n.firstChild).find((n) => n?.nodeType === 3 && n.textContent!.includes("base case")) as Text;
    const i = node.textContent!.indexOf("base case");
    const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + "base case".length);
    const s = document.getSelection()!; s.removeAllRanges(); s.addRange(r);
  });
  await page.click("#chat-quote");
  await expect(page.locator("#quote-tray [data-quote-card]")).toContainText("From the tutor's answer");
  await page.fill("#tutor-input", "Why?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(2);
  expect(t.sent[1].payload.quotes).toMatchObject([{ from: "tutor", quote: "base case", message_id: "m9" }]);
});
