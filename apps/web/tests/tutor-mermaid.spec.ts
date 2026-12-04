// The tutor draws a Mermaid diagram on a map, end to end: a fake model (an OpenAI-compatible endpoint here, scripted)
// calls map_add_mermaid on a second API server; the server asks this browser (the `map_mermaid` client tool) to
// convert, then places, normalizes and writes the map. Checked on the file: normalized, no overlaps, nothing moved.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, request, test, type APIRequestContext } from "@playwright/test";
import { nextCode, PASSWORD } from "./env";

const API_PORT = Number(process.env.LH_PORT ?? 8931) + 7;
const LLM_PORT = API_PORT + 1;
const BASE = `http://127.0.0.1:${API_PORT}`;
const STATE = path.resolve("test-results/.auth-tutor.json");
const FLOW = "flowchart TD\n  A[Recursion] --> B{Base case?}\n  B -- yes --> C[Return]\n  B -- no --> D[Call itself]\n  D --> A";

// long labels that wrap, with punctuation at the line ends (the eval's diagram, whose labels lost their first and last
// characters: measured in a fallback font while no map was open)
const FANOUT = `flowchart LR
  P["Post tweet (12k/s peak)"] --> A1["Approach 1: global collection of tweets"]
  P --> A2["Approach 2: fan-out at write time"]
  A1 --> RD["Read: join follows, merge by time"]
  A2 -->|"avg 75 followers"| HC["Home timeline cache per user"]
  HC --> W["Wide"]
  HC --> M["Mmmm WWWW mmmm WWWW"]`;
const FANOUT_LABELS = ["Post tweet (12k/s peak)", "Approach 1: global collection of tweets", "Approach 2: fan-out at write time",
  "Read: join follows, merge by time", "Home timeline cache per user", "Wide", "Mmmm WWWW mmmm WWWW", "avg 75 followers"];

let server: ChildProcess | null = null;
let llm: http.Server | null = null;
let a: APIRequestContext;
let project = "";
const calls: any[] = [];

/** Scripted chat completions: first a map_add_mermaid call, then (after the tool result) a short answer. */
function fakeLlm() {
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const r = JSON.parse(body || "{}");
      calls.push(r);
      const msgs: any[] = r.messages ?? [];
      // this turn only: earlier turns' tool calls are replayed in the history
      const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
      const toolDone = msgs.slice(lastUser + 1).some((m) => m.role === "tool");
      const wantsTool = (r.tools ?? []).some((t: any) => t.function?.name === "map_add_mermaid") && !toolDone;
      const fanout = JSON.stringify(msgs.filter((m) => m.role === "user").at(-1) ?? "").includes("fan-out");
      const args = fanout ? { path: "fanout", mermaid: FANOUT } : { path: "chapter", mermaid: FLOW, near: "old1", links: { C: "lh://note/frames.md" } };
      const delta = wantsTool
        ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "map_add_mermaid", arguments: JSON.stringify(args) } }] }
        : { role: "assistant", content: fanout ? "I drew the fan-out." : "I drew the recursion flowchart on your map." };
      const finish = wantsTool ? "tool_calls" : "stop";
      const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: r.model ?? "fake" };
      if (!r.stream) {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ id: "c1", object: "chat.completion", created: 0, model: r.model ?? "fake", choices: [{ index: 0, message: { role: "assistant", content: delta.content ?? "", tool_calls: delta.tool_calls }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
        return;
      }
      res.setHeader("Content-Type", "text/event-stream");
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
}

test.describe("tutor + Mermaid", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "one browser is enough for the server path");

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    llm = fakeLlm();
    await new Promise<void>((r) => llm!.listen(LLM_PORT, "127.0.0.1", r));
    const data = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "lh-tutor-"));
    server = spawn("./scripts/test-server.sh", [], {
      stdio: "inherit",
      env: {
        ...process.env, LH_PORT: String(API_PORT), LH_TEST_DATA: data,
        LEARNHUB_OPENROUTER_API_KEY: "test-key", LEARNHUB_TUTOR_BASE_URL: `http://127.0.0.1:${LLM_PORT}/v1`,
        NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
      },
    });
    a = await request.newContext({ baseURL: BASE });
    for (let i = 0; i < 240; i++) {
      try { if ((await a.get("/api/health")).ok()) break; } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    const r = await a.post("/api/auth/login", { data: { password: PASSWORD, totp: await nextCode(), name: "playwright-tutor" } });
    if (!r.ok()) throw new Error(`login: ${r.status()} ${await r.text()}`);
    await a.storageState({ path: STATE });
    a = await request.newContext({ baseURL: BASE, storageState: STATE, extraHTTPHeaders: { "X-Device": "playwright" } });
    project = (await (await a.post("/api/projects", { data: { title: "Tutor maps" } })).json()).id;
    // a normalized map with two boxes (as the app saves them)
    const box = (id: string, x: number) => ({ angle: 0, backgroundColor: "transparent", boundElements: null, customData: null, fillStyle: "solid", frameId: null, groupIds: [], height: 70, id, isDeleted: false, link: null, locked: false, opacity: 100, roughness: 1, roundness: null, seed: 1, strokeColor: "#1e1e1e", strokeStyle: "solid", strokeWidth: 2, type: "rectangle", width: 220, x, y: 0 });
    const file = `{"appState":{"viewBackgroundColor":"#ffffff"},"lh":{"title":"Chapter","v":1},"source":"learnhub","type":"excalidraw","version":2,\n "elements": [\n ${JSON.stringify(box("old1", 0))},\n ${JSON.stringify(box("old2", 260))}\n ]}\n`;
    const put = await a.put(`/api/p/${project}/file/maps/chapter.excalidraw`, { data: file, headers: { "If-None-Match": "*", "Content-Type": "application/json" } });
    expect(put.ok(), await put.text()).toBe(true);
  });

  test.afterAll(async () => {
    server?.kill("SIGTERM");
    await new Promise<void>((r) => (llm ? llm.close(() => r()) : r()));
  });

  test("the tutor's map_add_mermaid lands in the map file: converted here, normalized, no overlaps", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE, storageState: STATE, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const before = await (await a.get(`/api/p/${project}/file/maps/chapter.excalidraw`)).text();
    await page.goto(`/p/${project}`);
    await page.fill("#tutor-input", "Draw the recursion flowchart on the chapter map");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-role="assistant"]').last()).toContainText("I drew the recursion flowchart", { timeout: 60_000 });

    const text = await (await a.get(`/api/p/${project}/file/maps/chapter.excalidraw`)).text();
    expect(text).toContain('"originalText":"Call itself"');
    // normalized: header first, one element per line, keys sorted, no volatile fields or fractional indices
    expect(text.startsWith('{"appState":{"viewBackgroundColor":"#ffffff"},"lh":{"title":"Chapter","v":1}')).toBe(true);
    const lines = text.split("\n").filter((l) => l.startsWith(' {"')).map((l) => l.replace(/,$/, ""));
    const els = lines.map((l) => JSON.parse(l));
    for (const l of lines) { const k = Object.keys(JSON.parse(l)); expect(k).toEqual([...k].sort()); }
    expect(els.some((e) => "version" in e || "versionNonce" in e || "updated" in e || "index" in e)).toBe(false);
    // nothing moved: the old lines are byte-identical
    for (const l of before.split("\n").filter((x) => x.startsWith(' {"')).map((x) => x.replace(/,$/, ""))) expect(lines).toContain(l);
    // editable elements, by the AI, below old1, overlapping nothing old
    const fresh = els.filter((e) => e.id !== "old1" && e.id !== "old2");
    expect(new Set(fresh.map((e) => e.type))).toEqual(new Set(["rectangle", "diamond", "arrow", "text"]));
    expect(fresh.every((e) => e.customData?.by === "ai")).toBe(true);
    const shapes = fresh.filter((e) => e.type !== "arrow" && !(e.type === "text" && e.containerId));
    for (const s of shapes) for (const o of els.filter((e) => e.id.startsWith("old"))) {
      expect(s.x < o.x + o.width && o.x < s.x + s.width && s.y < o.y + o.height && o.y < s.y + s.height, `${s.id} overlaps ${o.id}`).toBe(false);
    }
    expect(Math.min(...shapes.map((s) => s.y))).toBeGreaterThanOrEqual(70);
    // the model saw the tool's result: Mermaid node ids -> element ids; node C carries its link
    const toolMsg = calls.flatMap((r) => r.messages ?? []).find((m: any) => m.role === "tool");
    const result = JSON.parse(toolMsg.content);
    expect(result).toMatchObject({ ok: true, path: "maps/chapter.excalidraw" });
    expect(Object.keys(result.nodes).sort()).toEqual(["A", "B", "C", "D"]);
    const c = fresh.find((e) => e.id === result.nodes.C);
    expect(c).toMatchObject({ type: "rectangle", link: "lh://note/frames.md", customData: { by: "ai", lh: { note: "frames.md" } } });
    await ctx.close();
  });

  test("labels of a diagram converted with no map open are measured in the map's font (nothing cropped)", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE, storageState: STATE, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`/p/${project}`);
    await page.fill("#tutor-input", "Draw the Twitter fan-out on a new map");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-role="assistant"]').last()).toContainText("I drew the fan-out", { timeout: 60_000 });
    const text = await (await a.get(`/api/p/${project}/file/maps/fanout.excalidraw`)).text();
    const labels = JSON.parse(text).elements.filter((e: any) => e.type === "text" && e.containerId);
    // every label kept its whole text
    expect(labels.map((e: any) => e.originalText.replace(/\s+/g, " ")).sort()).toEqual([...FANOUT_LABELS].sort());

    // open the map (so the fonts are in) and measure each label's lines: the saved width must hold them
    await page.click('[data-map="maps/fanout.excalidraw"]');
    await expect(page.locator(`[data-map-canvas="maps/fanout.excalidraw"][data-ready='1']`)).toBeVisible({ timeout: 30_000 });
    const widths: number[][] = await page.evaluate(async (ls: any[]) => {
      const ctx2 = document.createElement("canvas").getContext("2d")!;
      const out: number[][] = [];
      for (const l of ls) {
        const font = `${l.fontSize}px Excalifont`;
        await document.fonts.load(font, l.text);
        ctx2.font = font;
        out.push([l.width, Math.max(...l.text.split("\n").map((t: string) => ctx2.measureText(t).width))]);
      }
      return out;
    }, labels);
    for (const [i, [saved, measured]] of widths.entries()) expect(saved, labels[i].text).toBeGreaterThanOrEqual(measured - 1);
    await ctx.close();
  });
});
