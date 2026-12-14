// GPU notebooks (docs/spec/14-gpu-notebooks.md) against the real API with a fake RunPod (scripts/test-server.sh:
// apps/server/tests/fake_runpod.py, whose pods run the real runner and marimo on 127.0.0.N): a notebook whose header
// asks for a GPU opens on a calm choice with the price; "Open on GPU" shows the starting state, then the editor with
// the cost meter; "Stop GPU" ends the pod. The jobs panel shows a GPU job's GPU, spend, pod status and output.
import { expect, test } from "@playwright/test";
import { api, newProject, SCREENS } from "./env";
import { DEMO, marimo, stopSessions, writeNotebook } from "./nbenv";

const HEADER = '# /// script\n# [tool.learnhub]\n# gpu = "RTX A4000"\n# ///\n';
let project = "";
test.beforeAll(async () => {
  project = await newProject();
  await writeNotebook(project, "gcn", HEADER + marimo("GCN on Cora", [{ code: "import os\nprint('on', os.environ.get('LEARNHUB_COMPUTE'))" }]), "GCN on Cora");
  await writeNotebook(project, "plain", DEMO, "Plain");
});
test.afterEach(async () => { await stopSessions(project); });

const pods = async () => (await (await (await api()).get("/api/gpu")).json()).pods as { status: string }[];

test("a GPU notebook offers CPU or GPU with the price; a CPU notebook opens at once", async ({ page }) => {
  await page.goto(`/p/${project}/notebooks/gcn`);
  const view = page.locator(`[data-notebook="notebooks/gcn.py"]`);
  await expect(view).toHaveAttribute("data-nb-phase", "choose");
  await expect(view.locator("[data-nb-open-cpu]")).toHaveText(/Open \(CPU\)/);
  await expect(view.locator("[data-nb-open-gpu]")).toHaveText("Open on GPU · ~$0.36/h");
  await expect(view).toContainText("RTX A4000");
  await expect(view.locator("[data-nb-frame]")).toHaveCount(0); // nothing started yet
  await page.screenshot({ path: `${SCREENS}/gpu-choice.png` });
  // CPU: the sandbox, as before
  await view.locator("[data-nb-open-cpu]").click();
  await expect(view).toHaveAttribute("data-nb-phase", "ready", { timeout: 30_000 });
  await expect(view).toHaveAttribute("data-nb-compute", "cpu");
  await expect(view.locator("[data-gpu-meter]")).toHaveCount(0);
  // a notebook without the header opens directly, no choice
  await page.goto(`/p/${project}/notebooks/plain`);
  const plain = page.locator(`[data-notebook="notebooks/plain.py"]`);
  await expect(plain).toHaveAttribute("data-nb-phase", "ready", { timeout: 30_000 });
  await expect(plain.locator("[data-nb-choice]")).toHaveCount(0);
});

test("Open on GPU: the starting state with time and cost, the editor with the meter, Stop GPU", async ({ page }) => {
  await page.goto(`/p/${project}/notebooks/gcn`);
  const view = page.locator(`[data-notebook="notebooks/gcn.py"]`);
  await view.locator("[data-nb-open-gpu]").click();
  await expect(view).toHaveAttribute("data-nb-phase", "gpu-starting");
  const starting = view.locator("[data-gpu-starting]");
  await expect(starting).toContainText("Starting a GPU…");
  await expect(starting.locator("[data-gpu-starting-meter]")).toContainText(/RTX A4000 · \d+:\d\d · \$0\.\d{3}/);
  await page.screenshot({ path: `${SCREENS}/gpu-starting.png` });
  await expect(view).toHaveAttribute("data-nb-phase", "ready", { timeout: 60_000 });
  await expect(view).toHaveAttribute("data-nb-compute", "gpu");
  await expect(view.locator("[data-nb-frame]")).toBeVisible();
  // the editor on the notebook host, from the pod
  const frame = page.frameLocator("[data-nb-frame]:visible");
  await expect(frame.locator("text=/LEARNHUB_COMPUTE/").first()).toBeVisible({ timeout: 30_000 });
  // run the cell (marimo's own button): it runs on the "pod" (the kernel sees LEARNHUB_COMPUTE=gpu); a click before
  // marimo's kernel is ready does nothing, so click until it ran
  await expect(async () => {
    await frame.locator("[data-testid=run-button]:enabled").last().click();
    await expect(frame.locator("text=/on gpu/").first()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 45_000 });
  const meter = view.locator("[data-gpu-meter]");
  await expect(meter).toContainText(/GPU · RTX A4000 · \$0\.\d{3}/);
  const first = await meter.locator("[data-gpu-cost]").textContent();
  await expect.poll(async () => meter.locator("[data-gpu-cost]").textContent(), { timeout: 20_000 }).not.toBe(first); // it ticks
  expect((await pods()).map((p) => p.status)).toEqual(["ready"]);
  await page.screenshot({ path: `${SCREENS}/gpu-meter.png` });
  await meter.locator("button").first().click();
  await expect(page.locator("[role=menu]")).toContainText("stops at $2.00 or after 10 min unused");
  await page.locator("[data-menu=gpu-stop]").click();
  await expect(view).toHaveAttribute("data-nb-phase", "ended", { timeout: 20_000 });
  await expect(view.locator("[data-nb-open-gpu]")).toBeVisible(); // the choice again
  await expect.poll(pods, { timeout: 20_000 }).toEqual([]);
});

test("cancel while the GPU starts ends its pod", async ({ page }) => {
  await page.goto(`/p/${project}/notebooks/gcn`);
  const view = page.locator(`[data-notebook="notebooks/gcn.py"]`);
  await view.locator("[data-nb-open-gpu]").click();
  await expect(view).toHaveAttribute("data-nb-phase", "gpu-starting");
  await view.locator("[data-gpu-cancel]").click();
  await expect(view).toHaveAttribute("data-nb-phase", "ended", { timeout: 20_000 });
  await expect.poll(pods, { timeout: 30_000 }).toEqual([]);
});

test("the jobs panel shows a GPU job's GPU, spend, pod status and its output", async ({ page }) => {
  const now = Date.now();
  const iso = (ms: number) => new Date(now - ms).toISOString();
  const job = {
    id: "job_0192f0000000aaaaaa", project, kind: "notebook_build", title: "Build notebook: GCN on Cora", status: "running", chat_id: null,
    params: { notebook: "gcn", gpu: "any" }, created: iso(300_000), started: iso(300_000), finished: null, cost_usd: 0.04, cost_cap_usd: 1,
    progress: "training on the GPU, 3 min", result: { notebook: "notebooks/gcn.py" }, error: null, log_lines: 2,
    gpu: { pod: "abc123", kind: "job", project, ref: "job_0192f0000000aaaaaa", gpu: "NVIDIA RTX A4000", cloud: "COMMUNITY", cost_per_hr: 0.36,
      status: "ready", message: null, created: iso(240_000), ready: iso(200_000), ended: null, cost_usd: 0.02, cap_usd: 3, run: "training",
      tail: "epoch 10 loss 1.21\nepoch 20 loss 0.84\nepoch 30 loss 0.52" },
  };
  await page.route(new RegExp(`/api/p/${project}/jobs\\?`), (r) => r.fulfill({ json: [job] }));
  await page.route(new RegExp(`/api/p/${project}/jobs/${job.id}/log`), (r) => r.fulfill({ json: { job_id: job.id, status: "running", last: 2,
    lines: [{ n: 1, t: iso(300_000), level: "info", msg: "starting a GPU: NVIDIA RTX A4000 (community, $0.36/h)" }, { n: 2, t: iso(200_000), level: "info", msg: "GPU ready after 41 s" }] } }));
  await page.goto(`/p/${project}`);
  await page.locator("[data-jobs-indicator]").click();
  const row = page.locator(`[data-job="${job.id}"]`);
  await expect(row.locator("[data-job-sub]")).toContainText(/\$0\.04 · GPU \$0\.0\d of \$3\.00/);
  await row.locator("button[aria-expanded]").click();
  const gpu = row.locator("[data-job-gpu]");
  await expect(gpu).toHaveAttribute("data-pod-status", "ready");
  await expect(gpu).toContainText(/GPU: running · RTX A4000 \(community, \$0\.36\/h\) · \d+:\d\d · \$0\.0\d+ of \$3\.00 · training/);
  await expect(row.locator("[data-job-gpu-tail]")).toContainText("epoch 30 loss 0.52");
  await expect(row.locator("[data-job-log]")).toContainText("GPU ready after 41 s");
  await page.screenshot({ path: `${SCREENS}/gpu-jobs-panel.png` });
});
