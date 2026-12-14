// Live: a GPU notebook on a real RunPod pod, in the real web app (docs/spec/14-gpu-notebooks.md). Costs a few cents.
// Skipped unless LH_LIVE_GPU=1; the test server must use real RunPod:
//   LH_LIVE_GPU=1 LH_REAL_RUNPOD_ENV_FILE=/path/to/.env npx playwright test tests/gpu-live.spec.ts --project=chromium
// Open on GPU → the starting state → marimo's editor from the notebook host → run the cell → it reports CUDA → the
// meter → Stop GPU → no pod left.
import { expect, test } from "@playwright/test";
import { api, newProject, SCREENS } from "./env";
import { marimo, stopSessions, writeNotebook } from "./nbenv";

test.skip(process.env.LH_LIVE_GPU !== "1", "live RunPod test (LH_LIVE_GPU=1)");
test.setTimeout(15 * 60_000);

const HEADER = '# /// script\n# [tool.learnhub]\n# gpu = "any"\n# ///\n';

let project = "";
// whatever happened, the pod ends here (Playwright kills the test server without a graceful stop)
test.afterEach(async () => {
  if (!project) return;
  const a = await api();
  await stopSessions(project);
  await expect.poll(async () => (await (await a.get("/api/gpu")).json()).pods.length, { timeout: 120_000 }).toBe(0);
});

test("live: a cell runs on the pod's GPU in the editor, then Stop GPU ends the pod", async ({ page }) => {
  project = await newProject();
  await writeNotebook(project, "cuda", HEADER + marimo("CUDA check", [{ code: "import torch\nprint('cuda', torch.cuda.is_available(), torch.cuda.get_device_name(0))" }]), "CUDA check");
  const t0 = Date.now();
  await page.goto(`/p/${project}/notebooks/cuda`);
  const view = page.locator(`[data-notebook="notebooks/cuda.py"]`);
  const gpuButton = view.locator("[data-nb-open-gpu]");
  await expect(gpuButton).toHaveText(/Open on GPU · ~\$0\.\d\d\/h/, { timeout: 30_000 });
  console.log("offer:", await gpuButton.textContent());
  await gpuButton.click();
  await expect(view).toHaveAttribute("data-nb-phase", "gpu-starting");
  await page.screenshot({ path: `${SCREENS}/gpu-live-starting.png` });
  await expect(view).toHaveAttribute("data-nb-phase", "ready", { timeout: 10 * 60_000 });
  console.log(`editor after ${Math.round((Date.now() - t0) / 1000)} s`);
  const frame = page.frameLocator("[data-nb-frame]:visible");
  const run = frame.locator("[data-testid=run-button]:enabled").last();
  await expect(run).toBeVisible({ timeout: 60_000 });
  const out = frame.locator("text=/cuda True/").first();
  await expect(async () => { // a click before marimo's kernel is ready does nothing
    await run.click();
    await expect(out).toBeVisible({ timeout: 30_000 }); // importing torch on the pod takes a while
  }).toPass({ timeout: 4 * 60_000 });
  console.log("cell output:", await out.textContent(), `after ${Math.round((Date.now() - t0) / 1000)} s`);
  await expect(view.locator("[data-gpu-meter]")).toContainText(/GPU · .+ · \$0\.\d+/);
  console.log("meter:", await view.locator("[data-gpu-meter]").textContent());
  await page.screenshot({ path: `${SCREENS}/gpu-live-meter.png` });
  await view.locator("[data-gpu-meter] button").first().click();
  await page.locator("[data-menu=gpu-stop]").click();
  await expect(view).toHaveAttribute("data-nb-phase", "ended", { timeout: 60_000 });
  const a = await api();
  await expect.poll(async () => (await (await a.get("/api/gpu")).json()).pods.length, { timeout: 120_000 }).toBe(0);
  const g = await (await a.get("/api/gpu")).json();
  console.log("month spend:", g.month_usd);
  // the run's outputs were synced back into the workspace
  const sj = await a.get(`/api/p/${project}/file/notebooks/__marimo__/session/cuda.py.json`);
  expect(sj.ok() && (await sj.text()).includes("cuda True")).toBe(true);
});
