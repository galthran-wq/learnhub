import { expect, test } from "@playwright/test";
import { api, getFile, newProject, putFile, redDotPng, SCREENS, selectText, uploadBook } from "./env";

let project = "";
let source = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
});

test("note: create, edit with math and an image, reload; Markdown + frontmatter on disk", async ({ page }, info) => {
  await page.goto(`/p/${project}`);
  await page.click("#home-new-note");
  await expect(page.locator("#note-title")).toHaveValue("Untitled note");
  const path = await page.locator("#note-view").getAttribute("data-note");
  expect(path).toMatch(/^notes\/untitled-note(-\d+)?\.md$/);

  await page.fill("#note-title", "Base cases");
  const ed = page.locator("[data-note-editor]");
  await ed.click();
  await page.keyboard.type("A recursion stops at $n=0$ ");
  await page.keyboard.type("and the work is T(n) = n.");
  await page.keyboard.press("Enter");
  // an image through the picker (slash menu "Image" opens it); uploaded next to the note
  await page.setInputFiles("[data-image-input]", { name: "stack.png", mimeType: "image/png", buffer: redDotPng(120, 90) });
  await expect(ed.locator("figure img")).toBeVisible();
  await expect(ed.locator('[data-type="inline-math"] .katex')).toBeVisible();
  await expect(page.locator("[data-save-state=idle]")).toBeAttached({ timeout: 10_000 });

  await expect.poll(async () => await getFile(project, path!)).toContain("$n=0$");
  const md = (await getFile(project, path!))!;
  expect(md).toMatch(/^---\ntitle: Base cases\ncreated: .+\nupdated: .+\nauthor: you\n---\n/);
  expect(md).toMatch(/!\[\]\(untitled-note(-\d+)?\.assets\/stack-[a-z0-9]+\.png\)/);
  const img = /\]\(([^)]+\.png)\)/.exec(md)![1];
  expect((await (await api()).get(`/api/p/${project}/file/notes/${img}`)).ok()).toBe(true);

  await page.reload();
  await expect(page.locator("#note-title")).toHaveValue("Base cases");
  await expect(ed.locator('[data-type="inline-math"] .katex')).toBeVisible();
  await expect(ed.locator("figure img")).toHaveJSProperty("complete", true);
  expect(await ed.locator("figure img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(120);
  await page.screenshot({ path: `${SCREENS}/note-${info.project.name}.png` });

  // the note column is 720 px (scaled to fit) and the iPad's ink PNG sits at its origin
  const base = path!.replace(/\.md$/, "");
  await putFile(project, `${base}.ink.png`, redDotPng(720, 400), "image/png");
  await putFile(project, `${base}.ink.json`, JSON.stringify({ w: 720, h: 400, scale: 1 }), "application/json");
  const ink = page.locator("#note-ink");
  await expect(ink).toBeVisible();
  const col = await page.locator("#note").boundingBox();
  const ib = await ink.boundingBox();
  expect(Math.abs(col!.x - ib!.x)).toBeLessThan(1.5);
  expect(Math.abs(col!.y - ib!.y)).toBeLessThan(1.5);
  expect(Math.abs(col!.width - ib!.width)).toBeLessThan(1.5);

  // an edit from elsewhere (a stale version here) → the next save hits 412 → reload + small conflict notice
  const cur = await (await api()).get(`/api/p/${project}/file/${path}`);
  const sha = (cur.headers()["etag"] ?? "").replace(/"/g, "");
  const put = await (await api()).put(`/api/p/${project}/file/${path}`, { data: (await cur.text()).replace("and the work", "and the total work"), headers: { "If-Match": sha, "Content-Type": "text/markdown" } });
  expect(put.status(), await put.text()).toBe(200);
  await expect(ed).toContainText("total work"); // not dirty here: reloaded live
  await ed.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More.");
  await expect(page.locator("[data-save-state=idle]")).toBeAttached({ timeout: 10_000 });
  await expect.poll(async () => await getFile(project, path!)).toContain("More.");
});

test("lh:// links in a note are chips that open the passage, with a back pill", async ({ page }) => {
  const body = `---\ntitle: Links\ncreated: 2026-12-04T10:00:00Z\nauthor: ai\n---\n\nSee [p. 2](lh://source/${source}?page=2&q=${encodeURIComponent("The bottom of the stack, where n=0, is called the base case.")}) for the base case.\n\n$$\nT(n) = T(n-1) + 1\n$$\n`;
  await putFile(project, "notes/links.md", body, "text/markdown");
  await page.goto(`/p/${project}/notes/links.md`);
  const chip = page.locator('a[href^="lh://source"]');
  await expect(chip).toHaveText("p. 2");
  await expect(page.locator('[data-type="block-math"] .katex')).toBeVisible();
  await chip.click();
  await expect(page.locator("[data-reader]")).toBeVisible();
  await expect(page.locator("[data-spot]").first()).toBeVisible();
  await expect(page.locator("#return-go")).toContainText("Back to Links");
  await page.click("#return-go");
  await expect(page.locator("#note-title")).toHaveValue("Links");
  // the note is unchanged by opening it (no spurious save)
  expect(await getFile(project, "notes/links.md")).toBe(body);
});

test("expand a highlight's comment into a note pinned to the passage", async ({ page }, info) => {
  await page.goto(`/p/${project}/read/${source}`);
  await selectText(page, 1, "magical things a program can do");
  await page.click("#sel-comment");
  await page.fill("#comment-input", "Why magical?");
  await page.click("#expand-note");
  await expect(page.locator("#note-title")).toHaveValue("Note on p. 1");
  await expect(page.locator("[data-note-editor] blockquote")).toContainText("magical things a program can do");
  await expect(page.locator("[data-note-editor]")).toContainText("Why magical?");
  await expect(page.locator("#note-anchor")).toContainText("Pinned to p. 1");
  const path = (await page.locator("#note-view").getAttribute("data-note"))!;
  const md = (await getFile(project, path))!;
  expect(md).toContain("anchor:");
  expect(md).toContain("quote: magical things a program can do");
  expect(md).toMatch(/\[p\. 1\]\(lh:\/\/source\//);
  // the highlight remembers its note
  await expect.poll(async () => (await getFile(project, `annotations/${source}.jsonl`))!.split("\n").filter(Boolean).map((l) => JSON.parse(l).note)).toContain(path);
  // back to the book: the note is a card in the margin
  await page.click("#return-go");
  await expect(page.locator(`[data-note-card="${path}"]`)).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/expand-${info.project.name}.png` });
  const card = page.locator(`[data-note-card="${path}"]`);
  await card.click();
  if (await card.getAttribute("data-marker")) await page.getByRole("button", { name: "Open note" }).click(); // a margin marker opens a small card first
  await expect(page.locator("#note-title")).toHaveValue("Note on p. 1");
});

test("a save whose answer is lost (the iPad app suspended mid-save) is retried without a false conflict", async ({ page }) => {
  await putFile(project, "notes/lost.md", "---\ntitle: Lost answer\n---\n\nStart.\n", "text/markdown");
  await page.goto(`/p/${project}/notes/lost.md`);
  const ed = page.locator("[data-note-editor]");
  await expect(ed).toContainText("Start.");
  // the first write reaches the server, but its answer never comes back
  let dropped = false;
  await page.route(/\/file\/notes\/lost\.md$/, async (route) => {
    if (route.request().method() === "PUT" && !dropped) { dropped = true; await route.fetch(); await route.abort("connectionreset"); return; }
    await route.continue();
  });
  await ed.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" One.");
  await expect.poll(() => dropped).toBe(true);
  await expect.poll(async () => (await getFile(project, "notes/lost.md")) ?? "").toContain("Start. One.");
  await page.keyboard.type(" Two."); // more typing before the retry
  await expect(page.locator("[data-save-state=idle]")).toBeAttached({ timeout: 15_000 });
  await expect(page.locator("#note-conflict")).toHaveCount(0);
  await expect.poll(async () => (await getFile(project, "notes/lost.md")) ?? "").toContain("Start. One. Two.");
});
