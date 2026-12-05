// The settings page (/settings) with its Voice section: loads GET /api/settings and the voice list, saves each change
// with PUT /api/settings/voice, and is reachable from the ⌘K picker ("Voice settings"). The server is mocked here.
import { expect, test } from "@playwright/test";
import { newProject } from "./env";

const defaults = { mode: "cascade", voice_id: "v-def", speed: 1, language: "en", tutor_model: "" };
const options = {
  modes: [{ id: "cascade", label: "Standard (fast tutor voice)" }, { id: "realtime", label: "Phonic realtime" }],
  languages: [{ id: "en", label: "English" }, { id: "de", label: "German" }, { id: "auto", label: "Detect automatically" }],
  speed: { min: 0.8, max: 1.2, step: 0.05 },
};

async function mock(page: import("@playwright/test").Page) {
  let voice: Record<string, unknown> = { mode: null, voice_id: null, speed: null, language: null, tutor_model: null };
  const puts: Record<string, unknown>[] = [];
  const body = () => ({ voice, voice_defaults: defaults, voice_options: options });
  await page.route("**/api/settings", (r) => r.fulfill({ json: body() }));
  await page.route("**/api/settings/voice", async (r) => {
    const b = r.request().postDataJSON() as Record<string, unknown>;
    puts.push(b);
    voice = { ...voice, ...b };
    await r.fulfill({ json: body() });
  });
  await page.route("**/api/voice/voices", (r) => r.fulfill({ json: { voices: [
    { id: "v-def", name: "Rachel", labels: { accent: "american" } },
    { id: "v-2", name: "George", labels: { accent: "british" }, preview_url: "data:audio/mpeg;base64," },
  ] } }));
  return puts;
}

test("settings: the voice section loads and saves each change", async ({ page }) => {
  const puts = await mock(page);
  await page.goto("/settings");
  await expect(page.locator("h1")).toHaveText("Settings");
  const sec = page.locator("#settings-voice");
  await expect(sec).toContainText("Applies from your next call.");
  await expect(page.locator("#voice-mode")).toHaveAttribute("data-value", "cascade");
  await expect(page.locator("#voice-voice")).toHaveValue("v-def");

  await page.selectOption("#voice-voice", "v-2");
  await expect.poll(() => puts.at(-1)).toEqual({ voice_id: "v-2" });
  await expect(page.locator("#settings-saved")).toHaveText("Saved");
  await expect(page.locator("#voice-preview")).toBeVisible();

  await page.selectOption("#voice-language", "de");
  await expect.poll(() => puts.at(-1)).toEqual({ language: "de" });

  // the slider saves once it rests
  await page.locator("#voice-speed").fill("1.15");
  await expect(page.locator("#voice-speed-value")).toHaveText("1.15×");
  await expect.poll(() => puts.at(-1)).toEqual({ speed: 1.15 });

  await page.click("#voice-mode [data-mode=realtime]");
  await expect.poll(() => puts.at(-1)).toEqual({ mode: "realtime" });
  await expect(page.locator("#voice-voice")).toBeDisabled();
  await expect(page.locator("#voice-speed")).toBeDisabled();

  await page.click("#voice-reset");
  await expect.poll(() => puts.at(-1)).toEqual({ mode: null, voice_id: null, speed: null, language: null, tutor_model: null });
  await expect(page.locator("#voice-mode")).toHaveAttribute("data-value", "cascade");
});

test("settings: ⌘K → Voice settings opens the page", async ({ page }) => {
  await mock(page);
  const project = await newProject();
  await page.goto(`/p/${project}`);
  await page.getByRole("tablist", { name: "Open tabs" }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[data-switcher-menu] input").fill("voice set");
  await page.locator('[data-switcher-menu] [data-switch="Voice settings"]').click();
  await expect(page).toHaveURL(/\/settings#voice$/);
  await expect(page.locator("#settings-voice")).toBeVisible();
  await page.click("#settings-back");
  await expect(page).toHaveURL(new RegExp(`/p/${project}$`));
});

test("settings: the tutor section shows the Venice balance and which models run on Venice", async ({ page }) => {
  await mock(page);
  await page.route(/\/api\/tutor$/, (r) => r.fulfill({ json: {
    configured: true, model: "moonshotai/kimi-k3.1-pro", costs: { today: 0.12, month: 1.5, daily_cap: 0, monthly_cap: 0 },
    balances: [{ provider: "Venice", usd: 204.81 }],
    models: [
      { id: "moonshotai/kimi-k3.1-pro", name: "Kimi K3.1 Pro", provider: "OpenRouter", price_in: 0.25, price_out: 8.8, vision: true, tools: true },
      { id: "venice:claude-opus-5-5", name: "Claude Opus 5.5", provider: "Venice", price_in: 4, price_out: 20, vision: true, tools: true },
    ],
  } }));
  await page.goto("/settings#tutor");
  const sec = page.locator("#settings-tutor");
  await expect(sec.locator('[data-balance="Venice"]')).toHaveText("$204.81");
  await expect(sec).toContainText("Venice balance");
  await expect(sec).toContainText("Venice · venice:claude-opus-5-5");
  await expect(sec).toContainText("$4 / $20 per M tokens");
  // the voice section's model choice offers it too
  await expect(page.locator('#voice-model option[value="venice:claude-opus-5-5"]')).toHaveText("Claude Opus 5.5");
});

test("settings: the default model for new chats (real server)", async ({ page }) => {
  await page.goto("/settings#tutor");
  const sel = page.locator("#tutor-default-model");
  await expect(sel).toHaveValue("");
  await expect(sel.locator('option[value="venice:claude-opus-5-5"]')).toHaveText("Claude Opus 5.5 (Venice)");
  await sel.selectOption("venice:claude-opus-5-5");
  await expect.poll(async () => (await (await page.request.get("/api/tutor")).json()).default_model).toBe("venice:claude-opus-5-5");
  await page.reload();
  await expect(page.locator("#tutor-default-model")).toHaveValue("venice:claude-opus-5-5");
  await page.locator("#tutor-default-model").selectOption("");
  await expect.poll(async () => (await (await page.request.get("/api/tutor")).json()).default_model).toBe(null);
});
