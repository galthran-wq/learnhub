// Client side of the fake workspace (server/workspace.ts). In the product this is the server's file API.
export async function readText(path: string): Promise<string | null> {
  const r = await fetch(`/ws/${path}`, { cache: "no-store" });
  return r.ok ? r.text() : null;
}
export async function readJSON<T>(path: string): Promise<T | null> {
  const t = await readText(path);
  return t === null ? null : (JSON.parse(t) as T);
}
export async function writeText(path: string, body: string) {
  const r = await fetch(`/ws/${path}`, { method: "PUT", body });
  if (!r.ok) throw new Error(`write ${path}: ${r.status}`);
}
export async function appendLine(path: string, line: string) {
  const r = await fetch(`/ws/${path}`, { method: "POST", body: line.endsWith("\n") ? line : line + "\n" });
  if (!r.ok) throw new Error(`append ${path}: ${r.status}`);
}
export async function list(dir: string): Promise<string[]> {
  const r = await fetch(`/ws-list/${dir}`, { cache: "no-store" });
  return r.ok ? r.json() : [];
}
export const fileURL = (path: string) => `/ws/${path}`;
