// Log in once through the API and save the session cookie for the tests (storageState).
import fs from "node:fs";
import { request } from "@playwright/test";
import { BASE, nextCode, PASSWORD } from "./env";

export default async function globalSetup() {
  fs.mkdirSync("test-results", { recursive: true });
  const a = await request.newContext({ baseURL: BASE });
  for (let i = 0; i < 60; i++) { try { if ((await a.get("/api/health")).ok()) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
  const r = await a.post("/api/auth/login", { data: { password: PASSWORD, totp: await nextCode(), name: "playwright" } });
  if (!r.ok()) throw new Error(`login failed: ${r.status()} ${await r.text()}`);
  await a.storageState({ path: "test-results/.auth.json" });
  await a.dispose();
}
