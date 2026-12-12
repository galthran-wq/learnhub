// Notebook test helpers (spec 13): notebooks written through the API, headless runs, and stopping every session a
// test opened (the sandbox runs at most 3 at once). The notebook host is the test server's second port.
import { expect } from "@playwright/test";
import { api } from "./env";

export const NB_ORIGIN = `http://127.0.0.1:${Number(process.env.LH_PORT ?? 8931) + 1000}`;

/** A marimo notebook: `cells` are cell bodies (indented by the caller's code, one level). */
export function marimo(title: string, cells: { refs?: string[]; defs?: string[]; code: string }[]) {
  const body = cells.map((c) => `@app.cell\ndef _(${(c.refs ?? []).join(", ")}):\n${c.code.split("\n").map((l) => `    ${l}`).join("\n")}\n    return${c.defs?.length ? ` (${c.defs.join(", ")},)` : ""}\n`).join("\n\n");
  return `import marimo\n\n__generated_with = "0.26.1"\napp = marimo.App(app_title=${JSON.stringify(title)})\n\n\n${body}\n\nif __name__ == "__main__":\n    app.run()\n`;
}

export const DEMO = marimo("Demo", [
  { defs: ["mo"], code: "import marimo as mo" },
  { refs: ["mo"], defs: ["x"], code: "import random\nx = 6 * 7\nmo.md(f\"**answer {x}** (draw {random.randint(100000, 999999)})\")" },
  { refs: ["x"], code: "print(\"printed\", x + 1)" },
]);

/** Write notebooks/<slug>.py (creating it first) and return its path. */
export async function writeNotebook(project: string, slug: string, src: string, title = slug) {
  const a = await api();
  const c = await a.post(`/api/p/${project}/notebooks`, { data: { title, notebook: slug } });
  if (!c.ok() && c.status() !== 409) throw new Error(`create notebook: ${c.status()} ${await c.text()}`);
  const sha = (await a.get(`/api/p/${project}/file/notebooks/${slug}.py`)).headers()["etag"];
  const r = await a.put(`/api/p/${project}/file/notebooks/${slug}.py`, { data: src, headers: { "If-Match": sha, "Content-Type": "text/x-python" } });
  if (!r.ok()) throw new Error(`write notebook: ${r.status()} ${await r.text()}`);
  return `notebooks/${slug}.py`;
}

/** Start a headless run (a `notebook_run` job); `wait`: until it ends. */
export async function runNotebook(project: string, slug: string, wait = true) {
  const a = await api();
  const job = await (await a.post(`/api/p/${project}/notebooks/${slug}/run`)).json();
  if (wait) await expect.poll(async () => (await (await a.get(`/api/p/${project}/jobs/${job.id}`)).json()).status, { timeout: 90_000 }).toMatch(/done|failed/);
  return job as { id: string; title: string };
}

/** Stop every running session of the project (tests leave pages without closing their tabs). */
export async function stopSessions(project: string) {
  const a = await api();
  const list = await (await a.get(`/api/p/${project}/notebooks`)).json();
  for (const n of list) if (n.session) await a.delete(`/api/p/${project}/notebooks/${n.notebook}/session?force=true`);
}

export async function sessionOf(project: string, slug: string) {
  const a = await api();
  const r = await a.get(`/api/p/${project}/notebooks/${slug}/session`);
  return r.ok() ? await r.json() : null;
}
