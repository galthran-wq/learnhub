// Pronunciation players on an iPad-sized WebKit with touch: a note's player and a chat's player play with a tap
// (GET /api/tts, mocked); when the server fails, the browser's speechSynthesis reads the text in the block's language.
import { expect, test } from "@playwright/test";
import { newProject, putFile, uploadBook } from "./env";
import { mockTts, spyAudio } from "./pronounce-util";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  await putFile(project, "notes/say.md", "---\ntitle: Say\n---\n\nBefore.\n\n```pronounce\nBonne nuit\nlang: fr\nipa: /bɔn nɥi/\n```\n\nAfter.\n", "text/markdown");
});

test("iPad: a note's player plays with a tap; touch-sized buttons", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await page.goto(`/p/${project}/notes/say.md`);
  const card = page.locator("[data-pronounce-block] [data-pronounce]");
  await expect(card.locator("[data-pronounce-text]")).toHaveText("Bonne nuit");
  await expect(card.locator("[data-pronounce-ipa]")).toHaveText("/bɔn nɥi/");
  const play = card.locator('[data-pronounce-btn="normal"]');
  expect(Math.round((await play.boundingBox())!.height)).toBeGreaterThanOrEqual(40);
  await play.tap();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("text")).toBe("Bonne nuit");
  expect(seen[0].searchParams.get("lang")).toBe("fr");
  await expect.poll(async () => (await page.evaluate(() => (window as any).__plays)).length).toBe(1);
  await card.locator('[data-pronounce-btn="slow"]').tap();
  await expect.poll(async () => (await page.evaluate(() => (window as any).__plays)).length).toBe(2);
  const plays = await page.evaluate(() => (window as any).__plays);
  expect(plays[1].rate).toBeCloseTo(0.7);
  await expect(page.locator("[data-pronounce-block] pre")).toBeHidden(); // a tap on Play doesn't open the source
});

test("iPad: a chat's player falls back to speechSynthesis when the server has no audio", async ({ page }) => {
  await spyAudio(page);
  await mockTts(page, 503);
  const text = "Say it like this:\n\n```pronounce\n¿Qué hora es?\nlang: es\n```\n\nThe h is silent.";
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) => r.fulfill({ json: [{ id: "c1", title: "Spanish", source, updated: "2026-12-12T10:00:00Z" }] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title: "Spanish", messages: [
    { id: "u1", role: "user", text: "What time is it, in Spanish?", turn_id: "t1" },
    { id: "a1", role: "assistant", turn_id: "t1", text },
  ] } }));
  await page.goto(`/p/${project}/read/${source}`);
  await page.locator("#palette-btn").tap();
  await page.locator("[data-palette] input").fill("chat history");
  await page.locator('[data-palette] [data-command="tutor.history"]').tap();
  await page.locator("[data-palette]").getByText("Spanish", { exact: true }).tap();
  const card = page.locator('[data-role="assistant"] [data-pronounce]');
  await expect(card.locator("[data-pronounce-text]")).toHaveText("¿Qué hora es?");
  await card.locator('[data-pronounce-btn="normal"]').tap();
  await expect.poll(async () => (await page.evaluate(() => (window as any).__spoken)).length).toBe(1);
  const [said] = await page.evaluate(() => (window as any).__spoken);
  expect(said).toMatchObject({ text: "¿Qué hora es?", lang: "es", rate: 1 });
  await expect(card).toHaveAttribute("data-state", "idle");
});
