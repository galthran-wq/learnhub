// Notebooks (spec 13) against the real API, the sandbox runner and marimo (scripts/test-server.sh): a notebook opens
// as a tab with marimo's editor from the notebook host (its own origin), the stored outputs show until a cell runs,
// closing the tab stops the session; the jobs panel, the tab bar's indicator, Home's Notebooks, chat cards and links.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { api, newProject, paletteRun, SCREENS } from "./env";
import { DEMO, marimo, NB_ORIGIN, runNotebook, sessionOf, stopSessions, writeNotebook } from "./nbenv";

let project = "";
test.beforeAll(async () => {
  project = await newProject();
  await writeNotebook(project, "demo", DEMO, "Demo");
  await runNotebook(project, "demo"); // stored outputs: shown (stale) when the editor opens
});
test.afterEach(async () => { await stopSessions(project); });

const frameOf = (page: Page) => page.frameLocator("[data-nb-frame]:visible");
const answer = (page: Page) => frameOf(page).locator("text=/answer 42 \\(draw \\d+\\)/").first();

test("a notebook tab: marimo's editor from the notebook host, stored outputs, run a cell, close stops the session", async ({ page }) => {
  await page.goto(`/p/${project}/notebooks/demo`);
  const iframe = page.locator("[data-nb-frame]");
  await expect(iframe).toBeVisible();
  // the editor comes from the notebook host, sandboxed, never with top navigation
  const src = await iframe.getAttribute("src");
  expect(src!.startsWith(`${NB_ORIGIN}/api/p/${project}/nb/`)).toBe(true);
  expect(await iframe.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-downloads allow-popups allow-forms allow-modals");
  await expect(page.locator(`[data-tab-title="Demo"]`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/p/${project}/notebooks/demo$`));
  // the stored outputs of the last run show before anything runs
  await expect(answer(page)).toBeVisible({ timeout: 30_000 });
  const before = (await answer(page).textContent())!;
  const frame = page.frames().find((f) => f.url().startsWith(NB_ORIGIN))!;
  expect(new URL(frame.url()).search).toBe(""); // the token was dropped from the URL
  // marimo's file name / sandbox path is hidden
  await expect(frameOf(page).locator("#filename-input, [data-testid=filename-input]")).toHaveCount(0).catch(async () =>
    expect(frameOf(page).locator("#filename-input, [data-testid=filename-input]").first()).toBeHidden());
  await page.screenshot({ path: `${SCREENS}/notebook-open.png` });

  // run the stale cells (marimo's own button): a fresh draw replaces the stored output
  await frameOf(page).locator("[data-testid=run-button]:enabled").last().click();
  await expect.poll(async () => (await answer(page).textContent()) ?? "", { timeout: 30_000 }).not.toBe(before);

  // the session belongs to this tab; closing the tab stops it
  const s = await sessionOf(project, "demo");
  expect(s?.state).toBe("running");
  await page.locator(`[data-tab-title="Demo"] [data-tab-close]`).click();
  await expect.poll(() => sessionOf(project, "demo"), { timeout: 20_000 }).toBeNull();
});

test("the editor's page and api are refused on the app's own origin", async ({ page }) => {
  await page.goto(`/p/${project}/notebooks/demo`);
  await expect(answer(page)).toBeVisible({ timeout: 30_000 });
  const path = new URL((await page.locator("[data-nb-frame]").getAttribute("src"))!).pathname;
  const a = await api();
  expect((await a.get(path)).status()).toBe(404); // the app's host never serves the proxy
  // and the notebook host serves nothing but the proxy (the learner's app cookie is no use there)
  const r = await page.request.get(`${NB_ORIGIN}/api/projects`);
  expect(r.status()).toBe(404);
});

test("jobs: the tab bar's indicator, the panel with a live log, cancel", async ({ page }) => {
  await writeNotebook(project, "slow", marimo("Slow", [{ code: "import time\nprint('working', flush=True)\ntime.sleep(25)" }]), "Slow");
  await page.goto(`/p/${project}`);
  await expect(page.locator("#project-home")).toBeVisible();
  await expect(page.locator("[data-jobs-indicator]")).toHaveCount(0); // nothing runs: nothing shows
  const job = await runNotebook(project, "slow", false);
  const ind = page.locator("[data-jobs-indicator]");
  await expect(ind).toBeVisible();
  await expect(ind).toContainText("1");
  // ⌘K → Jobs
  await paletteRun(page, "jobs", "jobs.open");
  const panel = page.locator("[data-jobs-panel]");
  await expect(panel).toBeVisible();
  const row = panel.locator(`[data-job="${job.id}"]`);
  await expect(row).toHaveAttribute("data-job-status", /queued|running/);
  await expect(row).toContainText("Run notebook slow");
  await row.locator("button[aria-expanded]").click();
  await expect(row.locator("[data-job-log]")).toContainText("started");
  await page.screenshot({ path: `${SCREENS}/jobs-panel.png` });
  await row.locator("[data-job-cancel]").click();
  await expect(row).toHaveAttribute("data-job-status", "cancelled");
  await expect(row.locator("[data-job-log]")).toContainText("cancelled");
  await expect(ind).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  // the indicator opens the panel too
  await runNotebook(project, "slow", false);
  await ind.click();
  await expect(panel).toBeVisible();
  await panel.locator("[data-job-status=running], [data-job-status=queued]").first().locator("button[aria-expanded]").click();
  await panel.locator("[data-job-cancel]").first().click();
  await expect(ind).toHaveCount(0);
});

test("Home lists notebooks; New notebook creates one and opens it", async ({ page }) => {
  await page.goto(`/p/${project}`);
  const card = page.locator(`[data-notebook="notebooks/demo.py"]`);
  await expect(card).toBeVisible();
  await expect(card).toContainText("Demo");
  await page.click("#home-new");
  await page.locator("[role=menuitem]", { hasText: "New notebook" }).click();
  await page.locator("[role=dialog] input").fill("Graph basics");
  await page.locator("[role=dialog] button", { hasText: "Create" }).click();
  await expect(page.locator(`[data-tab-title="Graph basics"]`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/p/${project}/notebooks/graph_basics$`));
  await expect(page.locator(`[data-notebook="notebooks/graph_basics.py"][data-nb-phase=ready]`)).toBeVisible({ timeout: 30_000 });
  await expect(frameOf(page).locator("h1", { hasText: "Graph basics" }).first()).toBeVisible({ timeout: 30_000 }); // the template's heading
  await page.locator(`[data-tab-title="Graph basics"] [data-tab-close]`).click();
  await page.locator("[data-tab-home]").click();
  await expect(page.locator(`[data-notebook="notebooks/graph_basics.py"]`)).toBeVisible();
});

type Msg = { id: string; type?: string; payload?: any; ok?: boolean; result?: any };
async function fakeTutor(page: Page) {
  const sent: Msg[] = [];
  let route: WebSocketRoute | null = null;
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) => r.request().method() === "POST" ? r.fulfill({ json: { id: "c1", title: "New chat" } }) : r.fulfill({ json: [] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title: "Notebooks", messages: [] } }));
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      if (m.type === "chat_send") { sent.push(m); ws.send(JSON.stringify({ id: m.id, ok: true, result: { chat_id: "c1", turn_id: `t${sent.length}` } })); return; }
      server.send(raw);
    });
  });
  return { sent, emit: (type: string, payload: unknown) => route!.send(JSON.stringify({ id: "", type, payload })) };
}

test("chat: a job card follows the build and becomes the notebook; notebook cards and lh:// links open the tab", async ({ page }) => {
  await writeNotebook(project, "built", marimo("Built notebook", [{ code: "import time\ntime.sleep(6)\nprint('built')" }]), "Built notebook");
  const t = await fakeTutor(page);
  await page.goto(`/p/${project}`);
  await expect(page.locator("#tutor-input")).toBeVisible();
  await page.fill("#tutor-input", "Build me a notebook");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(1);
  expect(t.sent[0].payload.notebook).toBeUndefined(); // Home is focused: no notebook in the context

  // the tutor's start_notebook: a job card (stage 2 shape), kept live by the job's events
  const job = await runNotebook(project, "built", false);
  const base = { chat_id: "c1", turn_id: "t1" };
  const card = { type: "job", job_id: job.id, kind: "notebook_build", title: "Build notebook: Built", status: "queued", progress: null, cost_usd: 0, cost_cap_usd: 1,
    error: null, created: new Date().toISOString(), finished: null, notebook: "notebooks/built.py", link: "lh://notebook/notebooks/built.py" };
  t.emit("chat_tool", { ...base, name: "start_notebook", args: { title: "Built", goal: "x" }, status: "started", offset: 0 });
  t.emit("chat_tool", { ...base, name: "start_notebook", args: { title: "Built", goal: "x" }, status: "done", offset: 0, card, ref: { path: "notebooks/built.py" } });
  const jc = page.locator(`[data-job-card="${job.id}"]`);
  await expect(jc).toHaveAttribute("data-job-status", /queued|running/);
  await expect(jc).toContainText("Build notebook: Built");
  await jc.locator("[data-job-card-log]").click();
  await expect(jc.locator("[data-job-log]")).toContainText("started");
  await page.screenshot({ path: `${SCREENS}/chat-job-card.png` });
  // done: the card is the notebook now
  await expect(jc).toHaveAttribute("data-job-status", "done", { timeout: 60_000 });
  await expect(page.locator(`[data-nb-attachment="notebooks/built.py"]`)).toContainText("Built notebook");

  // the turn ends with an edit_notebook card (the learner's open edits won) and an lh:// link
  const nbCard = { type: "notebook", path: "notebooks/built.py", link: "lh://notebook/notebooks/built.py", edits: ["replaced cell 1"], applied: false, ok: true };
  t.emit("chat_done", { ...base, message: { id: "a1", role: "assistant", text: "It is ready: [Built](lh://notebook/built).", tools: [
    { name: "start_notebook", args: { title: "Built" }, status: "done", offset: 0, card: { ...card, status: "done", ok: true } },
    { name: "edit_notebook", args: { path: "notebooks/built.py" }, status: "done", offset: 0, card: nbCard },
  ] } });
  await expect(page.locator(`[data-nb-card="notebooks/built.py"][data-applied=false]`)).toContainText("Your open edits were kept");
  await page.locator(`.lh-chip[data-lh="lh://notebook/built"]`).click();
  await expect(page.locator(`[data-tab-title="Built notebook"]`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/p/${project}/notebooks/built$`));
  await expect(page.locator(`[data-notebook="notebooks/built.py"][data-nb-phase=ready]`)).toBeVisible({ timeout: 30_000 });

  // with a notebook tab focused, a message carries it as context
  await page.fill("#tutor-input", "Why does cell 1 sleep?");
  await page.keyboard.press("Enter");
  await expect.poll(() => t.sent.length).toBe(2);
  expect(t.sent[1].payload.notebook).toEqual({ path: "notebooks/built.py" });
  // the attachment opens the same tab (no second one)
  await page.locator(`[data-nb-attachment="notebooks/built.py"][data-job-card]`).click();
  await expect(page.locator(`[data-tab-title="Built notebook"]`)).toHaveCount(1);
});
