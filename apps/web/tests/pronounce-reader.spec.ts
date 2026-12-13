// Pronunciations on reader highlights: the highlight box's speaker reads the quote aloud (GET /api/tts, mocked) in the
// book's language (guessed from its text until set) and keeps `pronounce: {lang}` on the annotation; such a highlight
// gets a speaker mark at its end on the page and in the highlights list, both replay it without opening the box.
// Slow plays at 0.7x; the language is changed from the box (source.json `lang`).
import { expect, test, type Page } from "@playwright/test";
import { api, getFile, newProject, showChrome, uploadBook } from "./env";
import { mockTts, spyAudio } from "./pronounce-util";

const DIALOG = [
  "Dialogo 1",
  "",
  "Ana: Hola, me llamo Ana y vivo en la casa de mi madre.",
  "Luis: Mucho gusto. Donde esta la estacion de tren?",
  "Ana: La estacion esta cerca de la plaza, a la derecha.",
  "Luis: Gracias. Es una ciudad muy bonita para los turistas.",
];
const QUOTE = "Donde esta la estacion de tren?";
const QUOTE2 = "La estacion esta cerca de la plaza";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project, [DIALOG], "dialogos.pdf", [["Dialogo 1", 1]])).id;
  const a = await api();
  for (const [id, quote] of [["ann_say1", QUOTE], ["ann_say2", QUOTE2]]) {
    const r = await a.post(`/api/p/${project}/records/annotations/${source}.jsonl`, { data: { op: "add", id, record: { kind: "highlight", color: "yellow", anchor: { page: 1, quote }, created: new Date().toISOString(), author: "you" } } });
    expect(r.ok()).toBe(true);
  }
});

const record = async (id: string) => {
  const text = (await getFile(project, `annotations/${source}.jsonl`)) ?? "";
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.id === id);
};
const plays = (page: Page) => page.evaluate(() => (window as any).__plays as { src: string; rate: number; pitch?: boolean }[]);

async function openReader(page: Page) {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  await expect(page.locator('[data-hl="ann_say1"]').first()).toBeVisible();
}
/** Open a highlight's box with a click on it (the highlight itself lets clicks through to the page). */
async function openBox(page: Page, id: string) {
  const b = (await page.locator(`[data-hl="${id}"]`).first().boundingBox())!;
  await page.mouse.click(b.x + 4, b.y + b.height / 2);
  await expect(page.locator(`[data-note-box="${id}"]`)).toBeVisible();
}

test("the box's speaker plays the quote in the book's language and saves the pronunciation; Slow plays at 0.7x", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await openReader(page);
  await expect(page.locator("[data-hl-say]")).toHaveCount(0); // nothing played yet: no mark

  await openBox(page, "ann_say1");
  await expect(page.locator("[data-hl-say-row]")).toHaveCount(0); // Slow and the language show on demand
  await page.click("#hl-say");
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("text")).toBe(QUOTE);
  expect(seen[0].searchParams.get("lang")).toBe("es"); // guessed from the book's text
  await expect.poll(async () => (await plays(page)).length).toBe(1);
  expect((await plays(page))[0].rate).toBe(1);
  await expect(page.locator("#hl-say")).toHaveAttribute("data-state", "idle", { timeout: 10_000 });
  await expect.poll(async () => (await record("ann_say1"))?.pronounce).toEqual({ lang: "es" });

  // the second row: Slow and the language (Spanish, guessed)
  await expect(page.locator("[data-hl-say-row]")).toBeVisible();
  await expect(page.locator("#hl-lang")).toHaveValue("");
  await expect(page.locator("#hl-lang option").first()).toHaveText("Spanish (auto)");
  await page.click("#hl-say-slow");
  await expect.poll(async () => (await plays(page)).length).toBe(2);
  const slow = (await plays(page))[1];
  expect(slow.rate).toBeCloseTo(0.7);
  expect(slow.pitch).toBe(true);
  expect(await page.evaluate(() => (window as any).__spoken.length)).toBe(0); // the server's audio, no fallback

  // the mark appears at the end of the highlight, right away
  await page.keyboard.press("Escape");
  await expect(page.locator("#note-box")).toHaveCount(0);
  const mark = page.locator('[data-hl-say="ann_say1"]');
  await expect(mark).toBeVisible();
  const hl = (await page.locator('[data-hl="ann_say1"]').last().boundingBox())!;
  const mb = (await mark.boundingBox())!;
  expect(mb.x).toBeGreaterThanOrEqual(hl.x + hl.width - 2);
  expect(mb.x).toBeLessThan(hl.x + hl.width + 8);
  expect(Math.abs(mb.y + mb.height / 2 - hl.y)).toBeLessThan(mb.height); // raised at the line's top, like a superscript
  await expect(page.locator('[data-hl-say="ann_say2"]')).toHaveCount(0);
});

test("the mark stays after a reload and replays without opening the box", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await openReader(page);
  await page.reload();
  await expect(page.locator(".textLayer[data-page='1'][data-ready='1']")).toBeVisible();
  const mark = page.locator('[data-hl-say="ann_say1"]');
  await expect(mark).toBeVisible();
  await mark.click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("text")).toBe(QUOTE);
  expect(seen[0].searchParams.get("lang")).toBe("es");
  await expect.poll(async () => (await plays(page)).length).toBe(1);
  await expect(page.locator("#note-box")).toHaveCount(0);
  await expect(mark).toHaveAttribute("data-state", "idle", { timeout: 10_000 });
  // a click on the highlight itself still opens its box
  await openBox(page, "ann_say1");
});

test("the highlights list plays a highlight that has a pronunciation, in place", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await openReader(page);
  await showChrome(page);
  await page.click("[data-toc-btn]");
  await page.click("[data-side-tab=highlights]");
  await expect(page.locator('[data-hl-item="ann_say2"]')).toBeVisible();
  await expect(page.locator('[data-hl-item-say="ann_say2"]')).toHaveCount(0); // never played: no speaker
  const say = page.locator('[data-hl-item-say="ann_say1"]');
  await say.click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("text")).toBe(QUOTE);
  expect(seen[0].searchParams.get("lang")).toBe("es");
  await expect.poll(async () => (await plays(page)).length).toBe(1);
  await expect(page.locator("[data-side=highlights]")).toBeVisible(); // still in the list
  await expect(page.locator("#note-box")).toHaveCount(0);
});

test("changing the book's language: the next play, the marks and source.json follow; Auto guesses again", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await openReader(page);
  await openBox(page, "ann_say2");
  await page.click("#hl-say");
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("lang")).toBe("es");
  await expect.poll(async () => (await record("ann_say2"))?.pronounce).toEqual({ lang: "es" });

  await expect(page.locator("#hl-say")).toHaveAttribute("data-state", "idle", { timeout: 10_000 });
  await page.locator("#hl-lang").selectOption("pt");
  await expect.poll(async () => JSON.parse((await getFile(project, `sources/${source}/source.json`)) ?? "{}").lang).toBe("pt");
  await expect(page.locator("#hl-lang")).toHaveValue("pt");
  await expect(page.locator("#note-box")).toBeVisible(); // the box stays open
  await page.click("#hl-say");
  await expect.poll(() => seen.length).toBe(2);
  expect(seen[1].searchParams.get("text")).toBe(QUOTE2);
  expect(seen[1].searchParams.get("lang")).toBe("pt");
  // the book's pronunciations follow the new language
  await expect.poll(async () => (await record("ann_say1"))?.pronounce).toEqual({ lang: "pt" });
  await expect.poll(async () => (await record("ann_say2"))?.pronounce).toEqual({ lang: "pt" });
  await page.keyboard.press("Escape");
  await page.locator('[data-hl-say="ann_say1"]').click();
  await expect.poll(() => seen.length).toBe(3);
  expect(seen[2].searchParams.get("lang")).toBe("pt");

  // kept after a reload
  await page.reload();
  await expect(page.locator('[data-hl="ann_say1"]').first()).toBeVisible();
  await openBox(page, "ann_say1");
  await page.click("#hl-say");
  await expect.poll(() => seen.length).toBe(4);
  expect(seen[3].searchParams.get("lang")).toBe("pt");
  await expect(page.locator("#hl-lang")).toHaveValue("pt");

  // Auto: the guess from the book's text again
  await expect(page.locator("#hl-say")).toHaveAttribute("data-state", "idle", { timeout: 10_000 }); // a press while it plays stops it
  await page.locator("#hl-lang").selectOption("");
  await expect.poll(async () => "lang" in JSON.parse((await getFile(project, `sources/${source}/source.json`)) ?? "{}")).toBe(false);
  await expect(page.locator("#hl-lang option").first()).toHaveText("Spanish (auto)");
  await page.click("#hl-say");
  await expect.poll(() => seen.length).toBe(5);
  expect(seen[4].searchParams.get("lang")).toBe("es");
  await expect.poll(async () => (await record("ann_say1"))?.pronounce).toEqual({ lang: "es" });
});
