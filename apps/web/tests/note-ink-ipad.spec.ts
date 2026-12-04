// A note in the iPad shell with native ink (contract §iPad bridge, `lhHost.noteInk`; spike S8): the note is the
// whole document, so the shell's PencilKit layer can copy WebKit's own scroll view. The 720 px column sits at the
// document origin under a `width=720` viewport, the page scrolls (no inner scroller, no CSS zoom), the PNG overlay
// is left to the shell, `note_view` tells the shell which note is on screen and `ink_extent` grows the note.
import { expect, test } from "@playwright/test";
import { newProject, putFile, SCREENS } from "./env";

let project = "";
test.beforeAll(async () => {
  project = await newProject();
  const body = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of a long note.`).join("\n\n");
  await putFile(project, "notes/inked.md", `---\ntitle: Inked\ncreated: 2026-12-04T10:00:00Z\nauthor: you\nanchor: {"source": "book", "page": 3, "quote": "a quote"}\n---\n\n${body}\n`, "text/markdown");
  await putFile(project, "notes/inked.ink.json", JSON.stringify({ v: 1, w: 720, h: 400, scale: 3 }), "application/json");
  await putFile(project, "notes/plain.md", "---\ntitle: Plain\n---\n\nShort.\n", "text/markdown");
});

/** The mocked shell: window.lhHost and a bridge handler that logs every message. */
const shell = (noteInk: boolean) => {
  (window as any).lhHost = { host: "ipad", device: "ipad-0000ink", project: "", noteInk };
  const log: any[] = [];
  (window as any).__bridge = log;
  (window as any).webkit = { messageHandlers: { lh: { postMessage: async (env: any) => { log.push(env); return { id: env.id, ok: true, result: { ok: true } }; } } } };
};

test("iPad note with native ink: the note is the document, the shell learns the note and grows it", async ({ page }) => {
  await page.addInitScript(shell, true);
  const bridge = () => page.evaluate(() => (window as any).__bridge as any[]);
  await page.goto(`/p/${project}/notes/inked.md?host=ipad`);
  await expect(page.locator("[data-note-editor]")).toContainText("Paragraph 30");

  // the shell is told which note is on screen (it derives the ink files from the path, contract §Notes)
  await expect.poll(async () => (await bridge()).filter((e) => e.type === "note_view").pop()?.payload).toEqual({ path: "notes/inked.md", column: 720 });
  expect(await page.locator('meta[name="viewport"]').getAttribute("content")).toContain("width=720");
  await expect(page.locator("html")).toHaveClass(/note-ink-host/);

  // the column is at the document origin, 720 CSS px wide, unzoomed; no PNG overlay (the shell draws the ink)
  const geo = () => page.evaluate(() => {
    const r = document.getElementById("note")!.getBoundingClientRect();
    return { left: r.left + scrollX, top: r.top + scrollY, width: r.width, height: r.height, zoom: getComputedStyle(document.getElementById("note")!).zoom, scrollY, doc: document.scrollingElement!.scrollHeight };
  });
  let g = await geo();
  expect(g).toMatchObject({ left: 0, top: 0, width: 720 });
  expect(["1", "normal", ""]).toContain(g.zoom);
  await expect(page.locator("#note-ink")).toHaveCount(0);
  // writing room below the last text
  const last = await page.locator("[data-note-editor] p").last().evaluate((el) => el.getBoundingClientRect().bottom + scrollY);
  expect(g.height - last).toBeGreaterThanOrEqual(479.5);

  // the document itself scrolls (WebKit's scroll view), not an inner element
  await page.evaluate(() => scrollTo(0, 600));
  await expect.poll(async () => (await geo()).scrollY).toBeGreaterThan(500);
  g = await geo();
  expect(g.top).toBe(0);
  expect(await page.locator("#note-view").evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);

  // the meta line has the same height as on the PC (touch sizing must not move the text under the ink)
  expect((await page.locator("[data-note-meta]").boundingBox())!.height).toBeCloseTo(28, 0);

  // ink below the text: the note grows to hold it plus writing room
  await page.evaluate(() => (window as any).lhBridge.receive({ id: "", type: "ink_extent", payload: { h: 4000 } }));
  await expect.poll(async () => (await geo()).height).toBeGreaterThanOrEqual(4479.5);
  await page.screenshot({ path: `${SCREENS}/note-ink-host.png` });

  // leaving the note: the shell is told, the viewport and page scrolling come back
  await page.evaluate((p) => { history.pushState(null, "", `/p/${p}?host=ipad`); dispatchEvent(new PopStateEvent("popstate")); }, project);
  await expect.poll(async () => (await bridge()).filter((e) => e.type === "note_view").pop()?.payload).toEqual({ path: null });
  expect(await page.locator('meta[name="viewport"]').getAttribute("content")).not.toContain("width=720");
  await expect(page.locator("html")).not.toHaveClass(/note-ink-host/);
});

test("iPad note without native ink (older shells): the panel keeps its own scroller and the PNG overlay", async ({ page }) => {
  await page.addInitScript(shell, false);
  await page.goto(`/p/${project}/notes/inked.md?host=ipad`);
  await expect(page.locator("[data-note-editor]")).toContainText("Paragraph 30");
  await expect(page.locator("#note-ink")).toHaveCount(1);
  await expect(page.locator("html")).not.toHaveClass(/note-ink-host/);
  expect(await page.locator('meta[name="viewport"]').getAttribute("content")).not.toContain("width=720");
  const bridge = await page.evaluate(() => (window as any).__bridge as any[]);
  expect(bridge.filter((e) => e.type === "note_view")).toHaveLength(0);
  expect(await page.locator("#note-view").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});
