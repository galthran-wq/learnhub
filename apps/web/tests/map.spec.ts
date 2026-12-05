import { expect, test } from "@playwright/test";
import { getFile, newProject, putFile, SCREENS, uploadBook, paletteRun } from "./env";

let project = "";
let source = "";
const Q = "The bottom of the stack, where n=0, is called the base case.";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  // a map written without a browser (as the tutor does): a skeleton, converted and normalized on first open
  const skel = {
    type: "excalidraw-skeleton", title: "Chapter map",
    elements: [
      { type: "rectangle", id: "base", x: 0, y: 0, width: 220, height: 70, label: { text: "Base case" }, link: `lh://source/${source}?page=2&q=${encodeURIComponent(Q)}` },
      { type: "rectangle", id: "sub", x: 320, y: 0, width: 220, height: 70, label: { text: "Recursion in detail" }, link: "lh://map/chapter/recursion" },
      { type: "rectangle", id: "free", x: 0, y: 160, width: 220, height: 70, label: { text: "Exercises" } },
      { type: "arrow", id: "a1", start: { id: "base" }, end: { id: "sub" } },
    ],
  };
  await putFile(project, "maps/chapter.excalidraw", JSON.stringify(skel), "application/json");
  await putFile(project, "maps/chapter/recursion.excalidraw", JSON.stringify({ type: "excalidraw-skeleton", title: "Recursion", elements: [{ type: "rectangle", id: "r1", x: 0, y: 0, width: 200, height: 60, label: { text: "countdown" } }] }), "application/json");
  await putFile(project, "notes/frames.md", "---\ntitle: Frames\n---\n\nOne frame per call.\n", "text/markdown");
});

test("map: link badge opens the passage, the back pill returns; submaps; linking an element", async ({ page }, info) => {
  await page.goto(`/p/${project}`);
  await expect(page.locator('[data-map="maps/chapter.excalidraw"]')).toContainText("1 submap");
  await page.click('[data-map="maps/chapter.excalidraw"]');
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeVisible({ timeout: 30_000 });

  // saved back normalized: one element per line, lh:// links kept
  await expect.poll(async () => (await getFile(project, "maps/chapter.excalidraw"))?.startsWith('{"appState"')).toBe(true);
  const saved = (await getFile(project, "maps/chapter.excalidraw"))!;
  expect(saved).toContain('"link":"lh://source/');
  expect(saved.split("\n").filter((l) => l.startsWith(' {"')).length).toBeGreaterThanOrEqual(4);
  await page.screenshot({ path: `${SCREENS}/map-${info.project.name}.png` });

  // the badge on the linked box opens the book at the passage, highlighted
  await page.click('[data-badge="base"]');
  await expect(page.locator("[data-reader]")).toBeVisible();
  await expect(page.locator("[data-spot]").first()).toBeVisible();
  await expect(page.locator("[data-page-input]")).toHaveValue("2");
  await expect(page.locator("#return-go")).toContainText("Back to Chapter");
  await page.click("#return-go");
  await expect(page.locator("[data-map-canvas][data-ready='1']")).toBeVisible();

  // a submap link drills in; its crumbs and the back pill lead back
  await page.click('[data-badge="sub"]');
  await expect(page.locator('[data-map-canvas="maps/chapter/recursion.excalidraw"]')).toBeVisible();
  await expect(page.locator("#map-crumbs")).toContainText("Chapter");
  await page.click("#return-go");
  await expect(page.locator('[data-map-canvas="maps/chapter.excalidraw"][data-ready="1"]')).toBeVisible();

  // link the free box to a note from ⌘K (there is no link tool in the map's chrome)
  await page.evaluate(() => { const a = (window as any).lhMap.api(); a.updateScene({ appState: { selectedElementIds: { free: true } } }); });
  await paletteRun(page, "link to a note", "map.link.note");
  await page.locator('[data-palette] [data-command="map.link.note.notes/frames.md"]').click();
  await expect(page.locator('[data-badge="free"]')).toHaveText("→ Frames");
  await expect.poll(async () => await getFile(project, "maps/chapter.excalidraw"), { timeout: 10_000 }).toContain('"link":"lh://note/frames.md"');
  await page.click('[data-badge="free"]');
  await expect(page.locator("#note-title")).toHaveValue("Frames");
});
