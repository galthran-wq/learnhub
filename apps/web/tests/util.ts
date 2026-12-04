import { expect, type Page, type TestInfo } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const outDir = path.resolve(__dirname, "..", "out");

export async function openApp(page: Page, query = "") {
  await page.goto("/?" + query);
  await page.waitForFunction(() => (window as any).lh?.reader?.ready?.() || (window as any).lh?.map?.ready?.());
}

let seq = 0;
export async function send(page: Page, type: string, payload: unknown = {}) {
  const id = `t${++seq}`;
  const r = await page.evaluate(([id, type, payload]) => (window as any).lh.send({ id, type, payload }), [id, type, payload] as const);
  expect(r.id).toBe(id);
  return r as { id: string; ok: boolean; result?: any; error?: any };
}

export async function ok(page: Page, type: string, payload: unknown = {}) {
  const r = await send(page, type, payload);
  if (!r.ok) throw new Error(`${type} failed: ${JSON.stringify(r.error)}`);
  return r.result;
}

export function saveResult(info: TestInfo, name: string, data: unknown) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${name}-${info.project.name}.json`), JSON.stringify(data, null, 1));
}

export async function shot(page: Page, info: TestInfo, name: string, locator?: string) {
  fs.mkdirSync(path.join(outDir, "screens"), { recursive: true });
  const p = path.join(outDir, "screens", `${info.project.name}-${name}.png`);
  if (locator) await page.locator(locator).first().screenshot({ path: p });
  else await page.screenshot({ path: p });
  return p;
}

export async function resetFile(page: Page, rel: string, body = "") {
  const r = await page.request.put(`/ws/${rel}`, { data: body });
  expect(r.ok()).toBeTruthy();
}

export async function readFile(page: Page, rel: string) {
  const r = await page.request.get(`/ws/${rel}`);
  return r.ok() ? r.text() : null;
}

/** Wait until a page is rendered (canvas bitmap at the current zoom + text layer). */
export async function waitPage(page: Page, n: number) {
  await page.waitForFunction((n) => {
    const el = document.querySelector(`.page[data-page="${n}"]`);
    const zoom = (window as any).lh.reader.zoom();
    return !!el && (el.querySelector("canvas") as HTMLCanvasElement)?.dataset.rendered === String(zoom) && (el.querySelector(".textLayer") as HTMLElement)?.dataset.ready === "1";
  }, n, { timeout: 30_000 });
}

/** Synthetic PointerEvents (pen/touch) have no active pointer, so setPointerCapture throws; make it a no-op on failure. */
export async function allowSyntheticPointers(page: Page) {
  await page.addInitScript(() => {
    const orig = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = function (id: number) { try { orig.call(this, id); } catch { /* synthetic pointer */ } };
    const rel = Element.prototype.releasePointerCapture;
    Element.prototype.releasePointerCapture = function (id: number) { try { rel.call(this, id); } catch { /* synthetic pointer */ } };
  });
}

/** Dispatch synthetic pointer events at client points on whatever element is there (pen or touch). */
export async function pointers(page: Page, type: "pointerdown" | "pointermove" | "pointerup", pts: { id: number; x: number; y: number }[], kind: "pen" | "touch" | "mouse" = "touch") {
  await page.evaluate(([type, pts, kind]) => {
    for (const p of pts) {
      const t = (window as any).__lhPtrTarget?.[p.id] ?? document.elementFromPoint(p.x, p.y)!;
      (window as any).__lhPtrTarget ??= {};
      if (type === "pointerdown") (window as any).__lhPtrTarget[p.id] = t;
      t.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true, pointerId: p.id, pointerType: kind, isPrimary: p.id === pts[0].id,
        clientX: p.x, clientY: p.y, pressure: type === "pointerup" ? 0 : 0.5, width: kind === "touch" ? 20 : 1, height: kind === "touch" ? 20 : 1,
        button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1,
      }));
      if (type === "pointerup") delete (window as any).__lhPtrTarget[p.id];
    }
  }, [type, pts, kind] as const);
}
