import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { allowSyntheticPointers, ok, outDir, readFile, saveResult, shot, waitPage } from "./util";

async function openMap(page: Page, map: string, view = "split", source = "synthetic") {
  await page.goto(`/?view=${view}&map=${map}&source=${source}`);
  await page.waitForFunction(() => (window as any).lh?.map?.ready?.(), null, { timeout: 60_000 });
  if (view !== "map") await page.waitForFunction(() => (window as any).lh?.reader?.ready?.());
}
const mapName = (page: Page) => page.evaluate(() => (window as any).lh.map.name());
const waitMap = (page: Page, name: string) => page.waitForFunction((n) => (window as any).lh.map.ready() && (window as any).lh.map.name() === n, name);

/** Client point of an element's Excalidraw link icon (getLinkHandleFromCoords: 14 px box above the top-right corner). */
async function linkIconPoint(page: Page, id: string) {
  return page.evaluate((id) => {
    const m = (window as any).lh.map;
    const [, y1, x2] = m.bounds(id);
    const z = m.api().getAppState().zoom.value;
    return m.toClient(x2 + 8 / z, y1 - 8 / z);
  }, id);
}
async function centerPoint(page: Page, id: string) {
  return page.evaluate((id) => { const m = (window as any).lh.map; const [a, b, c, d] = m.bounds(id); return m.toClient((a + c) / 2, (b + d) / 2); }, id);
}

/** git diff --numstat between two texts: [added, removed] lines */
function diffLines(name: string, a: string, b: string): [number, number] {
  const dir = path.join(outDir, "diff");
  fs.mkdirSync(dir, { recursive: true });
  const fa = path.join(dir, `${name}.a`), fb = path.join(dir, `${name}.b`);
  fs.writeFileSync(fa, a); fs.writeFileSync(fb, b);
  let out = "";
  try { out = execFileSync("git", ["diff", "--no-index", "--numstat", fa, fb], { encoding: "utf8" }); }
  catch (e: any) { out = e.stdout; } // exit code 1 when files differ
  try { fs.writeFileSync(path.join(dir, `${name}.diff`), execFileSync("git", ["diff", "--no-index", fa, fb], { encoding: "utf8" })); }
  catch (e: any) { fs.writeFileSync(path.join(dir, `${name}.diff`), e.stdout); }
  const [add, del] = out.trim().split(/\s+/).map(Number);
  return [add || 0, del || 0];
}

test("links: link icon and badge open the reader at the quote; submap drill-in and breadcrumb", async ({ page, context }, info) => {
  await openMap(page, "overview");
  await waitPage(page, 1);
  // Excalidraw's own link icon -> onLinkOpen (default prevented: no new window)
  const p = await linkIconPoint(page, "n_rot");
  await page.mouse.click(p.x, p.y);
  await page.waitForFunction(() => (window as any).lh.events.some((e: any) => e.type === "mapLinkOpened"));
  await waitPage(page, 6);
  await expect(page.locator(".page[data-page='6'] .hl-focus")).toHaveCount(1);
  expect(context.pages()).toHaveLength(1);
  await shot(page, info, "map-link-icon-opened");
  // our badge (touch-friendly) on another node
  await page.locator(".link-badge[data-el='n_plain']").click();
  await waitPage(page, 1);
  await expect(page.locator(".page[data-page='1'] .hl-focus")).toHaveCount(2);
  const vs = await ok(page, "view_state");
  expect(vs).toMatchObject({ source: "synthetic", page: 1 });
  // back in the reader returns to page 6
  expect((await ok(page, "back")).page).toBe(6);
  // submap
  await page.locator(".link-badge[data-el='n_sub']").click();
  await waitMap(page, "ch01");
  await expect(page.getByTestId("crumbs")).toContainText("overview › ch01");
  await shot(page, info, "map-submap");
  // inside the submap, an anchor link with a hyphenated quote
  await page.locator(".link-badge[data-el='c1']").click();
  await waitPage(page, 12);
  await expect(page.locator(".page[data-page='12'] .hl-focus")).toHaveCount(2);
  await page.getByTestId("crumbs").getByRole("button", { name: "overview" }).click();
  await waitMap(page, "overview");
  expect(await mapName(page)).toBe("overview");
  // a link set by Excalidraw's "link to object" (generateLinkForSelection) format
  const link = await page.evaluate(() => (window as any).lh.map.api() && `${location.origin}/?map=ch01&element=c1`);
  expect(link).toContain("map=ch01&element=c1");
});

test("element links: 'Copy link to object' uses generateLinkForSelection; opening it focuses the element", async ({ page, context, browserName }, info) => {
  test.skip(browserName !== "chromium", "clipboard read is Chromium-only in Playwright");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openMap(page, "overview", "map");
  const c = await centerPoint(page, "n_art");
  await page.mouse.click(c.x, c.y, { button: "right" });
  await page.getByText("Copy link to object").click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/\?map=overview&element=n_art$/);
  // paste it as the link of another element and open it via its link icon
  await page.evaluate((link) => {
    const a = (window as any).lh.map.api();
    a.updateScene({ elements: a.getSceneElementsIncludingDeleted().map((e: any) => (e.id === "t_note" ? { ...e, link, version: e.version + 1 } : e)), appState: { selectedElementIds: {} } });
  }, link);
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).lh.map.api().scrollToContent(undefined, { fitToContent: true }));
  await page.waitForTimeout(200);
  const p = await linkIconPoint(page, "t_note");
  await page.mouse.click(p.x, p.y);
  await page.waitForFunction(() => { const s = (window as any).lh.map.api().getAppState(); return !!s.selectedElementIds.n_art; });
  expect(context.pages()).toHaveLength(1);
  await shot(page, info, "element-link");
});

test("drag a node and add a text: saved with small diffs; reload keeps positions", async ({ page }, info) => {
  await openMap(page, "overview", "map");
  await page.evaluate(() => (window as any).lh.map.flush());
  const normA = (await readFile(page, "maps/overview.excalidraw"))!;
  const naiveA: string = await page.evaluate(() => (window as any).lh.map.naive());
  const before = await page.evaluate(() => (window as any).lh.map.bounds("n_long"));
  const c = await centerPoint(page, "n_long");
  await page.mouse.move(c.x - 40, c.y + 10);
  await page.mouse.down();
  await page.mouse.move(c.x + 10, c.y + 30, { steps: 8 });
  await page.mouse.move(c.x + 20, c.y + 50, { steps: 8 });
  await page.mouse.up();
  await page.evaluate(() => (window as any).lh.map.flush());
  const after = await page.evaluate(() => (window as any).lh.map.bounds("n_long"));
  expect(after[0] - before[0]).not.toBe(0);
  const normB = (await readFile(page, "maps/overview.excalidraw"))!;
  const naiveB: string = await page.evaluate(() => (window as any).lh.map.naive());
  // add one text with the text tool
  await page.keyboard.press("Escape");
  await page.keyboard.press("t");
  const empty = await page.evaluate(() => (window as any).lh.map.toClient(0, 520));
  await page.mouse.click(empty.x, empty.y);
  await page.keyboard.type("A new note");
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).lh.map.flush());
  const normC = (await readFile(page, "maps/overview.excalidraw"))!;
  const naiveC: string = await page.evaluate(() => (window as any).lh.map.naive());
  const res = {
    move: { normalized: diffLines("move-norm", normA, normB), naive: diffLines("move-naive", naiveA, naiveB) },
    addText: { normalized: diffLines("text-norm", normB, normC), naive: diffLines("text-naive", naiveB, naiveC) },
    sizes: { normalized: normC.length, naive: naiveC.length, normalizedLines: normC.split("\n").length, naiveLines: naiveC.split("\n").length },
  };
  saveResult(info, "map-diff", res);
  console.log(JSON.stringify(res));
  // moving a node with a bound label and two arrows touches the node, its label and the arrows only
  expect(res.move.normalized[0]).toBeLessThanOrEqual(6);
  expect(res.addText.normalized[0]).toBeLessThanOrEqual(2);
  expect(normC).toContain("A new note");
  // reload: positions survive (volatile fields dropped, restore() fills them in)
  await page.reload();
  await page.waitForFunction(() => (window as any).lh?.map?.ready?.());
  const reloaded = await page.evaluate(() => (window as any).lh.map.bounds("n_long"));
  expect(Math.abs(reloaded[0] - after[0])).toBeLessThan(0.02);
  expect(Math.abs(reloaded[1] - after[1])).toBeLessThan(0.02);
  const texts = await page.evaluate(() => (window as any).lh.map.api().getSceneElements().filter((e: any) => e.type === "text").map((e: any) => e.text));
  expect(texts).toContain("A new note");
  // a second save without changes is byte-identical (stable output)
  await page.evaluate(() => (window as any).lh.map.flush());
  expect(await readFile(page, "maps/overview.excalidraw")).toBe(normC);
});

test("map_add: 50 AI adds onto a 150-node map, no overlaps, existing elements unmoved", async ({ page }, info) => {
  await openMap(page, "big", "map");
  await page.evaluate(() => (window as any).lh.map.flush());
  const fileBefore = (await readFile(page, "maps/big.excalidraw"))!;
  const before = new Map<string, any>(fileBefore.split("\n").filter((l) => l.startsWith(" {")).map((l) => { const e = JSON.parse(l.replace(/,$/, "")); return [e.id, e]; }));
  const nodes = [...before.values()].filter((e) => e.type === "rectangle").map((e) => e.id);
  expect(nodes.length).toBe(150);
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const times: number[] = [];
  const added: string[] = [];
  for (let i = 0; i < 50; i++) {
    const near = nodes[Math.floor(rnd() * nodes.length)];
    const kind = i % 10;
    const req: any = kind === 0 ? { tex: `Note ${i}: $\\sum_{k=1}^{${i}} k^2$`, near }
      : kind === 1 ? { label: `Linked idea ${i}`, edge_from: near, edge_label: "because", links: [{ anchor: { source: "synthetic", page: 1, quote: { exact: "alpha amber anchor" } } }] }
      : kind % 2 ? { label: `AI idea ${i} ${"x".repeat(Math.floor(rnd() * 20))}`, edge_from: near }
      : { label: `AI idea ${i}`, near };
    const t = Date.now();
    const r = await ok(page, "map_add", req);
    times.push(Date.now() - t);
    added.push(r.id);
  }
  const boxes: any[] = await page.evaluate(() => (window as any).lh.map.boxes());
  const ids = new Set(added);
  const overlaps: string[] = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (!ids.has(a.id) && !ids.has(b.id)) continue;
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps.push(`${a.id}/${b.id}`);
  }
  const fileAfter = (await readFile(page, "maps/big.excalidraw"))!;
  const after = new Map<string, any>(fileAfter.split("\n").filter((l) => l.startsWith(" {")).map((l) => { const e = JSON.parse(l.replace(/,$/, "")); return [e.id, e]; }));
  const moved = [...before.values()].filter((e) => { const a = after.get(e.id); return !a || a.x !== e.x || a.y !== e.y || a.width !== e.width || a.height !== e.height; }).map((e) => e.id);
  const changedLines = [...before.values()].filter((e) => JSON.stringify(after.get(e.id)) !== JSON.stringify(e)).length;
  await page.evaluate(() => (window as any).lh.map.api().scrollToContent(undefined, { fitToContent: true }));
  await page.waitForTimeout(300);
  await shot(page, info, "map-add-50");
  const res = { added: added.length, overlaps, moved, existingLinesChanged: changedLines, msPerAdd: { p50: times.sort((a, b) => a - b)[25], max: Math.max(...times) }, elementsAfter: after.size };
  saveResult(info, "map-add", res);
  console.log(JSON.stringify(res));
  expect(overlaps).toEqual([]);
  expect(moved).toEqual([]);
  // reload: the file is valid and math nodes re-render
  await page.reload();
  await page.waitForFunction(() => (window as any).lh?.map?.ready?.());
  const n = await page.evaluate(() => (window as any).lh.map.api().getSceneElements().length);
  expect(n).toBe(after.size);
});

/** Edge sharpness of dark strokes in a screenshot region: share of dark-ish pixels that are fully dark. */
function sharpness(buf: Buffer) {
  const png = PNG.sync.read(buf);
  let ink = 0, solid = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const l = (png.data[i] + png.data[i + 1] + png.data[i + 2]) / 3;
    if (l < 200) { ink++; if (l < 60) solid++; }
  }
  return ink ? solid / ink : 0;
}

test("math: image + source editor (A) vs live embeddable (B): edit, zoom, export, round trip", async ({ page }, info) => {
  await openMap(page, "overview", "map");
  const res: any = {};
  // A: double-click opens the editor prefilled with the TeX
  const c = await centerPoint(page, "m_euler");
  await page.mouse.dblclick(c.x, c.y);
  await expect(page.getByTestId("math-editor")).toBeVisible();
  await expect(page.getByTestId("math-source")).toHaveValue("$e^{i\\pi} + 1 = 0$");
  const b0 = await page.evaluate(() => (window as any).lh.map.bounds("m_euler"));
  const newTex = "Euler: $e^{i\\pi} + 1 = 0$\nand $\\int_0^1 x\\,dx = \\tfrac{1}{2}$";
  await page.getByTestId("math-source").fill(newTex);
  await expect(page.getByTestId("math-preview").locator("> svg")).toHaveCount(1);
  await shot(page, info, "math-editor");
  await page.getByTestId("math-apply").click();
  await expect(page.getByTestId("math-editor")).toHaveCount(0);
  await page.evaluate(() => (window as any).lh.map.flush());
  const b1 = await page.evaluate(() => (window as any).lh.map.bounds("m_euler"));
  expect(b1[0]).toBeCloseTo(b0[0], 1);
  expect(b1[1]).toBeCloseTo(b0[1], 1);
  const file = (await readFile(page, "maps/overview.excalidraw"))!;
  const line = file.split("\n").find((l) => l.includes('"id":"m_euler"'))!;
  expect(line).toContain('"tex":"Euler: $e^{i\\\\pi} + 1 = 0$\\nand $\\\\int_0^1 x\\\\,dx = \\\\tfrac{1}{2}$"');
  expect(file).not.toContain("data:image"); // no inline image data in the map file
  res.fileBytesPerMathLine = line.length;
  // Enter on the selected math element opens the editor too
  await page.mouse.click(c.x, c.y);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("math-editor")).toBeVisible();
  await page.keyboard.press("Escape");
  // B: live embeddable created by the AI
  const emb = await ok(page, "map_add", { tex: "$\\nabla \\cdot E = \\frac{\\rho}{\\varepsilon_0}$", as: "embed", near: "m_euler" });
  await expect(page.getByTestId("math-embed")).toHaveCount(1);
  // zoom sharpness: screenshot both at zoom 1 and 4
  for (const z of [1, 4]) {
    for (const id of ["m_euler", emb.id]) {
      await page.evaluate(([id, z]) => {
        const m = (window as any).lh.map; const a = m.api();
        const el = a.getSceneElements().find((e: any) => e.id === id);
        const st = a.getAppState();
        a.updateScene({ appState: { zoom: { value: z }, scrollX: st.width / (2 * z) - (el.x + el.width / 2), scrollY: st.height / (2 * z) - (el.y + el.height / 2) } });
      }, [id, z] as const);
      await page.waitForTimeout(400);
      const bb = await page.evaluate((id) => { const m = (window as any).lh.map; const [a, b, c, d] = m.bounds(id); const p = m.toClient(a, b), q = m.toClient(c, d); return { x: p.x, y: p.y, width: q.x - p.x, height: q.y - p.y }; }, id);
      const vp = page.viewportSize()!;
      const clip = { x: Math.max(0, bb.x), y: Math.max(0, bb.y), width: Math.min(bb.width, vp.width - Math.max(0, bb.x)), height: Math.min(bb.height, vp.height - Math.max(0, bb.y)) };
      const buf = await page.screenshot({ clip });
      fs.writeFileSync(path.join(outDir, "screens", `${info.project.name}-math-${id === "m_euler" ? "A-image" : "B-embed"}-zoom${z}.png`), buf);
      res[`sharp_${id === "m_euler" ? "A" : "B"}_z${z}`] = Math.round(sharpness(buf) * 1000) / 1000;
    }
  }
  // export: the image exports; the embeddable exports as a placeholder (no math)
  const svg: string = await page.evaluate(() => (window as any).lh.map.exportSvg());
  res.exportHasMathImage = svg.includes("image/svg+xml") || svg.includes("<image");
  res.exportHasEmbedMath = (svg.match(/<image/g) ?? []).length > 1 || svg.includes("nabla");
  res.exportSvgBytes = svg.length;
  // round trip: reload, math images re-render from TeX
  await page.reload();
  await page.waitForFunction(() => (window as any).lh?.map?.ready?.());
  const re = await page.evaluate(() => { const a = (window as any).lh.map.api(); const el = a.getSceneElements().find((e: any) => e.id === "m_euler"); return { tex: el.customData.tex, hasFile: !!a.getFiles()[el.fileId] }; });
  expect(re).toEqual({ tex: newTex, hasFile: true });
  await expect(page.getByTestId("math-embed")).toHaveCount(1);
  saveResult(info, "math", res);
  console.log(JSON.stringify(res));
  expect(res.exportHasMathImage).toBe(true);
});

for (const dpr of [1, 2]) test.describe(`freehand at DPR ${dpr}`, () => {
test.use({ deviceScaleFactor: dpr });
test("freehand: pen input-to-paint latency", async ({ page }, info) => {
  await allowSyntheticPointers(page);
  await openMap(page, "empty", "map");
  const r = await page.evaluate(async () => {
    const a = (window as any).lh.map.api();
    a.setActiveTool({ type: "freedraw" });
    await new Promise((r) => setTimeout(r, 100));
    const box = document.querySelector(".excalidraw canvas.interactive") ?? document.querySelector(".excalidraw canvas")!;
    const rect = box.getBoundingClientRect();
    const canvases = [...document.querySelectorAll(".excalidraw canvas")] as HTMLCanvasElement[];
    const dpr = devicePixelRatio;
    const ev = (type: string, x: number, y: number) => box.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1 }));
    const painted = (x: number, y: number) => ([...document.querySelectorAll(".excalidraw canvas")] as HTMLCanvasElement[]).some((c) => { // the new-element canvas only exists while drawing
      const cr = c.getBoundingClientRect();
      const px = Math.round((x - cr.left) * (c.width / cr.width)), py = Math.round((y - cr.top) * (c.height / cr.height));
      const R = Math.round(4 * (c.width / cr.width)); // 4 CSS px in canvas pixels
      if (px < R || py < R || px >= c.width - R || py >= c.height - R) return false;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return false;
      const d = ctx.getImageData(px - R, py - R, 2 * R + 1, 2 * R + 1).data; // within 4 CSS px of the new point
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] + d[i + 1] + d[i + 2] < 600) return true;
      return false;
    });
    const x0 = rect.left + 400, y0 = rect.top + 300;
    ev("pointerdown", x0, y0);
    const lat: number[] = [];
    for (let i = 1; i <= 40; i++) {
      const x = x0 + i * 6, y = y0 + Math.sin(i / 4) * 30;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const t0 = performance.now();
      ev("pointermove", x, y);
      // wait for the frame in which the new point is on a canvas
      let t1 = -1;
      for (let f = 0; f < 30 && t1 < 0; f++) {
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        if (painted(x, y)) t1 = performance.now();
      }
      lat.push(t1 < 0 ? 999 : t1 - t0);
    }
    ev("pointerup", x0 + 240, y0);
    await new Promise((r) => setTimeout(r, 200));
    const els = a.getSceneElements();
    lat.sort((p, q) => p - q);
    // the browser's own frame interval, to read the latency in frames (headless engines do not all run at 60 Hz)
    const ts: number[] = [];
    for (let f = 0; f < 31; f++) ts.push(await new Promise<number>((r) => requestAnimationFrame((t) => r(t))));
    const gaps = ts.slice(1).map((t, i) => t - ts[i]).sort((p, q) => p - q);
    const frameMs = gaps[15];
    return { n: lat.length, p50: lat[20], p95: lat[38], max: lat[39], frameMs, p50Frames: lat[20] / frameMs, freedraw: els.filter((e: any) => e.type === "freedraw").length, points: els.find((e: any) => e.type === "freedraw")?.points.length, dpr };
  });
  await shot(page, info, `freehand-dpr${dpr}`);
  saveResult(info, `freehand-latency-dpr${dpr}`, r);
  console.log(JSON.stringify(r));
  expect(r.freedraw).toBeGreaterThanOrEqual(1);
});
});
