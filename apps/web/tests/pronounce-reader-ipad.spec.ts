// Pronunciations on reader highlights, on an iPad-sized WebKit with touch: a tap on a highlight's speaker mark replays
// it (GET /api/tts, mocked) without opening its box; the box's speaker and Slow are touch-sized.
import { expect, test } from "@playwright/test";
import { api, newProject, uploadBook } from "./env";
import { mockTts, spyAudio } from "./pronounce-util";

const DIALOG = ["Dialogo 2", "", "Marta: Buenos dias. Que hora es, por favor?", "Pablo: Son las dos y media de la tarde."];
const QUOTE = "Que hora es, por favor?";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project, [DIALOG], "dialogos.pdf", [["Dialogo 2", 1]])).id;
  const a = await api();
  const r = await a.post(`/api/p/${project}/records/annotations/${source}.jsonl`, { data: { op: "add", id: "ann_ipad1", record: { kind: "highlight", color: "green", anchor: { page: 1, quote: QUOTE }, pronounce: { lang: "es" }, created: new Date().toISOString(), author: "you" } } });
  expect(r.ok()).toBe(true);
});

test("iPad: a tap on the mark replays the highlight without opening its box; the box's speaker plays too", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  const mark = page.locator('[data-hl-say="ann_ipad1"]');
  await expect(mark).toBeVisible();
  expect(Math.round((await mark.boundingBox())!.width)).toBeGreaterThanOrEqual(22);
  await mark.tap();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("text")).toBe(QUOTE);
  expect(seen[0].searchParams.get("lang")).toBe("es");
  await expect.poll(async () => (await page.evaluate(() => (window as any).__plays)).length).toBe(1);
  await expect(page.locator("#note-box")).toHaveCount(0);
  await expect(page.locator("[data-reader-chrome][data-on]")).toHaveCount(0); // not taken as a tap on the page

  // the box, opened with a tap on the highlight: speaker and Slow, touch-sized
  const b = (await page.locator('[data-hl="ann_ipad1"]').first().boundingBox())!;
  await page.touchscreen.tap(b.x + 6, b.y + b.height / 2);
  await expect(page.locator('[data-note-box="ann_ipad1"]')).toBeVisible();
  const say = page.locator("#hl-say");
  expect(Math.round((await say.boundingBox())!.height)).toBeGreaterThanOrEqual(40);
  await say.tap();
  await expect.poll(async () => (await page.evaluate(() => (window as any).__plays)).length).toBe(2);
  await page.locator("#hl-say-slow").tap();
  await expect.poll(async () => (await page.evaluate(() => (window as any).__plays)).length).toBe(3);
  expect((await page.evaluate(() => (window as any).__plays))[2].rate).toBeCloseTo(0.7);
});
