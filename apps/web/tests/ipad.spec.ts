// The iPad app (decision 0023, contract 11 §iPad bridge) at iPad size with touch: the full workspace, the same as on
// the PC, in the shell's WKWebView. The shell is mocked by an init script (window.lhHost with `ink: true` and
// window.webkit.messageHandlers.lh). The shell draws Pencil ink natively, so the web app reports where every ink
// layer is (`ink_layout`), shows the Pencil tools and answers the shell's pinch, Pencil taps and Pencil selection.
import { expect, test, type Page } from "@playwright/test";
import { newProject, putFile, redDotPng, SCREENS, selectText, showChrome, uploadBook } from "./env";

let project = "";
let source = "";
let inkSha = "";
test.beforeAll(async () => {
  project = await newProject();
  source = (await uploadBook(project)).id;
  // ink written by the iPad earlier (0006 files): the app must not show the PNG (the shell draws the live ink)
  inkSha = await putFile(project, `ink/${source}/0002.pkdrawing`, Buffer.from("not really a drawing"), "application/octet-stream");
  await putFile(project, `ink/${source}/0002.ink.png`, redDotPng(612 * 3, 792 * 3), "image/png");
  await putFile(project, `ink/${source}/0002.ink.json`, JSON.stringify({ v: 1, w: 612, h: 792, scale: 3, page: 2 }), "application/json");
  const body = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long note.`).join("\n\n");
  await putFile(project, "notes/inked.md", `---\ntitle: Inked\n---\n\n${body}\n`, "text/markdown");
  await putFile(project, "notes/inked.ink.json", JSON.stringify({ v: 1, w: 720, h: 400, scale: 3 }), "application/json");
});

const DEVICE = "ipad-0000test";
type Env = { id: string; type: string; payload: any };

test.beforeEach(async ({ page }) => {
  await page.addInitScript((device) => {
    (window as any).lhHost = { host: "ipad", device, ink: true, version: 2 };
    const log: any[] = [];
    (window as any).__bridge = log;
    (window as any).webkit = { messageHandlers: { lh: { postMessage: async (env: any) => { log.push(JSON.parse(JSON.stringify(env))); return { id: env.id, ok: true, result: { ok: true } }; } } } };
  }, DEVICE);
});

const bridge = (page: Page) => page.evaluate(() => (window as any).__bridge as Env[]);
const last = async (page: Page, type: string) => (await bridge(page)).filter((e) => e.type === type).pop()?.payload;
const emit = (page: Page, type: string, payload: unknown) => page.evaluate(([type, payload]) => (window as any).lhBridge.receive({ id: "", type, payload }), [type, payload] as const);
const layoutOf = async (page: Page, kind: "reader" | "note") => ((await last(page, "ink_layout"))?.scrollers ?? []).find((s: any) => s.id.startsWith(kind + ":"));

/** Where the DOM puts each page of a reader pane, in the scroller's content coordinates (what ink_layout reports). */
const domPages = (page: Page) => page.evaluate(() => {
  const el = document.querySelector<HTMLElement>("[data-viewer]")!;
  const b = el.getBoundingClientRect();
  const pages = [...el.querySelectorAll<HTMLElement>(".page")].map((p) => {
    const r = p.getBoundingClientRect();
    return { n: Number(p.dataset.page), x: r.left - b.left - el.clientLeft + el.scrollLeft, y: r.top - b.top - el.clientTop + el.scrollTop, w: r.width, h: r.height };
  });
  return { pages, rect: [b.left + el.clientLeft, b.top + el.clientTop, el.clientWidth, el.clientHeight], content: [el.scrollWidth, el.scrollHeight] };
});

/** Every page on screen is where the last ink_layout says (within 0.5 px), and so is the scroller. */
async function expectLayoutMatchesDom(page: Page) {
  await expect.poll(async () => {
    const l = await layoutOf(page, "reader");
    const d = await domPages(page);
    if (!l || !d.pages.length) return "no layout";
    const bad: string[] = [];
    for (const p of d.pages) {
      const i = p.n - l.pages.first;
      if (i < 0 || i * 4 >= l.pages.rects.length) { bad.push(`page ${p.n} missing`); continue; }
      const [x, y, w, h] = l.pages.rects.slice(i * 4, i * 4 + 4);
      if (Math.max(Math.abs(x - p.x), Math.abs(y - p.y), Math.abs(w - p.w), Math.abs(h - p.h)) > 0.5) bad.push(`page ${p.n}: ${[x, y, w, h]} vs ${[p.x, p.y, p.w, p.h]}`);
    }
    if (l.rect.some((v: number, k: number) => Math.abs(v - d.rect[k]) > 0.5)) bad.push(`rect ${l.rect} vs ${d.rect}`);
    if (Math.abs(l.content[1] - d.content[1]) > 1) bad.push(`content ${l.content} vs ${d.content}`);
    return bad.join("; ") || "ok";
  }, { timeout: 5000 }).toBe("ok");
}

test("iPad app: the PC workspace with the pdf.js reader; ink layers reported to the shell through zoom, pinch, spreads and Pages", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator('.page[data-page="1"] canvas[data-rendered]')).toHaveCount(1);
  await expect(page.locator("[data-reader]")).toBeVisible();
  // no ink PNG in the app: the shell draws the live ink
  await expect(page.locator(".page img.ink")).toHaveCount(0);

  // the Pencil strip floats over the page (ui-v4) while the Pencil is in use; the tool goes to the shell
  await emit(page, "pencil_active", { active: true });
  await expect(page.locator("[data-ink-strip] [data-ink-tool]")).toHaveCount(5);
  await expect.poll(() => last(page, "ink_tool")).toMatchObject({ tool: "pen" });

  // the layout: the scroller, every page in content px, the zoom, the ink files' versions
  await expectLayoutMatchesDom(page);
  let l = await layoutOf(page, "reader");
  expect(l).toMatchObject({ project, zoomable: true, pages: { prefix: `ink/${source}/`, first: 1 } });
  expect(l.pages.rects.length).toBe(4 * 3);
  expect(l.shas).toEqual({ [`ink/${source}/0002`]: inkSha });
  const z0 = l.scale;
  expect(l.pages.rects[2]).toBeCloseTo(612 * z0, 1);
  await page.screenshot({ path: `${SCREENS}/ipad-app-reader.png` });

  // scrolling alone sends no new layout (the shell follows the native scroll view itself)
  const seq0 = (await last(page, "ink_layout")).seq;
  await page.locator("[data-viewer]").evaluate((el) => { el.scrollTop = 300; });
  await page.waitForTimeout(900);
  expect((await last(page, "ink_layout")).seq).toBe(seq0);

  // zoom (the View menu): a new layout in the same frame as the DOM change
  await page.keyboard.press("v");
  await page.locator("[data-view-menu] [data-zoom-in]").click();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await layoutOf(page, "reader"))?.scale).toBeCloseTo(z0 * 1.15, 2);
  await expectLayoutMatchesDom(page);

  // the shell's pinch: zoom about the fingers; the page point under them stays put
  const viewer = (await page.locator("[data-viewer]").boundingBox())!;
  const fx = viewer.x + viewer.width * 0.4, fy = viewer.y + viewer.height * 0.5;
  const under = () => page.evaluate(([x, y]) => {
    const p = document.elementsFromPoint(x, y).find((e) => e.classList.contains("page")) as HTMLElement;
    const r = p.getBoundingClientRect();
    return { n: Number(p.dataset.page), u: (x - r.left) / r.width, v: (y - r.top) / r.height };
  }, [fx, fy]);
  const before = await under();
  const id = (await layoutOf(page, "reader")).id;
  const zBefore = (await layoutOf(page, "reader")).scale;
  await emit(page, "ink_pinch", { scroller: id, phase: "begin", scale: 1, x: fx, y: fy });
  for (const s of [1.1, 1.25, 1.4, 1.5]) { await emit(page, "ink_pinch", { scroller: id, phase: "change", scale: s, x: fx, y: fy }); await page.waitForTimeout(40); }
  await emit(page, "ink_pinch", { scroller: id, phase: "end", scale: 1.5, x: fx, y: fy });
  await expect.poll(async () => (await layoutOf(page, "reader"))?.scale).toBeCloseTo(zBefore * 1.5, 1);
  const after = await under();
  expect(after.n).toBe(before.n);
  const pw = (await layoutOf(page, "reader")).pages.rects[2];
  expect(Math.abs(after.u - before.u) * pw).toBeLessThan(2);
  expect(Math.abs(after.v - before.v) * pw * 792 / 612).toBeLessThan(2);
  await expectLayoutMatchesDom(page);

  // a CSS-scaled page layer (a zoom gesture before its re-render): the report follows the transform
  await page.evaluate(() => { const l = document.querySelector<HTMLElement>("[data-page-layer]")!; l.style.transformOrigin = "30% 20%"; l.style.transform = "scale(1.3)"; (window as any).lhInk.reportNow(); });
  await expectLayoutMatchesDom(page);
  await page.evaluate(() => { const l = document.querySelector<HTMLElement>("[data-page-layer]")!; l.style.transform = ""; (window as any).lhInk.reportNow(); });

  // two-up spreads: pages side by side
  const occl = async () => ((await last(page, "ink_layout"))?.occluders ?? []).length;
  const base = await occl(); // the undo capsule and the strip (and the reader's capsule while it shows)
  await page.keyboard.press("Control+0"); // back to fit
  await page.keyboard.press("v");
  await page.locator('[data-view-menu] [data-layout="two"]').click();
  // the open menu floats over the pages: the shell hides ink under it
  await expect.poll(occl).toBeGreaterThan(base);
  await expect.poll(async () => { const r = (await layoutOf(page, "reader"))?.pages.rects ?? []; return r.length >= 8 && r[1] === r[5] && r[4] > r[0]; }).toBe(true);
  await expectLayoutMatchesDom(page);

  // Pages mode: only the row on screen is laid out
  await page.locator('[data-view-menu] [data-nav-mode="pages"]').click();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await layoutOf(page, "reader"))?.pages.rects.length).toBeLessThanOrEqual(8);
  await expectLayoutMatchesDom(page);
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await layoutOf(page, "reader"))?.pages.first).toBeGreaterThan(1);
  await expectLayoutMatchesDom(page);
  await expect.poll(occl).toBeLessThanOrEqual(3); // the menu is gone: the capsules only
  await page.screenshot({ path: `${SCREENS}/ipad-app-pages.png` });
  await page.keyboard.press("v");
  await page.locator('[data-view-menu] [data-nav-mode="scroll"]').click();
  await page.locator('[data-view-menu] [data-layout="auto"]').click();
  await page.keyboard.press("Escape");
});

test("iPad app: the Pencil strip shows only while the Pencil is in use, or when opened from the reader's capsule", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator('.textLayer[data-page="1"][data-ready="1"]')).toHaveCount(1);
  const strip = page.locator("[data-ink-strip]"), undo = page.locator("[data-ink-undo]");
  // at launch and for fingers: nothing
  await expect(strip).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  await page.locator("[data-viewer]").evaluate((e) => { e.scrollTop = 300; });
  await page.locator("[data-viewer]").tap({ position: { x: 20, y: 300 } });
  await expect(strip).toHaveCount(0);
  // the Pencil touches or hovers: strip and undo capsule; idle for a while: gone again
  await emit(page, "pencil_active", { active: true });
  await expect(strip).toBeVisible();
  await expect(undo).toBeVisible();
  await emit(page, "pencil_active", { active: false });
  await expect(strip).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  // a double-tap asking for the colours shows it too
  await emit(page, "ink_palette", {});
  await expect(page.locator('[data-ink-options="pen"]')).toBeVisible();
  await emit(page, "pencil_active", { active: false });
  await expect(strip).toHaveCount(0);
  // the manual way in: the Pencil button in the reader's capsule (stays until Done, whatever the Pencil does)
  await showChrome(page);
  await page.locator("[data-ink-pencil-btn]").click();
  await expect(strip).toBeVisible();
  await emit(page, "pencil_active", { active: false });
  await expect(strip).toBeVisible();
  await page.locator("[data-ink-done]").click();
  await expect(strip).toHaveCount(0);
  // a reload: hidden again (never shown at launch)
  await page.reload();
  await expect(page.locator('.textLayer[data-page="1"][data-ready="1"]')).toHaveCount(1);
  await expect(strip).toHaveCount(0);
});

test("iPad app: the Pencil tool strip, Pencil taps and selection, pointer selection", async ({ page }) => {
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator('.textLayer[data-page="1"][data-ready="1"]')).toHaveCount(1);
  const tool = (t: string) => page.locator(`[data-ink-tool="${t}"]`);
  await emit(page, "pencil_active", { active: true });

  // the selected tool again: its options float under the bar (Goodnotes style), reported as an occluder
  await tool("pen").click();
  await expect(page.locator('[data-ink-options="pen"]')).toBeVisible();
  await expect.poll(async () => ((await last(page, "ink_layout"))?.occluders ?? []).length).toBeGreaterThanOrEqual(3); // options + strip + undo
  await page.locator('[data-ink-strip] [data-ink-color="#dc2626"]').click();
  await page.locator('[data-ink-options] [data-ink-width="3.5"]').click();
  await expect.poll(() => last(page, "ink_tool")).toEqual({ tool: "pen", color: "#dc2626", width: 3.5, eraser: "stroke" });
  await page.screenshot({ path: `${SCREENS}/ipad-app-pen-options.png` });
  await tool("highlighter").click();
  await expect(page.locator("[data-ink-options]")).toHaveCount(0);
  await expect.poll(() => last(page, "ink_tool")).toMatchObject({ tool: "highlighter", color: "#fde047" });
  await tool("eraser").click();
  await tool("eraser").click();
  await page.locator('[data-eraser="pixel"]').click();
  await expect.poll(() => last(page, "ink_tool")).toMatchObject({ tool: "eraser", eraser: "pixel" });
  await tool("lasso").click();
  await expect.poll(() => last(page, "ink_tool")).toMatchObject({ tool: "lasso" });

  // ⌘⇧D: the Pencil selects text, and back to the previous tool
  await page.keyboard.press("Meta+Shift+D");
  await expect(tool("select")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => last(page, "ink_tool")).toMatchObject({ tool: "select" });
  await page.keyboard.press("Meta+Shift+D");
  await expect(tool("lasso")).toHaveAttribute("aria-pressed", "true");

  // Pencil double-tap (the shell): the tool changes here too; squeeze/double-tap palette opens the options
  await emit(page, "ink_tool_changed", { tool: "eraser" });
  await expect(tool("eraser")).toHaveAttribute("aria-pressed", "true");
  await emit(page, "ink_palette", {});
  await expect(page.locator('[data-ink-options="pen"]')).toBeVisible();
  await tool("pen").click(); // closes the options

  // Done hides the strip and the undo capsule (the Pencil still draws), until the Pencil is put down and comes back
  await page.locator("[data-ink-done]").click();
  await expect(page.locator("[data-ink-strip]")).toHaveCount(0);
  await expect(page.locator("[data-ink-undo]")).toHaveCount(0);
  await emit(page, "pencil_active", { active: true });
  await expect(page.locator("[data-ink-strip]")).toHaveCount(0);
  await emit(page, "pencil_active", { active: false });
  await emit(page, "pencil_active", { active: true });
  await expect(page.locator("[data-ink-strip]")).toBeVisible();

  // undo / redo: enabled by the shell, sent to it
  await expect(page.locator("[data-ink-undo-btn]")).toBeDisabled();
  await emit(page, "ink_state", { canUndo: true, canRedo: false });
  await page.locator("[data-ink-undo-btn]").click();
  await expect.poll(() => last(page, "ink_undo")).toEqual({ action: "undo" });

  // a Pencil tap where nothing is drawn (WebKit ignores the Pencil): the shell asks for a click there
  const done = (await page.locator("[data-ink-done]").boundingBox())!;
  await emit(page, "ink_tap", { x: done.x + done.width / 2, y: done.y + done.height / 2 });
  await expect(page.locator("[data-ink-strip]")).toHaveCount(0);
  await emit(page, "pencil_active", { active: false });
  await emit(page, "pencil_active", { active: true });
  await expect(page.locator("[data-ink-strip]")).toBeVisible();

  // Pencil "Select text": a drag selects as a mouse would, and the selection menu comes up
  const span = (text: string) => page.locator('.textLayer[data-page="1"] span', { hasText: text }).first();
  await expect(span("magical things")).toBeVisible();
  const a = (await span("It is legal").boundingBox())!, b = (await span("magical things").boundingBox())!;
  await emit(page, "ink_select", { phase: "begin", x: a.x + 2, y: a.y + a.height / 2 });
  await emit(page, "ink_select", { phase: "change", x: b.x + 40, y: b.y + b.height / 2 });
  await emit(page, "ink_select", { phase: "end", x: b.x + 80, y: b.y + b.height / 2 });
  await expect(page.locator("#sel-menu")).toBeVisible();
  expect(await page.evaluate(() => getSelection()!.toString())).toContain("legal for one function");
  await page.screenshot({ path: `${SCREENS}/ipad-app-pencil-select.png` });
  await page.locator("#sel-ask").click();
  await expect(page.locator("#quote-tray [data-quote-card]")).toHaveCount(1);

  // trackpad / mouse pointer: a click-drag over the text selects it, as on the PC
  const c = (await span("For example").boundingBox())!;
  await page.mouse.move(c.x + 2, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width - 2, c.y + c.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator("#sel-menu")).toBeVisible();
  expect(await page.evaluate(() => getSelection()!.toString())).toContain("For example");
  // (finger long-press selection is WebKit's own; checked on the device)
  await selectText(page, 2, "is called the base case");
  await expect(page.locator("#sel-menu")).toBeVisible();
});

test("iPad app: the lasso is never the tool at launch (it would take the fingers from every page)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lh.ink.tools", JSON.stringify({ tool: "lasso", previous: "highlighter", pen: { color: "#2563eb", width: 2 } })));
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator('.textLayer[data-page="1"][data-ready="1"]')).toHaveCount(1);
  await expect.poll(async () => (await bridge(page)).filter((e) => e.type === "ink_tool").map((e) => e.payload.tool)).toContain("pen");
  expect((await bridge(page)).filter((e) => e.type === "ink_tool").map((e) => e.payload.tool)).not.toContain("lasso");
  expect(await last(page, "ink_tool")).toMatchObject({ tool: "pen", color: "#2563eb" });
  await emit(page, "pencil_active", { active: true });
  await expect(page.locator('[data-ink-tool="pen"]')).toHaveAttribute("aria-pressed", "true");
  // the other choices are kept
  await page.addInitScript(() => localStorage.setItem("lh.ink.tools", JSON.stringify({ tool: "highlighter" })));
  await page.reload();
  await expect.poll(() => last(page, "ink_tool")).toMatchObject({ tool: "highlighter" });
});

test("iPad app: a comment that wraps to two lines shows whole in the highlight box, also when opened again", async ({ page }) => {
  const COMMENT = "the tail is made of your heaviest users, not random noise. A design that's tuned for the median will fail exactly the people who use it most.";
  await page.goto(`/p/${project}/read/${source}`);
  await expect(page.locator('.textLayer[data-page="1"][data-ready="1"]')).toHaveCount(1);
  await selectText(page, 1, "it is also legal for a function to call itself");
  await page.click("#sel-comment");
  await page.fill("#comment-input", COMMENT);
  const fits = () => page.locator("#comment-input").evaluate((t) => ({ clipped: t.scrollHeight > t.clientHeight + 1, h: t.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(t).lineHeight) || 20 }));
  let f = await fits();
  expect(f.clipped, "while typing").toBe(false);
  expect(f.h).toBeGreaterThan(1.8 * f.lh);
  await page.keyboard.press("Enter");
  await expect(page.locator("#note-box")).toHaveCount(0);
  // opened again on the existing comment: measured after mount (and after the font is in), not one line
  const hl = page.locator("[data-hl]").first();
  const b = (await hl.boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.locator("#comment-input")).toHaveValue(COMMENT);
  await page.evaluate(() => document.fonts.ready);
  f = await fits();
  expect(f.clipped, "reopened").toBe(false);
  expect(f.h).toBeGreaterThan(1.8 * f.lh);
  await page.screenshot({ path: `${SCREENS}/ipad-comment-two-lines.png` });
  await page.keyboard.press("Escape");
});

test("iPad app: a note reports its column to the shell and keeps writing room below the shell's ink", async ({ page }) => {
  await page.goto(`/p/${project}/notes/inked.md`);
  await expect(page.locator("[data-note-editor]")).toContainText("Paragraph 40");
  await expect(page.locator("#note-ink")).toHaveCount(0);
  await emit(page, "pencil_active", { active: true });
  await expect(page.locator("[data-ink-strip]")).toBeVisible();

  const dom = () => page.evaluate(() => {
    const el = document.getElementById("note-view")!, col = document.getElementById("note")!.parentElement!; // the unzoomed wrapper
    const b = el.getBoundingClientRect(), a = col.getBoundingClientRect();
    return { x: a.left - b.left - el.clientLeft + el.scrollLeft, y: a.top - b.top - el.clientTop + el.scrollTop, w: a.width, h: a.height };
  });
  await expect.poll(async () => {
    const l = await layoutOf(page, "note"), d = await dom();
    if (!l) return "none";
    const s = l.surfaces[0];
    if (s.layer !== "notes/inked" || s.kind !== "note") return JSON.stringify(s);
    const off = Math.max(Math.abs(s.rect[0] - d.x), Math.abs(s.rect[1] - d.y), Math.abs(s.rect[2] - d.w), Math.abs(s.rect[3] - d.h));
    return off <= 0.5 && Math.abs(l.scale - d.w / 720) < 1e-3 ? "ok" : `${s.rect} vs ${JSON.stringify(d)}`;
  }).toBe("ok");
  expect((await layoutOf(page, "note")).shas).toEqual({});

  // the shell's ink reaches below the text: the note grows to hold it plus writing room
  const z = (await layoutOf(page, "note")).scale;
  await emit(page, "ink_extent", { layer: "notes/inked", h: 4000 });
  await expect.poll(async () => (await dom()).h).toBeGreaterThanOrEqual((4000 + 480) * z - 1);
  await expect.poll(async () => (await layoutOf(page, "note"))?.surfaces[0].rect[3]).toBeGreaterThanOrEqual((4000 + 480) * z - 1);
  await page.screenshot({ path: `${SCREENS}/ipad-app-note.png` });

  // a second pane: the book next to the note, each with its own scroller in the layout
  await page.keyboard.press("Alt+Backslash");
  await expect.poll(async () => ((await last(page, "ink_layout"))?.scrollers ?? []).length).toBeGreaterThanOrEqual(1);
});
