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
