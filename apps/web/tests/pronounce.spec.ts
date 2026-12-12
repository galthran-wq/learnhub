// Pronunciation players: ```pronounce blocks (and the tutor's `pronounce` calls) render as a player in chats and notes.
// Play asks GET /api/tts (mocked here: a short WAV), Slow plays it at 0.7x with the pitch kept; when the server
// fails, the browser's speechSynthesis reads the text in the block's language. Notes keep the plain block.
import { expect, test, type Page } from "@playwright/test";
import { getFile, newProject, putFile, uploadBook } from "./env";
import { mockTts, spyAudio } from "./pronounce-util";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

const note = (title: string, body: string) => `---\ntitle: ${title}\ncreated: 2026-12-04T10:00:00Z\nauthor: you\n---\n\n${body}`;
const BLOCK = "```pronounce\n¿Dónde está la estación?\nlang: es\nipa: /ˈdon.de esˈta la es.taˈθjon/\n```";

/** A stored chat with a pronounce block in the answer's text and a `pronounce` call record. */
async function storedChat(page: Page) {
  const text = `You ask:\n\n${BLOCK}\n\nAnd to say thank you:\n\nStress the first syllable.`;
  const stored = [
    { id: "u1", role: "user", text: "How do I ask where the station is?", turn_id: "t1" },
    { id: "a1", role: "assistant", turn_id: "t1", text,
      tools: [{ name: "pronounce", args: { text: "Muchas gracias", language: "es" }, status: "done", offset: text.indexOf("Stress"), card: { text: "Muchas gracias", lang: "es" } }] },
  ];
  await page.route(new RegExp(`/api/p/${project}/chats(\\?.*)?$`), (r) => r.fulfill({ json: [{ id: "c1", title: "Spanish", source, updated: "2026-12-12T10:00:00Z" }] }));
  await page.route(new RegExp(`/api/p/${project}/chats/c1$`), (r) => r.fulfill({ json: { id: "c1", title: "Spanish", messages: stored } }));
  await page.goto(`/p/${project}/read/${source}`);
  await page.click("#chat-history");
  await page.click('[data-chat="c1"]');
  const players = page.locator('[data-role="assistant"] [data-pronounce]');
  await expect(players).toHaveCount(2);
  return players;
}

test("chat: a pronounce block and a pronounce call render as players; Play and Slow fetch and play the audio", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  const players = await storedChat(page);
  const first = players.nth(0);
  await expect(first.locator("[data-pronounce-text]")).toHaveText("¿Dónde está la estación?");
  await expect(first.locator("[data-pronounce-text]")).toHaveAttribute("lang", "es");
  await expect(first.locator("[data-pronounce-ipa]")).toHaveText("/ˈdon.de esˈta la es.taˈθjon/");
  await expect(players.nth(1).locator("[data-pronounce-text]")).toHaveText("Muchas gracias"); // from the call record
  await expect(players.nth(1).locator("[data-pronounce-ipa]")).toHaveCount(0);
  await expect(page.locator('[data-tool="pronounce"], [data-tool-group]')).toHaveCount(0); // a player, not a tool line
  // the text around the call stays in order: the player sits where the call was made
  const text = await page.locator('[data-role="assistant"]').innerText();
  expect(text.indexOf("And to say thank you")).toBeLessThan(text.indexOf("Muchas gracias"));
  expect(text.indexOf("Muchas gracias")).toBeLessThan(text.indexOf("Stress the first syllable"));

  await first.locator('[data-pronounce-btn="normal"]').click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("text")).toBe("¿Dónde está la estación?");
  expect(seen[0].searchParams.get("lang")).toBe("es");
  await expect(first).toHaveAttribute("data-state", "idle", { timeout: 10_000 }); // played to the end
  let plays = await page.evaluate(() => (window as any).__plays);
  expect(plays.at(-1)).toMatchObject({ rate: 1 });

  await first.locator('[data-pronounce-btn="slow"]').click();
  await expect.poll(async () => (await page.evaluate(() => (window as any).__plays)).length).toBe(2);
  plays = await page.evaluate(() => (window as any).__plays);
  expect(plays[1].rate).toBeCloseTo(0.7);
  expect(plays[1].pitch).toBe(true);
  await expect(first).toHaveAttribute("data-state", "idle", { timeout: 10_000 });
  expect(await page.evaluate(() => (window as any).__spoken.length)).toBe(0); // no fallback needed
});

test("chat: when the server has no audio, the browser's speechSynthesis reads it in the block's language", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page, 502);
  const players = await storedChat(page);
  await players.nth(1).locator('[data-pronounce-btn="slow"]').click();
  await expect.poll(async () => (await page.evaluate(() => (window as any).__spoken)).length).toBe(1);
  expect(seen.length).toBeGreaterThanOrEqual(1);
  const [said] = await page.evaluate(() => (window as any).__spoken);
  expect(said).toMatchObject({ text: "Muchas gracias", lang: "es" });
  expect(said.rate).toBeCloseTo(0.7);
  await expect(players.nth(1)).toHaveAttribute("data-state", "idle");
  await expect(players.nth(1).locator("[data-pronounce-error]")).toHaveCount(0);
});

test("chat: an error shows only when both the server and the browser fail", async ({ page }) => {
  await spyAudio(page, false);
  await mockTts(page, 500);
  const players = await storedChat(page);
  await players.nth(0).locator('[data-pronounce-btn="normal"]').click();
  await expect(players.nth(0)).toHaveAttribute("data-state", "error");
  await expect(players.nth(0).locator("[data-pronounce-error]")).toBeVisible();
});

test("chat: /pronunciation puts a pronounce block into the message", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  const input = page.locator("#tutor-input");
  if (!(await input.isVisible())) await page.keyboard.press("t");
  await input.click();
  await input.pressSequentially("/pronunc");
  await expect(page.locator('[data-slash-cmd="pronunciation"]')).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("```pronounce\n\nlang: \n```");
  await page.keyboard.type("Buenos días"); // the caret waits on the text line
  await expect(input).toHaveValue("```pronounce\nBuenos días\nlang: \n```");
  // with the text after the command
  await input.fill("/pronunciation Gute Nacht");
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("```pronounce\nGute Nacht\nlang: \n```");
});

test("note: a pronounce block renders as the player, plays, and keeps the same Markdown through edits and reloads", async ({ page }) => {
  await spyAudio(page);
  const seen = await mockTts(page);
  await putFile(project, "notes/phrases.md", note("Phrases", `Before.\n\n${BLOCK}\n\nAfter.\n`), "text/markdown");
  await page.goto(`/p/${project}/notes/phrases.md`);
  const block = page.locator("[data-pronounce-block]");
  await expect(block.locator("[data-pronounce-text]")).toHaveText("¿Dónde está la estación?");
  await expect(block.locator("[data-pronounce-ipa]")).toHaveText("/ˈdon.de esˈta la es.taˈθjon/");
  await expect(block.locator("pre")).toBeHidden(); // the source shows only while editing
  await block.locator('[data-pronounce-btn="normal"]').click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].searchParams.get("lang")).toBe("es");

  // typing elsewhere saves the note: the block stays exactly as it was
  await page.locator("[data-note-editor] p", { hasText: "After." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More.");
  await expect.poll(async () => await getFile(project, "notes/phrases.md"), { timeout: 10_000 }).toContain("After. More.");
  expect(await getFile(project, "notes/phrases.md")).toContain(`Before.\n\n${BLOCK}\n\nAfter. More.`);

  // editing the source: the player follows
  await block.hover();
  await block.locator("[data-pronounce-edit]").click();
  await expect(block.locator("pre")).toBeVisible();
  await page.keyboard.type(" Gracias.");
  await expect(block.locator("[data-pronounce-text]")).toHaveText("¿Dónde está la estación? Gracias.");
  await expect.poll(async () => await getFile(project, "notes/phrases.md"), { timeout: 10_000 }).toContain("estación? Gracias.\nlang: es\n");

  await page.reload();
  await expect(page.locator("[data-pronounce-block] [data-pronounce-text]")).toHaveText("¿Dónde está la estación? Gracias.");
  expect(await getFile(project, "notes/phrases.md")).toContain("```pronounce\n¿Dónde está la estación? Gracias.\nlang: es\nipa: /ˈdon.de esˈta la es.taˈθjon/\n```");
});

test("note: /pronunciation inserts a block, the phrase is typed into it", async ({ page }) => {
  await putFile(project, "notes/slash-say.md", note("Say", "Start.\n"), "text/markdown");
  await page.goto(`/p/${project}/notes/slash-say.md`);
  const ed = page.locator("[data-note-editor]");
  await ed.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/pronunc");
  await page.click('[data-slash="pronunciation"]');
  const block = page.locator("[data-pronounce-block]");
  await expect(block).toBeVisible();
  await expect(block.locator("pre")).toBeVisible(); // the caret is in it
  await page.keyboard.type("Bonne nuit");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.type("fr");
  await expect(block.locator("[data-pronounce-text]")).toHaveText("Bonne nuit");
  await expect(block.locator("[data-pronounce-text]")).toHaveAttribute("lang", "fr");
  await expect.poll(async () => await getFile(project, "notes/slash-say.md"), { timeout: 10_000 }).toContain("```pronounce\nBonne nuit\nlang: fr\n```");
});

test("copying a player from the chat and pasting it into a note gives the block", async ({ page, browserName, context }) => {
  test.skip(browserName !== "chromium", "clipboard permissions: Chromium");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await putFile(project, "notes/pasted.md", note("Pasted", "Here:\n"), "text/markdown");
  await storedChat(page);
  // select the whole answer and copy it
  await page.locator('[data-role="assistant"]').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); getSelection()!.removeAllRanges(); getSelection()!.addRange(r); });
  await page.keyboard.press("ControlOrMeta+c");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain(BLOCK);
  expect(text).toContain("```pronounce\nMuchas gracias\nlang: es\n```");
  await page.goto(`/p/${project}/notes/pasted.md`);
  await page.locator("[data-note-editor]").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(page.locator("[data-pronounce-block]")).toHaveCount(2);
  await expect.poll(async () => await getFile(project, "notes/pasted.md"), { timeout: 10_000 }).toContain(BLOCK);
});
