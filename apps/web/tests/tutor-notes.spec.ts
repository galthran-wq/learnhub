// The book guide's progress on the book card and the tutor's notes on Home (decision 0024). The test server has no
// model key, so the progress events are injected into the page's WebSocket; the notes are plain files.
import { expect, test } from "@playwright/test";
import { getFile, newProject, putFile, SCREENS, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

test("book card: the tutor's review progress, live over the socket", async ({ page }, info) => {
  let send: ((m: unknown) => void) | null = null;
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => server.send(raw));
    server.onMessage((raw) => ws.send(raw));
    send = (m) => ws.send(JSON.stringify(m));
  });
  await page.goto(`/p/${project}`);
  const card = page.locator(`[data-source="${source}"]`);
  await expect(card).toBeVisible();
  await expect(card.locator("[data-guide-progress]")).toHaveCount(0);
  await expect.poll(() => send !== null).toBe(true);
  send!({ id: "", type: "guide_progress", payload: { source, status: "running", done: 4, total: 12, cost: 0.8 } });
  await expect(card.locator("[data-guide-progress]")).toHaveText("Tutor is reviewing the book… 4/12 chapters");
  await expect(card).toHaveAttribute("data-guide", "running");
  await page.screenshot({ path: `${SCREENS}/guide-progress-${info.project.name}.png` });
  send!({ id: "", type: "guide_progress", payload: { source, status: "running", done: 5, total: 12, cost: 1.0 } });
  await expect(card.locator("[data-guide-progress]")).toHaveText("Tutor is reviewing the book… 5/12 chapters");
  send!({ id: "", type: "guide_progress", payload: { source, status: "done", done: 12, total: 12, cost: 2.7 } });
  await expect(card.locator("[data-guide-progress]")).toHaveCount(0);
  await expect(card).toHaveAttribute("data-guide", "done");
});

test("Tutor notes: guide, plan, project goal and memories on Home, opened and edited as notes", async ({ page }, info) => {
  await putFile(project, `guides/${source}.md`, `---\ntitle: "Book guide: Test book"\nkind: book-guide\nsource: ${source}\nstatus: complete\n---\n\n# Book guide: Test book\n\n## The book\n\nRecursion first, then stacks.\n\n## Chapter 1 Recursion (pp. 1–1)\n**Thesis.** A function may call itself.\n`, "text/markdown");
  await putFile(project, `plans/${source}.md`, `---\ntitle: "Study plan: Test book"\nkind: study-plan\nsource: ${source}\n---\n\n# Study plan: Test book\n\n- Chapter 1: **deep**, the base of the rest.\n`, "text/markdown");
  await putFile(project, "memory/goal-book.md", `---\nname: goal-book\ndescription: Interviews in March\ntype: goal\nupdated: 2026-12-05\nsource: ${source}\n---\n\n"interviews in March"\n`, "text/markdown");
  await page.goto(`/p/${project}`);
  const sec = page.locator("[data-tutor-note]");
  await expect(page.getByRole("heading", { name: "Tutor notes" })).toBeVisible();
  await expect(page.locator(`[data-tutor-note="plans/${source}.md"]`)).toContainText("Study plan: Test book");
  await expect(page.locator(`[data-tutor-note="guides/${source}.md"]`)).toContainText("Book guide: Test book");
  await expect(page.locator(`[data-tutor-note="guides/${source}.md"]`)).toContainText("Recursion first");
  await expect(page.locator('[data-tutor-note="memory/MEMORY.md"]')).toContainText("Memory");
  expect(await sec.count()).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: `${SCREENS}/tutor-notes-${info.project.name}.png` });

  // the memory folder: the index and one card per memory
  await page.locator('[data-tutor-note="memory/MEMORY.md"] button').first().click();
  await expect(page.locator('[data-tutor-note="memory/goal-book.md"]')).toContainText("Goal book");
  await expect(page.locator('[data-tutor-note="memory/goal-book.md"]')).toContainText("Interviews in March");
  await page.click("[data-crumb-tutor]");

  // a plan opens in the note editor; the learner's edit is saved to the same file
  await page.locator(`[data-tutor-note="plans/${source}.md"] button`).first().click();
  await expect(page.locator("#note-title")).toHaveValue("Study plan: Test book");
  const ed = page.locator("[data-note-editor]");
  await expect(ed).toContainText("the base of the rest");
  await ed.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" Skip chapter 3.");
  await expect.poll(async () => await getFile(project, `plans/${source}.md`), { timeout: 15_000 }).toContain("Skip chapter 3.");
  expect(await getFile(project, `plans/${source}.md`)).toContain("source: " + source);
});

test("a study plan link (lh://note/plans/…) and its URL open the plan, not a missing notes/plans/… note", async ({ page }) => {
  // the plan written by the test above
  await page.goto(`/p/${project}/notes/plans/${source}.md`);
  await expect(page.locator("#note-title")).toHaveValue("Study plan: Test book");
});
