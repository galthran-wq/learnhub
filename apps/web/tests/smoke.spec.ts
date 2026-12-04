import { expect, test } from "@playwright/test";
import { shot } from "./util";

test("smoke: split view loads reader and map without errors", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("response", (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/?source=synthetic&map=overview");
  await page.waitForFunction(() => (window as any).lh?.reader?.ready?.() && (window as any).lh?.map?.ready?.(), null, { timeout: 60_000 });
  await page.waitForTimeout(1500);
  await shot(page, info, "split");
  expect(errors.filter((e) => !/favicon|ws\/annotations\/|Permissions policy violation: unload|Failed to load resource/.test(e))).toEqual([]);
});
