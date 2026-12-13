// The server API (apps/server/README.md). Everything is same-origin; the session is the HttpOnly cookie.
import { device } from "./host";

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}
/** 412 on a versioned write: someone else changed the file. `current` is the server's bytes (null if gone). */
export class Conflict extends Error {
  constructor(public current: string | null, public sha: string | null) { super("conflict"); }
}

export const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
export const fileUrl = (project: string, path: string, v?: string | null) =>
  `/api/p/${encodeURIComponent(project)}/file/${encPath(path)}${v ? `?v=${v.slice(0, 12)}` : ""}`;
const unq = (etag: string | null) => (etag ? etag.replace(/^W\//, "").replace(/"/g, "") : null);

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(f: () => void) { onUnauthorized = f; }

export async function req(method: string, url: string, opts: { json?: unknown; body?: BodyInit; headers?: Record<string, string>; allow?: number[] } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== "GET") headers["X-Device"] = device;
  let body = opts.body;
  if (opts.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.json); }
  const r = await fetch(url, { method, headers, body, credentials: "same-origin" });
  if (r.status === 401 && !url.startsWith("/api/auth/")) onUnauthorized();
  if (!r.ok && !(opts.allow ?? []).includes(r.status)) {
    let detail: unknown = null;
    try { detail = await r.json(); } catch { /* not json */ }
    const msg = (detail as { detail?: unknown })?.detail;
    throw new ApiError(r.status, typeof msg === "string" ? msg : `${method} ${url}: ${r.status}`, detail);
  }
  return r;
}
export const json = async <T,>(r: Response) => (await r.json()) as T;

export interface Project { id: string; title: string }
export interface SourceInfo {
  v: number; id: string; title: string; filename?: string; sha256: string; size?: number; blob: string;
  status: "processing" | "ready" | "error"; added?: string; pages?: number; sizes?: [number, number][];
  toc?: { title: string; page: number | null; level: number }[]; error?: string; existing?: boolean;
  /** The book's folder on Home (absent = the top level). */
  folder?: string;
  /** The language its highlights are read aloud in (unset: guessed from the text, GET …/sources/{id}/lang). */
  lang?: string;
  /** The book guide (decision 0024): the tutor's review of the whole book, chapter by chapter. */
  guide?: GuideStatus;
}
export interface GuideStatus { status: "queued" | "running" | "done" | "partial" | "over_budget" | "error" | null; done?: number; total?: number; cost?: number; estimate?: number | null; message?: string }
export interface TreeEntry { path: string; sha: string; size: number }
export interface RecordOp { op: "add" | "update" | "delete"; id: string; record?: Record<string, unknown> }
export interface ChatSummary { id: string; title: string; source?: string; model?: string; updated?: string }

export interface VoiceConfig { enabled: boolean; mode: "cascade" | "realtime"; provider: string }
/** Voice settings (per account, server data dir); null = the server's default (voice.yaml). */
export interface VoiceSettings { mode: "cascade" | "realtime" | null; voice_id: string | null; speed: number | null; language: string | null; tutor_model: string | null }
/** Tutor settings: the model new chats start on (null = the one picked last). */
export interface TutorSettings { default_model: string | null }
export interface SettingsResponse {
  voice: VoiceSettings; voice_defaults: VoiceSettings; tutor?: TutorSettings;
  voice_options: { modes: { id: string; label: string }[]; languages: { id: string; label: string }[]; speed: { min: number; max: number; step: number } };
}
export interface TtsVoice { id: string; name: string; description?: string; preview_url?: string; labels?: Record<string, string> }
export interface VoiceToken { url: string; token: string; room: string; chat_id: string; mode: string; provider: string }

export const api = {
  async me() { const r = await req("GET", "/api/auth/me", { allow: [401] }); return r.ok ? json<{ session: unknown }>(r) : null; },
  async login(password: string, totp: string) {
    return json<{ session: unknown }>(await req("POST", "/api/auth/login", { json: { password, totp: totp || null, name: navigator.userAgent.includes("iPad") ? "iPad" : undefined } }));
  },
  async logout() { await req("POST", "/api/auth/logout", { allow: [401] }); },

  async projects() { return json<Project[]>(await req("GET", "/api/projects")); },
  async createProject(title: string) { return json<Project>(await req("POST", "/api/projects", { json: { title } })); },

  async tree(p: string, prefix = "") {
    return json<TreeEntry[]>(await req("GET", `/api/p/${encodeURIComponent(p)}/tree?prefix=${encodeURIComponent(prefix)}`));
  },
  /** null if the file doesn't exist. */
  async read(p: string, path: string): Promise<{ text: string; sha: string } | null> {
    const r = await req("GET", fileUrl(p, path), { allow: [404], headers: { "Cache-Control": "no-cache" } });
    if (r.status === 404) return null;
    return { text: await r.text(), sha: unq(r.headers.get("ETag")) ?? "" };
  },
  async readBlob(p: string, path: string): Promise<{ blob: Blob; sha: string } | null> {
    const r = await req("GET", fileUrl(p, path), { allow: [404] });
    if (r.status === 404) return null;
    return { blob: await r.blob(), sha: unq(r.headers.get("ETag")) ?? "" };
  },
  /** Versioned write. sha = current version to replace, null = create (must not exist). Throws Conflict on 412. */
  async write(p: string, path: string, body: BodyInit, sha: string | null, contentType = "application/octet-stream") {
    const headers: Record<string, string> = { "Content-Type": contentType, ...(sha ? { "If-Match": `"${sha}"` } : { "If-None-Match": "*" }) };
    const r = await req("PUT", fileUrl(p, path), { body, headers, allow: [412] });
    if (r.status === 412) {
      const exists = r.headers.get("X-Exists") === "1";
      throw new Conflict(exists ? await r.text() : null, exists ? unq(r.headers.get("ETag")) : null);
    }
    return json<{ path: string; sha: string }>(r);
  },
  async remove(p: string, path: string, sha: string) {
    const r = await req("DELETE", fileUrl(p, path), { headers: { "If-Match": `"${sha}"` }, allow: [412, 404] });
    if (r.status === 412) throw new Conflict(await r.text(), unq(r.headers.get("ETag")));
  },
  async records(p: string, file: string, ops: RecordOp[]) {
    return json<{ path: string; sha: string; results: unknown[] }>(await req("POST", `/api/p/${encodeURIComponent(p)}/records/${encPath(file)}`, { json: { ops } }));
  },

  async sources(p: string) { return json<SourceInfo[]>(await req("GET", `/api/p/${encodeURIComponent(p)}/sources`)); },
  /** Build the book guide again (rebuild) or finish an unfinished one; progress comes as `guide_progress`. */
  async buildGuide(p: string, id: string, rebuild = true) { return json<GuideStatus>(await req("POST", `/api/p/${encodeURIComponent(p)}/sources/${encodeURIComponent(id)}/guide`, { json: { rebuild } })); },
  async source(p: string, id: string) { return json<SourceInfo>(await req("GET", `/api/p/${encodeURIComponent(p)}/sources/${encodeURIComponent(id)}`)); },
  upload(p: string, file: File, onProgress?: (f: number) => void, folder?: string): Promise<SourceInfo> {
    // XHR for upload progress (fetch has no upload progress events)
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", `/api/p/${encodeURIComponent(p)}/sources`);
      x.setRequestHeader("X-Device", device);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      x.onload = () => {
        if (x.status >= 200 && x.status < 300) resolve(JSON.parse(x.responseText));
        else { let m = `upload failed (${x.status})`; try { m = JSON.parse(x.responseText).detail ?? m; } catch { /* */ } reject(new ApiError(x.status, m)); }
      };
      x.onerror = () => reject(new ApiError(0, "network error"));
      const fd = new FormData();
      fd.append("file", file);
      if (folder) fd.append("folder", folder);
      x.send(fd);
    });
  },

  /** Voice mode (S9): whether calls are on, and a LiveKit token for one (a new chat if `chat_id` is omitted). */
  async voice() { return json<VoiceConfig>(await req("GET", "/api/voice")); },
  async voiceToken(p: string, body: { chat_id?: string; device: string }) {
    return json<VoiceToken>(await req("POST", `/api/p/${encodeURIComponent(p)}/voice/token`, { json: body }));
  },
  async settings() { return json<SettingsResponse>(await req("GET", "/api/settings")); },
  async setTutorSettings(body: Partial<TutorSettings>) { return json<SettingsResponse>(await req("PUT", "/api/settings/tutor", { json: body })); },
  async setVoiceSettings(body: Partial<VoiceSettings>) { return json<SettingsResponse>(await req("PUT", "/api/settings/voice", { json: body })); },
  async ttsVoices() { return json<{ voices: TtsVoice[] }>(await req("GET", "/api/voice/voices")); },
  async chats(p: string) { return json<ChatSummary[]>(await req("GET", `/api/p/${encodeURIComponent(p)}/chats`)); },
  async chat(p: string, id: string) { return json<{ id: string; title: string; model?: string; messages: unknown[]; compactions?: unknown[] }>(await req("GET", `/api/p/${encodeURIComponent(p)}/chats/${encodeURIComponent(id)}`)); },
  async newChat(p: string, source?: string, model?: string) { return json<ChatSummary>(await req("POST", `/api/p/${encodeURIComponent(p)}/chats`, { json: { ...(source ? { source } : {}), ...(model ? { model } : {}) } })); },
  /** The chat's tutor model (the picker in the chat header); new chats default to the last one picked. */
  async setChatModel(p: string, id: string, model: string) { return json<ChatSummary>(await req("PATCH", `/api/p/${encodeURIComponent(p)}/chats/${encodeURIComponent(id)}`, { json: { model } })); },
};
