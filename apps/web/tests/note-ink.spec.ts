// The iPad's note ink on the PC (0017, 0006, contract §Notes): <slug>.ink.png covers [0, 0, w, h] of note space
// (CSS px from the top-left of the 720 px #note column) at `scale` px per px, and is stretched to w × h at the
// column origin. Checked in the pixels: ink drawn by the "iPad" under a line of text lands under that line at
// any zoom of the column, as in spike S8's pc-render check.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxesPng, newProject, putFile, SCREENS } from "./env";

let project = "";
test.beforeAll(async () => { project = await newProject(); });

const magenta = [230, 0, 230, 255] as [number, number, number, number];

/** A note-space rect of an element (CSS px from #note's top-left, unzoomed). */
async function noteRect(el: Locator) {
  return el.evaluate((e) => {
    const note = document.getElementById("note")!.getBoundingClientRect();
    const z = note.width / 720;
    const r = e.getBoundingClientRect();
    return { x: (r.left - note.left) / z, y: (r.top - note.top) / z, w: r.width / z, h: r.height / z, zoom: z };
  });
}

/** Bounding box (note px) of the magenta pixels in a screenshot of the page. */
async function inkBox(page: Page) {
  const shot = (await page.screenshot()).toString("base64");
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const dpr = img.width / innerWidth;
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      // the solid middle of the strokes (edges are blended by the scaling)
      if (px[i] > 170 && px[i + 1] < 110 && px[i + 2] > 170) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    if (x1 < 0) return null;
    const note = document.getElementById("note")!.getBoundingClientRect();
    const z = note.width / 720;
    return { x: (x0 / dpr - note.left) / z, y: (y0 / dpr - note.top) / z, w: (x1 - x0 + 1) / dpr / z, h: (y1 - y0 + 1) / dpr / z };
  }, shot);
}

test("note ink PNG from the iPad lines up with the note's text at any column zoom", async ({ page }, info) => {
  const rel = `ink-${info.project.name}.md`;
  const body = ["First paragraph of the note.", "Second paragraph, with the line the ink underlines.", ...Array.from({ length: 6 }, (_, i) => `Filler paragraph ${i + 1}.`)].join("\n\n");
  await putFile(project, `notes/${rel}`, `---\ntitle: Ink on a note\ncreated: 2026-12-04T10:00:00Z\nauthor: you\n---\n\n${body}\n`, "text/markdown");

  let h0 = 0;
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/p/${project}/notes/${rel}`);
    const target = page.locator("[data-note-editor] p", { hasText: "Second paragraph" });
    await expect(target).toBeVisible();
    const t = await noteRect(target);

    // the iPad's ink: a 4 px line 3 px under the paragraph's first line, 120 px long; a second one 200 px lower
    const scale = 3, h = (h0 ||= Math.ceil(t.y + t.h + 260)); // the PNG is written once, at the first width
    const lines: [number, number, number, number][] = [[t.x, t.y + 29, 120, 4], [t.x + 40, t.y + 229, 80, 4]];
    if (width === 1440) {
      await putFile(project, `notes/${rel.replace(/\.md$/, ".ink.png")}`, boxesPng(720 * scale, h * scale, lines.map(([x, y, w, hh]) => [Math.round(x * scale), Math.round(y * scale), w * scale, hh * scale]), magenta), "image/png");
      await putFile(project, `notes/${rel.replace(/\.md$/, ".ink.json")}`, JSON.stringify({ v: 1, w: 720, h, scale, layer: rel.replace(/\.md$/, ""), space: "note column (top-left origin)" }), "application/json");
    }
    const ink = page.locator("#note-ink");
    await expect(ink).toBeVisible();
    await expect(ink).toHaveJSProperty("complete", true);
    // stretched to w × h note px at the column origin
    const ir = await noteRect(ink);
    expect(Math.abs(ir.x)).toBeLessThan(0.5);
    expect(Math.abs(ir.y)).toBeLessThan(0.5);
    expect(Math.abs(ir.w - 720)).toBeLessThan(0.5);
    expect(Math.abs(ir.h - h)).toBeLessThan(0.5);
    // the column leaves room for the ink below the text
    expect((await noteRect(page.locator("#note"))).h).toBeGreaterThanOrEqual(h);

    const seen = await inkBox(page);
    await page.screenshot({ path: `${SCREENS}/note-ink-${info.project.name}-${width}.png` });
    expect(seen, "ink pixels on screen").not.toBeNull();
    // edges of the two lines' union: left, top (first line), right, bottom (second line)
    const want = { left: lines[0][0], top: lines[0][1], right: lines[0][0] + lines[0][2], bottom: lines[1][1] + lines[1][3] };
    const got = { left: seen!.x, top: seen!.y, right: seen!.x + seen!.w, bottom: seen!.y + seen!.h };
    const tol = 0.75 + 1 / t.zoom; // under 1 note px, plus a screen pixel of anti-aliasing at the edge
    for (const k of ["left", "top", "right", "bottom"] as const) expect(Math.abs(got[k] - want[k]), `${k} at ${width} px (zoom ${t.zoom.toFixed(3)}): ${JSON.stringify({ got, want })}`).toBeLessThan(tol);
  }
});
