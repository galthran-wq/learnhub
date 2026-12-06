// Tabs (spec 12): ⌘K opens files as tabs (or switches), close, reorder by drag, split by dragging a tab onto the
// content, hotkeys and the iPad's bridge messages, reload restores the tabs and the split, links reuse tabs.
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { getFile, newProject, putFile, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
const BOOK = "Recursion for testers";
const Q3 = "Write a function that prints a string n times";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  await putFile(project, "notes/recursion/plan.md", `---\ntitle: Study plan\n---\n\nStart with the exercise on [p. 3](lh://source/${source}?page=3&q=${encodeURIComponent(Q3)}).\n`, "text/markdown");
  await putFile(project, "notes/ideas.md", "---\ntitle: Ideas\n---\n\nSome ideas.\n", "text/markdown");
  await putFile(project, "maps/plan.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Plan", elements: [{ type: "rectangle", id: "r1", x: 0, y: 0, width: 200, height: 60, label: { text: "box" } }] }), "application/json");
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("lh.t")) { localStorage.clear(); sessionStorage.setItem("lh.t", "1"); } });
});

const titles = (page: Page) => page.locator("[data-tab-title]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabTitle));
const tab = (page: Page, title: string) => page.locator(`[data-tab-title="${title}"]`);
const active = (page: Page) => page.locator('[data-tab-title][aria-selected="true"]').getAttribute("data-tab-title");
async function palette(page: Page, q: string, title: string) {
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[data-palette] input").fill(q);
  await page.locator(`[data-palette] [data-switch="${title}"]`).first().click();
  await expect(page.locator("[data-palette]")).toHaveCount(0);
}
async function dragTo(page: Page, from: Locator, x: number, y: number, during?: () => Promise<void>) {
  const b = (await from.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 12, b.y + b.height / 2 + 2, { steps: 3 });
  await page.mouse.move(x, y, { steps: 10 });
  await during?.();
  await page.mouse.up();
}
const bridge = (page: Page, type: string, payload: unknown) => page.evaluate(([type, payload]) => window.lhBridge!.receive({ id: "n1", type: type as string, payload }), [type, payload] as const);

test("tabs: ⌘K opens or switches, hotkeys and bridge messages select, drag reorders, × and Alt+W close", async ({ page }, info) => {
  await page.goto(`/p/${project}`);
  await expect(page.locator("#tabbar")).toBeVisible();
  await expect(page.locator("[data-tab-home]")).toHaveAttribute("aria-selected", "true");
  expect(await titles(page)).toEqual([]);

  await palette(page, "recursion", BOOK);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/read/${source}`));
  await palette(page, "study", "Study plan");
  await expect(page.locator("#note-title")).toHaveValue("Study plan");
  expect(await titles(page)).toEqual([BOOK, "Study plan"]);
  // the book again: its tab, not a second one
  await palette(page, "recursion", BOOK);
  expect(await titles(page)).toEqual([BOOK, "Study plan"]);
  expect(await active(page)).toBe(BOOK);
  // a new tab goes after the current one
  await palette(page, "plan", "Plan");
  await expect(page.locator("[data-map-canvas]")).toBeVisible({ timeout: 30_000 });
  expect(await titles(page)).toEqual([BOOK, "Plan", "Study plan"]);
  // the palette lists commands with their hotkeys
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[data-palette] input").fill("split");
  await expect(page.locator('[data-palette] [data-command="tab.split"] kbd')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-palette]")).toHaveCount(0);

  // Alt+1–9 (9 = last), Alt+[ / Alt+] wrap
  await page.keyboard.press("Alt+1");
  await expect.poll(() => active(page)).toBe(BOOK);
  await page.keyboard.press("Alt+9");
  await expect.poll(() => active(page)).toBe("Study plan");
  await page.keyboard.press("Alt+BracketLeft");
  await expect.poll(() => active(page)).toBe("Plan");
  await page.keyboard.press("Alt+BracketRight");
  await page.keyboard.press("Alt+BracketRight");
  await expect.poll(() => active(page)).toBe(BOOK);
  await expect(page).toHaveURL(new RegExp(`/read/${source}`));
  // the iPad shell's forwarded shortcuts
  await bridge(page, "tab_select", { index: 2 });
  await expect.poll(() => active(page)).toBe("Plan");
  await bridge(page, "tab_step", { dir: -1 });
  await expect.poll(() => active(page)).toBe(BOOK);
  await bridge(page, "tab_select", { index: 9 });
  await expect.poll(() => active(page)).toBe("Study plan");

  // drag "Study plan" to the front of the bar
  const first = (await tab(page, BOOK).boundingBox())!;
  await dragTo(page, tab(page, "Study plan"), first.x + 6, first.y + first.height / 2, async () => {
    await expect(page.locator("[data-drop-mark]")).toBeVisible();
    await expect(page.locator("[data-drag-ghost]")).toContainText("Study plan");
  });
  expect(await titles(page)).toEqual(["Study plan", BOOK, "Plan"]);
  await page.screenshot({ path: `${SCREENS}/tabs-${info.project.name}.png` });

  // × on a tab that isn't shown; Alt+W on the shown one: its side shows the tab used before it
  await tab(page, "Plan").hover();
  await tab(page, "Plan").locator("[data-tab-close]").click();
  expect(await titles(page)).toEqual(["Study plan", BOOK]);
  await page.keyboard.press("Alt+1");
  await expect.poll(() => active(page)).toBe("Study plan");
  await page.keyboard.press("Alt+KeyW");
  expect(await titles(page)).toEqual([BOOK]);
  await expect.poll(() => active(page)).toBe(BOOK);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  // Alt+W on the last tab: Home
  await page.keyboard.press("Alt+KeyW");
  expect(await titles(page)).toEqual([]);
  await expect(page.locator("[data-tab-home]")).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(new RegExp(`/p/${project}$`));
});

test("split: drag a tab onto the right half, tabs go to the focused side, links open in the other side, reload restores", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await palette(page, "study", "Study plan");
  await expect(page.locator("[data-pane]")).toHaveCount(1);

  // drag the book's tab onto the right half
  const main = (await page.locator("#workspace main").boundingBox())!;
  await dragTo(page, tab(page, BOOK), main.x + main.width * 0.75, main.y + 300, async () => {
    await expect(page.locator('[data-drop-side="1"]')).toBeVisible();
  });
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "note");
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "source");
  await expect(tab(page, BOOK)).toHaveAttribute("data-side", "1");
  await expect(tab(page, "Study plan")).toHaveAttribute("data-side", "0");

  // a link in the note opens in the other side (the book's tab), not in place and not a new tab
  await page.locator('[data-pane="0"] a[href^="lh://source"]').click();
  await expect(page.locator('[data-pane="1"] [data-page-input]')).toHaveValue("3");
  await expect(page.locator('[data-pane="1"] [data-spot]').first()).toBeVisible();
  await expect(page.locator('[data-pane="0"] #note-title')).toHaveValue("Study plan");
  expect(await titles(page)).toEqual([BOOK, "Study plan"]);

  // the focused side (left: the note was clicked) gets what the palette opens; a tab click shows it there too
  await page.locator('[data-pane="0"] #note-title').click();
  await palette(page, "ideas", "Ideas");
  await expect(page.locator('[data-pane="0"] #note-title')).toHaveValue("Ideas");
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "source");
  await tab(page, "Study plan").click();
  await expect(page.locator('[data-pane="0"] #note-title')).toHaveValue("Study plan");
  // a tab already on the other side just takes the focus
  await tab(page, BOOK).click();
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-focused", "");
  await expect(page.locator('[data-pane="0"] #note-title')).toHaveValue("Study plan");

  // the divider
  const w0 = (await page.locator('[data-pane="0"]').boundingBox())!.width;
  const d = (await page.locator("#pane-divider").boundingBox())!;
  await page.mouse.move(d.x + 1, d.y + 300);
  await page.mouse.down();
  await page.mouse.move(d.x - 200, d.y + 300, { steps: 5 });
  await page.mouse.up();
  const w1 = (await page.locator('[data-pane="0"]').boundingBox())!.width;
  expect(w0 - w1).toBeGreaterThan(150);
  await page.screenshot({ path: `${SCREENS}/tabs-split-${info.project.name}.png` });

  // reload: same tabs, same split, same focus, the book at p. 3
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  expect(await titles(page)).toEqual([BOOK, "Study plan", "Ideas"]);
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "note");
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "source");
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-focused", "");
  await expect(page.locator('[data-pane="1"] [data-page-input]')).toHaveValue("3");
  expect(Math.abs((await page.locator('[data-pane="0"]').boundingBox())!.width - w1)).toBeLessThan(40);

  // swap, then close a side: back to one, the tab stays open
  await page.click('#pane-divider [data-swap]');
  await expect(page.locator('[data-pane="0"]')).toHaveAttribute("data-pane-kind", "source");
  await page.click('#pane-divider [data-close-pane]');
  await expect(page.locator("[data-pane]")).toHaveCount(1);
  expect(await titles(page)).toEqual([BOOK, "Study plan", "Ideas"]);
  // Alt+\ splits again (the other side shows the tab used last)
  await page.keyboard.press("Alt+Backslash");
  await expect(page.locator("[data-pane]")).toHaveCount(2);
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute("data-pane-kind", "note");
  await page.keyboard.press("Alt+Backslash");
  await expect(page.locator("[data-pane]")).toHaveCount(1);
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

test("links reuse tabs: a note's link, the tutor's navigate; get_view_state follows the focused tab; back to the note", async ({ page }) => {
  const call = await fakeTutor(page);
  await page.goto(`/p/${project}/notes/recursion/plan`);
  await expect(page.locator("#note-title")).toHaveValue("Study plan");
  expect(await titles(page)).toEqual(["Study plan"]);

  // the tutor's navigate opens the book as a new tab
  const r1 = await call("navigate", { source, page: 2, quote: "Every time a function gets called" });
  expect(r1.ok).toBe(true);
  await expect(page.locator("[data-page-input]")).toHaveValue("2");
  expect(await titles(page)).toEqual(["Study plan", BOOK]);
  expect((await call("get_view_state", {})).result).toMatchObject({ source, page: 2 });

  // back on the note, its link reuses the book's tab; the back pill returns to the note's tab
  await tab(page, "Study plan").click();
  expect((await call("get_view_state", {})).result).toMatchObject({ source: null, view: "note", path: "notes/recursion/plan.md" });
  await page.locator('a[href^="lh://source"]').click();
  await expect(page.locator("[data-page-input]")).toHaveValue("3");
  expect(await titles(page)).toEqual(["Study plan", BOOK]);
  await expect(page.locator("#return-go")).toContainText("Back to Study plan");
  await page.click("#return-go");
  await expect(page.locator("#note-title")).toHaveValue("Study plan");
  expect(await active(page)).toBe("Study plan");

  // navigate again while the note is shown: the same book tab, now at p. 1
  await call("navigate", { source, page: 1, quote: "It is legal for one function to call another" });
  await expect(page.locator("[data-page-input]")).toHaveValue("1");
  expect(await titles(page)).toEqual(["Study plan", BOOK]);
  expect(await active(page)).toBe(BOOK);
});

test("a note edited, left for another tab while its save is slow, and reopened: the latest text, no false conflict", async ({ page }) => {
  await putFile(project, "notes/slow.md", "---\ntitle: Slow save\n---\n\nFirst line.\n", "text/markdown");
  await page.goto(`/p/${project}`);
  await palette(page, "Slow save", "Slow save");
  const ed = page.locator("[data-note-editor]");
  await expect(ed).toContainText("First line.");
  await palette(page, "Ideas", "Ideas");
  await tab(page, "Slow save").click();
  await expect(ed).toContainText("First line.");
  // every write of this note takes 1.5 s: the flush on leave is still in flight when the tab comes back
  await page.route(/\/file\/notes\/slow\.md$/, async (route) => {
    if (route.request().method() === "PUT") await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await ed.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Second part.");
  await tab(page, "Ideas").click(); // unmounts the note: its last edit is saved on the way out
  await tab(page, "Slow save").click();
  // typing on as soon as the note shows (before any live refresh could catch up)
  await expect(ed).toContainText("First line.");
  await ed.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Third part.");
  await expect(ed).toContainText("Second part. Third part."); // it opened with the latest text, not the older one
  await expect(page.locator("[data-save-state=idle]")).toBeAttached({ timeout: 10_000 });
  await expect(page.locator("#note-conflict")).toHaveCount(0);
  await expect.poll(async () => (await getFile(project, "notes/slow.md")) ?? "").toContain("Second part. Third part.");
});
