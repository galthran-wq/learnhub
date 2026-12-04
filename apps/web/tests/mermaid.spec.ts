// Mermaid on maps (contract §Maps): the "Insert a diagram" dialog, the `map_mermaid` client tool the tutor's
// map_add_mermaid uses, and pending diagrams (stored by the server with no app connected) converted on open.
import fs from "node:fs";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { getFile, newProject, putFile, SCREENS } from "./env";

let project = "";
const FLOW = "flowchart TD\n  A[Recursion] --> B{Base case?}\n  B -- yes --> C[Return]\n  B -- no --> D[Call itself]\n  D --> A";
const skeleton = (title: string) => JSON.stringify({
  type: "excalidraw-skeleton", title,
  elements: [
    { type: "rectangle", id: "old1", x: 0, y: 0, width: 220, height: 70, label: { text: "Existing" } },
    { type: "rectangle", id: "old2", x: 300, y: 0, width: 220, height: 70, label: { text: "Another" } },
  ],
});

test.beforeAll(async () => {
  project = await newProject();
  await putFile(project, "maps/dialog.excalidraw", skeleton("Dialog"), "application/json");
});

type Box = { id: string; x: number; y: number; w: number; h: number };
/** Obstacle boxes from a saved map file (shapes and free text; not arrows, lines or labels). */
function boxes(text: string): Box[] {
  const d = JSON.parse(text);
  return d.elements.filter((e: any) => !["arrow", "line"].includes(e.type) && !(e.type === "text" && e.containerId))
    .map((e: any) => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height }));
}
const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function newVsOld(text: string, oldIds: Set<string>) {
  const bs = boxes(text);
  const fresh = bs.filter((b) => !oldIds.has(b.id)), old = bs.filter((b) => oldIds.has(b.id));
  return fresh.flatMap((a) => old.filter((b) => hit(a, b)).map((b) => [a.id, b.id]));
}

async function openMap(page: Page, path: string) {
  await page.goto(`/p/${project}`);
  await page.click(`[data-map="${path}"]`);
  await expect(page.locator(`[data-map-canvas="${path}"][data-ready='1']`)).toBeVisible({ timeout: 30_000 });
}

test("map: insert a Mermaid flowchart via the dialog; editable elements, placed without overlaps, saved", async ({ page }, info) => {
  await openMap(page, "maps/dialog.excalidraw");
  await expect.poll(async () => (await getFile(project, "maps/dialog.excalidraw"))?.startsWith('{"appState"')).toBe(true);
  const before = (await getFile(project, "maps/dialog.excalidraw"))!;
  const oldIds = new Set<string>(JSON.parse(before).elements.map((e: any) => e.id));
  const oldLines = before.split("\n").filter((l) => l.startsWith(' {"')).map((l) => l.replace(/,$/, ""));

  await page.click("[data-mermaid-btn]");
  await expect(page.locator("[data-mermaid-dialog]")).toBeVisible();
  await page.fill("[data-mermaid-source]", "flowchart TD\n  A[Recursion] --> B{Base case?");
  await expect(page.locator("[data-mermaid-error]")).toBeVisible(); // a syntax error shows inline
  await expect(page.locator("[data-mermaid-insert]")).toBeDisabled();
  await page.fill("[data-mermaid-source]", FLOW);
  await expect(page.locator("[data-mermaid-preview] svg")).toBeVisible();
  await expect(page.locator("[data-mermaid-preview] svg text").first()).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/mermaid-dialog-${info.project.name}.png` });
  await page.click("[data-mermaid-insert]");
  await expect(page.locator("[data-mermaid-dialog]")).toHaveCount(0);

  // saved, normalized: every old element line unchanged (nothing moved), new shapes don't overlap old ones
  await expect.poll(async () => (await getFile(project, "maps/dialog.excalidraw"))?.includes('"originalText":"Base case?"'), { timeout: 10_000 }).toBe(true);
  const after = (await getFile(project, "maps/dialog.excalidraw"))!;
  expect(after.startsWith('{"appState"')).toBe(true);
  const lines = after.split("\n").filter((l) => l.startsWith(' {"')).map((l) => l.replace(/,$/, ""));
  for (const l of oldLines) expect(lines).toContain(l);
  const fresh = JSON.parse(after).elements.filter((e: any) => !oldIds.has(e.id));
  expect(fresh.map((e: any) => e.type)).toEqual(expect.arrayContaining(["rectangle", "diamond", "arrow", "text"]));
  expect(fresh.some((e: any) => e.type === "image")).toBe(false);
  expect(newVsOld(after, oldIds)).toEqual([]);
  for (const l of lines) expect(Object.keys(JSON.parse(l.replace(/,$/, "")))).toEqual(Object.keys(JSON.parse(l.replace(/,$/, ""))).sort());

  // editable: double-clicking a node's label opens Excalidraw's text editor on it
  const label = fresh.find((e: any) => e.type === "text" && e.text === "Recursion");
  expect(label?.containerId).toBeTruthy();
  const shape = fresh.find((e: any) => e.id === label.containerId);
  await page.evaluate((id) => {
    const a = (window as any).lhMap.api();
    a.setActiveTool({ type: "selection" });
    a.updateScene({ appState: { selectedElementIds: {} } });
    a.scrollToContent([a.getSceneElements().find((e: any) => e.id === id)], { animate: false });
  }, shape.id);
  await page.waitForTimeout(300);
  const pt = await page.evaluate(({ x, y }) => {
    const s = (window as any).lhMap.api().getAppState();
    return { x: (x + s.scrollX) * s.zoom.value + s.offsetLeft, y: (y + s.scrollY) * s.zoom.value + s.offsetTop };
  }, { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 });
  await page.mouse.dblclick(pt.x, pt.y);
  const editor = page.locator("textarea.excalidraw-wysiwyg");
  await expect(editor).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Recursion!");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await getFile(project, "maps/dialog.excalidraw"))?.includes('"text":"Recursion!"'), { timeout: 10_000 }).toBe(true);
});

test("map: a pending diagram from the server is drawn when the map opens", async ({ page }) => {
  // as maps.py's pending_diagram writes it (normalized), next to an existing box
  const ph = { id: "ai_mm_test", type: "rectangle", x: 260, y: 0, width: 360, height: 220, angle: 0, boundElements: [{ id: "ai_mm_test_t", type: "text" }], customData: { by: "ai", kind: "mermaid", mermaid: FLOW, links: { C: { note: "frames.md" } } }, groupIds: [], isDeleted: false, link: null, strokeStyle: "dashed" };
  const t = { id: "ai_mm_test_t", type: "text", x: 300, y: 80, width: 200, height: 60, text: "Diagram (Mermaid)", originalText: "Diagram (Mermaid)", containerId: "ai_mm_test", fontSize: 16, lineHeight: 1.25, groupIds: [], isDeleted: false };
  const old = { id: "keep", type: "rectangle", x: 0, y: 0, width: 220, height: 70, angle: 0, groupIds: [], isDeleted: false, boundElements: null };
  const file = `{"appState":{},"lh":{"title":"Pending","v":1},"source":"learnhub","type":"excalidraw","version":2,\n "elements": [\n ${[old, ph, t].map((e) => JSON.stringify(e)).join(",\n ")}\n ]}\n`;
  await putFile(project, "maps/pending.excalidraw", file, "application/json");
  await openMap(page, "maps/pending.excalidraw");
  await expect.poll(async () => (await getFile(project, "maps/pending.excalidraw"))?.includes('"text":"Call itself"'), { timeout: 15_000 }).toBe(true);
  const after = (await getFile(project, "maps/pending.excalidraw"))!;
  expect(after).not.toContain('"kind":"mermaid"');
  const els = JSON.parse(after).elements;
  const keep = els.find((e: any) => e.id === "keep");
  expect([keep.x, keep.y]).toEqual([0, 0]);
  expect(newVsOld(after, new Set(["keep"]))).toEqual([]);
  // ids derive from the placeholder's; the link on node C is set (customData.lh and the derived link)
  const c = els.find((e: any) => e.id === "ai_mm_test_C");
  expect(c.link).toBe("lh://note/frames.md");
  expect(c.customData).toMatchObject({ by: "ai", lh: { note: "frames.md" } });
});

test("map: box labels saved too narrow (measured before the fonts loaded) are re-measured on open and saved", async ({ page }) => {
  const box = { id: "nb", type: "rectangle", x: 0, y: 0, width: 230, height: 70, angle: 0, groupIds: [], isDeleted: false, boundElements: [{ id: "nb_t", type: "text" }] };
  const label = { id: "nb_t", type: "text", x: 40, y: 10, width: 120, height: 50, text: "Approach 1: global\ncollection of tweets", originalText: "Approach 1: global\ncollection of tweets", containerId: "nb", fontSize: 20, fontFamily: 5, lineHeight: 1.25, textAlign: "center", verticalAlign: "middle", autoResize: true, groupIds: [], isDeleted: false };
  const file = `{"appState":{},"lh":{"title":"Narrow","v":1},"source":"learnhub","type":"excalidraw","version":2,\n "elements": [\n ${[box, label].map((e) => JSON.stringify(e)).join(",\n ")}\n ]}\n`;
  await putFile(project, "maps/narrow.excalidraw", file, "application/json");
  await openMap(page, "maps/narrow.excalidraw");
  await expect.poll(async () => JSON.parse((await getFile(project, "maps/narrow.excalidraw"))!).elements.find((e: any) => e.id === "nb_t").width, { timeout: 15_000 }).toBeGreaterThan(150);
  const t = JSON.parse((await getFile(project, "maps/narrow.excalidraw"))!).elements.find((e: any) => e.id === "nb_t");
  expect(t.originalText).toBe(label.originalText);
});

test("map_mermaid client tool: the tutor's diagrams are converted on a connected app", async ({ page }) => {
  let route: WebSocketRoute | null = null;
  const replies = new Map<string, any>();
  await page.routeWebSocket(/\/api\/p\/[^/]+\/ws$/, (ws) => {
    const server = ws.connectToServer();
    route = ws;
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.id?.startsWith("fake_") && m.ok !== undefined) { replies.set(m.id, m); return; }
      server.send(raw);
    });
  });
  await page.goto(`/p/${project}`);
  await expect(page.locator('[data-map="maps/dialog.excalidraw"]')).toBeVisible();
  await expect.poll(() => route !== null).toBe(true);
  const call = async (id: string, payload: unknown) => {
    route!.send(JSON.stringify({ id, type: "map_mermaid", payload }));
    await expect.poll(() => replies.has(id), { timeout: 20_000 }).toBe(true);
    return replies.get(id);
  };
  const r = await call("fake_1", { mermaid: FLOW, id_prefix: "ai_mm_x_" });
  expect(r.ok).toBe(true);
  expect(r.result.nodes).toEqual({ A: "ai_mm_x_A", B: "ai_mm_x_B", C: "ai_mm_x_C", D: "ai_mm_x_D" });
  expect(r.result.elements.every((e: any) => ["rectangle", "diamond", "arrow", "text"].includes(e.type))).toBe(true);
  expect(r.result.elements.find((e: any) => e.id === "ai_mm_x_A_B")).toMatchObject({ type: "arrow", startBinding: { elementId: "ai_mm_x_A" }, endBinding: { elementId: "ai_mm_x_B" } });
  // the server's tests replay a real conversion (apps/server/tests/fixtures/mermaid_flowchart.json)
  if (process.env.LH_WRITE_MERMAID_FIXTURE) fs.writeFileSync(process.env.LH_WRITE_MERMAID_FIXTURE, JSON.stringify({ mermaid: FLOW, id_prefix: "ai_mm_x_", result: r.result }, null, 1) + "\n");

  const bad = await call("fake_2", { mermaid: "flowchart TD\n  A[x --> " });
  expect(bad).toMatchObject({ ok: false, error: { code: "bad_mermaid" } });
  const pie = await call("fake_3", { mermaid: 'pie title Pets\n  "Dogs": 3\n  "Cats": 2' });
  expect(pie).toMatchObject({ ok: false, error: { code: "unsupported_diagram" } });
});
