// Live, opt-in (LH_LIVE_KIMI=1): the notebooks feature end to end through the real web app, with the tutor on Kimi
// (OpenRouter; real money, a few cents) and the sandbox runner. The test server needs the key and the model in its
// environment, e.g. (keys never printed):
//   set -a; . /path/to/.env; set +a; LH_PORT=8951 LH_SANDBOX_IMAGE=learnhub-sandbox:pytest \
//     LEARNHUB_TUTOR_MODEL=moonshotai/kimi-k3.1-pro ./scripts/test-server.sh &
//   LH_LIVE_KIMI=1 LH_PORT=8951 npx playwright test notebooks-kimi-live --project chromium
// Screenshots go to LH_LIVE_SHOTS (default: a temp dir, printed). Chat asks for a notebook → a job card goes live →
// the jobs panel has its log → done: the card becomes the notebook → its tab (the editor from the notebook host)
// shows the stored outputs → run all → the plot renders → "switch it to log scale" → an edit card, and the open
// editor gets the change.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api, newProject, paletteRun } from "./env";
import { NB_ORIGIN, stopSessions } from "./nbenv";

test.skip(process.env.LH_LIVE_KIMI !== "1", "live Kimi test (LH_LIVE_KIMI=1)");
test.describe.configure({ timeout: 20 * 60_000 });
test.use({ actionTimeout: 60_000 });

const SHOTS = process.env.LH_LIVE_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), "lh-kimi-ui-"));
fs.mkdirSync(SHOTS, { recursive: true });
const frameOf = (page: Page) => page.frameLocator("[data-nb-frame]:visible");
const plots = (page: Page) => frameOf(page).locator("img[src^='data:image'], img[src*='/@file/'], .vega-embed svg, .js-plotly-plot");
const costToday = async () => (await (await (await api()).get("/api/tutor")).json()).costs?.today ?? null;
const turnOver = (page: Page) => expect(page.locator("#chat-send")).toBeVisible({ timeout: 5 * 60_000 });

let project = "";
test.beforeAll(async () => { project = await newProject("Kimi notebooks"); });
test.afterAll(async () => { if (project) await stopSessions(project); });

test("Kimi builds a notebook from chat, the learner runs it, the tutor switches its plot to log scale", async ({ page }) => {
  const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });
  const before = await costToday();
  console.log(`screenshots: ${SHOTS}`);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`/p/${project}`);
  await expect(page.locator("#tutor-input")).toBeVisible();
  await page.fill("#tutor-input", "Make me a small notebook comparing PageRank and eigenvector centrality on the karate-club graph with a bar plot.");
  await page.keyboard.press("Enter");

  // the job card appears and goes live
  const card = page.locator("[data-job-card]").first();
  await expect(card).toBeVisible({ timeout: 4 * 60_000 });
  const jobId = (await card.getAttribute("data-job-card"))!;
  await expect(card).toHaveAttribute("data-job-status", /queued|running|done/);
  await turnOver(page);
  // the answer doesn't link the notebook before it is built (the card carries it)
  const status = await card.getAttribute("data-job-status");
  const answer = (await page.locator("#chat").innerText());
  const early = status !== "done" ? await page.locator("#chat .lh-chip[data-lh^='lh://notebook']").count() : 0;
  console.log(`job ${jobId} ${status} when the answer ended; notebook links in the answer: ${early}`);
  await shot("1-chat-job-card");

  // the jobs panel: the job with its log (⌘K from outside the chat's input)
  await page.locator("#tutor-input").blur();
  await page.locator("#project-home").click({ position: { x: 5, y: 5 } });
  await paletteRun(page, "jobs", "jobs.open");
  const row = page.locator(`[data-jobs-panel] [data-job="${jobId}"]`);
  await expect(row).toBeVisible();
  await row.locator("button[aria-expanded]").first().click();
  await expect(row.locator("[data-job-log]")).toContainText(/building|writing|running/, { timeout: 3 * 60_000 });
  await shot("2-jobs-panel-log");
  await page.keyboard.press("Escape");

  // the job finishes: the card is the notebook now
  await expect(page.locator(`[data-job-card="${jobId}"]`).first()).toHaveAttribute("data-job-status", /done|failed|cancelled/, { timeout: 12 * 60_000 });
  await expect(page.locator(`[data-job-card="${jobId}"]`).first()).toHaveAttribute("data-job-status", "done");
  const job = await (await (await api()).get(`/api/p/${project}/jobs/${jobId}`)).json();
  console.log(`job: ${job.status} ok=${job.result?.ok} runs=${job.result?.runs} cost=$${job.cost_usd} notebook=${job.result?.notebook}`);
  const nbPath = job.result.notebook as string;
  const att = page.locator(`[data-nb-attachment="${nbPath}"]`).first();
  await expect(att).toBeVisible();
  await shot("3-card-became-notebook");
  expect(early).toBe(0);

  // open it: the editor from the notebook host, the stored outputs (stale) before anything runs
  await att.click();
  await expect(page.locator(`[data-notebook="${nbPath}"][data-nb-phase=ready]`)).toBeVisible({ timeout: 90_000 });
  expect((await page.locator("[data-nb-frame]:visible").getAttribute("src"))!.startsWith(`${NB_ORIGIN}/api/p/${project}/nb/`)).toBe(true);
  await expect(plots(page).first()).toBeVisible({ timeout: 60_000 });
  await plots(page).first().scrollIntoViewIfNeeded();
  await shot("4-notebook-stored-outputs");

  // run all: marimo's floating "Run all stale cells" button (the run button outside every cell), until nothing is stale
  const runStale = frameOf(page).locator("xpath=//*[@data-testid='run-button'][not(ancestor::*[@data-cell-id])]");
  const stale = frameOf(page).locator("[data-testid=run-button].yellow"); // marimo marks stale cells' run buttons yellow
  await expect(runStale).toHaveClass(/yellow/, { timeout: 60_000 });
  // a click before marimo's kernel connection is up does nothing: click again until nothing is stale
  await expect(async () => {
    if (/yellow/.test((await runStale.getAttribute("class")) ?? "")) await runStale.click();
    await expect(stale).toHaveCount(0, { timeout: 30_000 });
  }).toPass({ timeout: 4 * 60_000 });
  await expect(plots(page).first()).toBeVisible({ timeout: 60_000 });
  await plots(page).first().scrollIntoViewIfNeeded();
  await shot("5-notebook-ran");

  // the tutor looks at the plot and switches it to log scale: an edit card, and the open editor gets the change
  const code = () => frameOf(page).locator(".cm-content").allInnerTexts().then((t) => t.join("\n"));
  const codeBefore = await code();
  await page.fill("#tutor-input", "Look at the plot and switch it to log scale.");
  await page.keyboard.press("Enter");
  const edit = page.locator(`[data-nb-card="${nbPath}"]`).first();
  await expect(edit).toBeVisible({ timeout: 6 * 60_000 });
  await turnOver(page);
  const LOG = /yscale\(\s*["']log|xscale\(\s*["']log|log\s*=\s*True|log_[xy]|semilog|loglog|LogScale|LogLocator/;
  expect(LOG.test(codeBefore)).toBe(false);
  await expect.poll(async () => LOG.test(await code()), { timeout: 60_000 }).toBe(true);
  await shot("6-edit-card-editor-reloaded");
  const lines = (await code()).split("\n").filter((l) => LOG.test(l));
  console.log(`editor lines with "log": ${JSON.stringify(lines.slice(0, 5))}`);
  console.log(`first answer: ${JSON.stringify(answer.slice(0, 600))}`);
  console.log(`cost today: before $${before}, after $${await costToday()}`);
});
