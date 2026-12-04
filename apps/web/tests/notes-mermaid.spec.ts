// Notes: ```mermaid blocks render as diagrams and stay plain Mermaid in the file; autosave never disturbs typing.
import { expect, test } from "@playwright/test";
import { getFile, newProject, putFile } from "./env";

let project = "";
test.beforeAll(async () => { project = await newProject(); });

const FLOW = "flowchart TD\n  A[Recursion] --> B{Base case?}\n  B -- yes --> C[Return]";
const note = (title: string, body: string) => `---\ntitle: ${title}\ncreated: 2026-12-04T10:00:00Z\nauthor: you\n---\n\n${body}`;

test("note: a mermaid block renders, edits with a live preview, round-trips through save and reload", async ({ page }) => {
  await putFile(project, "notes/diagram.md", note("Diagram", `Before.\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\nAfter.\n`), "text/markdown");
  await page.goto(`/p/${project}/notes/diagram.md`);
  const block = page.locator("[data-mermaid-block]");
  await expect(block.locator("[data-mermaid-diagram] svg")).toBeVisible({ timeout: 20_000 });
  await expect(block.locator("[data-mermaid-diagram] svg")).toContainText("Base case?");
  await expect(block.locator("pre")).toBeHidden(); // the source shows only while editing

  // edit: the source and the preview; a syntax error shows inline, the note keeps working
  await block.hover();
  await block.locator("[data-mermaid-edit]").click();
  await expect(block.locator("pre")).toBeVisible();
  await page.keyboard.type("\n  B -- no --> D[Call itself]");
  await expect(block.locator("[data-mermaid-diagram] svg")).toContainText("Call itself");
  await page.keyboard.type("\n  D --> [");
  await expect(block.locator("[data-mermaid-error]")).toBeVisible();
  await expect(block.locator("[data-mermaid-diagram] svg")).toContainText("Call itself"); // the last good diagram stays
  for (let i = 0; i < "\n  D --> [".length; i++) await page.keyboard.press("Backspace");
  await expect(block.locator("[data-mermaid-error]")).toHaveCount(0);

  // the file keeps plain Mermaid in a fenced block
  await expect.poll(async () => await getFile(project, "notes/diagram.md"), { timeout: 10_000 }).toContain("D[Call itself]");
  const md = (await getFile(project, "notes/diagram.md"))!;
  expect(md).toContain(`\`\`\`mermaid\n${FLOW}\n  B -- no --> D[Call itself]\n\`\`\``);
  expect(md).toContain("Before.");
  expect(md).toContain("After.");

  await page.reload();
  await expect(page.locator("[data-mermaid-block] [data-mermaid-diagram] svg")).toContainText("Call itself", { timeout: 20_000 });

  // an invalid block in a file shows its error inline; the rest of the note renders
  await putFile(project, "notes/broken.md", note("Broken", "Intro.\n\n```mermaid\nflowchart TD\n  A[x --> \n```\n\nOutro.\n"), "text/markdown");
  await page.goto(`/p/${project}/notes/broken.md`);
  await expect(page.locator("[data-mermaid-error]")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-note-editor]")).toContainText("Outro.");
});

test("note: the slash menu inserts a Mermaid diagram; Copy to map draws it on a map", async ({ page }) => {
  await putFile(project, "notes/slash.md", note("Slash", "Start.\n"), "text/markdown");
  await putFile(project, "maps/target.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Target", elements: [{ type: "rectangle", id: "keep", x: 0, y: 0, width: 200, height: 60, label: { text: "Keep" } }] }), "application/json");
  await page.goto(`/p/${project}/notes/slash.md`);
  const ed = page.locator("[data-note-editor]");
  await ed.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/diag");
  await page.click('[data-slash="mermaid"]');
  await expect(page.locator("[data-mermaid-block] [data-mermaid-diagram] svg")).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => await getFile(project, "notes/slash.md"), { timeout: 10_000 }).toContain("```mermaid\nflowchart TD");

  await ed.locator("p").first().click(); // leave the block: its toolbar is back
  const block = page.locator("[data-mermaid-block]");
  await block.hover();
  await block.locator("[data-mermaid-copy]").click();
  await page.click('[data-mermaid-map="maps/target.excalidraw"]');
  await expect.poll(async () => await getFile(project, "maps/target.excalidraw"), { timeout: 10_000 }).toContain('"originalText":"Start"');
  const els = JSON.parse((await getFile(project, "maps/target.excalidraw"))!).elements;
  const keep = els.find((e: any) => e.id === "keep");
  expect([keep.x, keep.y]).toEqual([0, 0]);
  expect(els.some((e: any) => e.type === "arrow")).toBe(true);
});

test("note: autosave never takes the caret, the text or the scroll position", async ({ page }) => {
  const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of a long note.`).join("\n\n");
  await putFile(project, "notes/typing.md", note("Typing", `${long}\n\nEnd here.\n`), "text/markdown");
  // slow saves: typing goes on while a PUT is in flight
  await page.route(/\/api\/p\/[^/]+\/file\/notes\/typing\.md$/, async (r) => {
    if (r.request().method() === "PUT") await new Promise((res) => setTimeout(res, 900));
    await r.continue();
  });
  await page.goto(`/p/${project}/notes/typing.md`);
  const ed = page.locator("[data-note-editor]");
  await expect(ed).toContainText("End here.");
  await ed.locator("p", { hasText: "End here." }).click();
  await page.keyboard.press("End");
  const scroller = page.locator("#note-view");
  const insideEditor = () => page.evaluate(() => !!document.activeElement?.closest("[data-note-editor]"));
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const top0 = await scrollTop();
  expect(top0).toBeGreaterThan(100);

  const typed = " The quick brown fox jumps over the lazy dog.";
  for (const [i, ch] of [...typed].entries()) {
    await page.keyboard.type(ch);
    if (i % 9 === 8) {
      // pause past the autosave delay so saves (slow, then their file_changed echoes) happen mid-typing
      await page.waitForTimeout(1200);
      expect(await insideEditor()).toBe(true);
      expect(Math.abs((await scrollTop()) - top0)).toBeLessThan(2);
    }
  }
  await expect(page.locator("[data-save-state=idle]")).toBeAttached({ timeout: 15_000 });
  await page.waitForTimeout(1500); // late echoes
  expect(await insideEditor()).toBe(true);
  expect(Math.abs((await scrollTop()) - top0)).toBeLessThan(2);
  await expect(page.locator("#note-conflict")).toHaveCount(0);
  await expect(ed).toContainText(`End here.${typed}`);
  // the caret is still at the end of the typed text
  await page.keyboard.type("!");
  await expect(ed).toContainText(`End here.${typed}!`);
  await expect.poll(async () => await getFile(project, "notes/typing.md"), { timeout: 15_000 }).toContain(`End here.${typed}!`);
});
