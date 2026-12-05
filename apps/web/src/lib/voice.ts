// Voice mode (spike S9): a call is a LiveKit room with a voice agent, bound to one chat ("one call = one chat").
//   GET /api/voice → {enabled, mode, provider}; POST /api/p/{p}/voice/token {chat_id?, device} → {url, token, room, chat_id, …}
// Everything the agent does lands in the chat as normal turns over the project WebSocket (lib/chat.ts renders them);
// this module only carries the audio. livekit-client is loaded lazily, outside the main bundle.
// iPad: before the mic opens the shell switches AVAudioSession to voiceChat (bridge `voice_audio_session`).
// The orb (components/chat/VoiceOrb.tsx) reads `levels()` every frame: WebAudio analysers on the mic and on the
// agent's audio track, so the sphere follows who is speaking without a React render per frame.
// What the call is doing comes from the agent's `lh.phase` attribute (listening | thinking | speaking; the worker
// sets it), else LiveKit's own `lk.agent.state`. The learner's final transcript arrives on the agent's
// `lk.transcription` text stream before the tutor's turn starts; it shows in the chat as `pending` until the
// server's `chat_user` event (lib/chat.ts) brings the stored message.
import type { Participant, RemoteTrack, Room } from "livekit-client";
import { api, type VoiceConfig } from "./api";
import { shell } from "./host";
import { native } from "./nativeBridge";
import { createStore } from "./store";

export type CallStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "error";
interface VoiceState {
  config: VoiceConfig | null; // null = unknown or off
  status: CallStatus;
  error: string | null;
  chatId: string | null; // the chat this call belongs to
  muted: boolean;
  startedAt: number | null; // ms, once connected
  audioBlocked: boolean; // the browser refused to play the agent's audio until a tap
  pending: string; // the learner's final transcript of the current utterance, until the chat has the message
}

export const voice = createStore<VoiceState>({ config: null, status: "idle", error: null, chatId: null, muted: false, startedAt: null, audioBlocked: false, pending: "" });
const set = (p: Partial<VoiceState>) => voice.set((s) => ({ ...s, ...p }));

type LK = typeof import("livekit-client");
let lk: LK | null = null;
let lkLoading: Promise<LK> | null = null;
const loadLk = () => (lkLoading ??= import("livekit-client").then((m) => (lk = m)));

let configLoaded = false;
/** Ask the server once whether calls are on; preload the SDK if so (the click handler then builds the room synchronously). */
export async function loadVoiceConfig() {
  if (configLoaded) return;
  configLoaded = true;
  try {
    const c = await api.voice();
    set({ config: c?.enabled ? c : null });
    if (c?.enabled) void loadLk().catch(() => {});
  } catch { set({ config: null }); }
}

let room: Room | null = null;
let agentSpeaking = false;
let agentState: string | undefined; // lk.agent.state: initializing | listening | thinking | speaking
let agentPhase: string | undefined; // lh.phase (the worker): listening | thinking | speaking
const audioEls = new Map<string, HTMLMediaElement>();

function updateStatus() {
  const s = voice.get();
  if ((!room && !testCall) || s.status === "idle" || s.status === "error" || s.status === "connecting") return;
  const status: CallStatus = agentPhase
    ? (agentPhase === "speaking" ? "speaking" : agentPhase === "thinking" ? "thinking" : "listening")
    : agentSpeaking || agentState === "speaking" ? "speaking" : agentState === "thinking" ? "thinking" : "listening";
  if (status !== s.status) set({ status });
}

// ---- audio levels for the orb: one AudioContext per call, an analyser per side
let actx: AudioContext | null = null;
const analysers: { mic: AnalyserNode | null; out: AnalyserNode | null } = { mic: null, out: null };
const lv = { mic: 0, out: 0 };
let buf: Float32Array<ArrayBuffer> | null = null;
let testLevels: { mic: number; out: number } | null = null;
let testCall = false;

function analyse(side: "mic" | "out", track: MediaStreamTrack | undefined) {
  if (!actx || !track) return;
  try {
    const src = actx.createMediaStreamSource(new MediaStream([track]));
    const a = actx.createAnalyser();
    a.fftSize = 512;
    src.connect(a); // not to the destination: the <audio> element plays it
    analysers[side] = a;
  } catch { analysers[side] = null; }
}
function rms(a: AnalyserNode | null) {
  if (!a) return 0;
  if (!buf || buf.length !== a.fftSize) buf = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.min(1, Math.sqrt(sum / buf.length) * 4); // speech RMS is ~0.02-0.2: scaled to roughly 0..1
}
/** Smoothed 0..1 levels of the learner's mic and the tutor's voice; cheap enough to call every frame. */
export function levels(): { mic: number; out: number } {
  const raw = testLevels ?? { mic: voice.get().muted ? 0 : rms(analysers.mic), out: rms(analysers.out) };
  // fast attack, slow release: the sphere swells with a syllable and settles calmly
  for (const k of ["mic", "out"] as const) lv[k] += (raw[k] - lv[k]) * (raw[k] > lv[k] ? 0.5 : 0.08);
  return lv;
}
function closeAudio() {
  analysers.mic = analysers.out = null;
  lv.mic = lv.out = 0;
  if (actx) void actx.close().catch(() => {});
  actx = null;
}

const isAgent = (p: Participant) => p.isAgent || p.attributes?.["lk.agent.state"] !== undefined;

async function audioSession(active: boolean) {
  if (!shell || !native.available) return;
  // the shell's reply is awaited, but never for long: a shell without the handler must not block the call
  await native.call("voice_audio_session", { active }, 2000).catch(() => {});
}

function removeAudio(sid?: string) {
  for (const [k, el] of audioEls) {
    if (sid && k !== sid) continue;
    el.pause();
    el.srcObject = null;
    el.remove();
    audioEls.delete(k);
  }
}

/** Start a call for `chatId` (or a new chat). Call it straight from the click handler. Returns the call's chat id. */
export async function startCall({ project, chatId, device }: { project: string; chatId?: string | null; device: string }): Promise<string | null> {
  if (room || voice.get().status === "connecting") return voice.get().chatId;
  set({ status: "connecting", error: null, chatId: chatId ?? null, muted: false, startedAt: null, audioBlocked: false, pending: "" });
  agentSpeaking = false;
  agentState = agentPhase = undefined;
  // inside the click's user gesture, so the context starts running (Safari)
  try { actx = new AudioContext(); void actx.resume().catch(() => {}); } catch { actx = null; }
  // with the SDK preloaded the room exists before the first await, so startAudio runs inside the user gesture
  const m = lk ?? (await loadLk());
  const r = new m.Room({ adaptiveStream: false, dynacast: false });
  room = r;
  void r.startAudio().catch(() => {});
  let sessionOn = false;
  try {
    const tok = await api.voiceToken(project, { ...(chatId ? { chat_id: chatId } : {}), device });
    if (room !== r) return null; // hung up meanwhile
    set({ chatId: tok.chat_id });
    const E = m.RoomEvent;
    r.on(E.TrackSubscribed, (track: RemoteTrack, pub) => {
      if (track.kind !== m.Track.Kind.Audio) return;
      const el = track.attach();
      el.autoplay = true;
      el.setAttribute("playsinline", "");
      el.dataset.lhVoice = "";
      el.style.display = "none";
      document.body.appendChild(el);
      audioEls.set(pub.trackSid, el);
      analyse("out", track.mediaStreamTrack);
    });
    r.on(E.TrackUnsubscribed, (track: RemoteTrack, pub) => { track.detach(); removeAudio(pub.trackSid); });
    r.on(E.ActiveSpeakersChanged, (speakers: Participant[]) => {
      agentSpeaking = speakers.some((p) => p !== r.localParticipant && isAgent(p));
      updateStatus();
    });
    const readAgent = (p: Participant) => {
      if (p === r.localParticipant || !isAgent(p)) return;
      agentState = p.attributes["lk.agent.state"];
      agentPhase = p.attributes["lh.phase"] || undefined;
      updateStatus();
    };
    // the learner's own transcript (the agent transcribes our mic track): finals show right away
    const finals = new Map<string, string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (r as any).registerTextStreamHandler?.("lk.transcription", async (reader: any, from: { identity: string }) => {
      const at: Record<string, string> = reader.info?.attributes ?? {};
      const micSid = r.localParticipant.getTrackPublication(m.Track.Source.Microphone)?.trackSid;
      const mine = from.identity === r.localParticipant.identity || (!!micSid && at["lk.transcribed_track_id"] === micSid);
      const text = String(await reader.readAll().catch(() => "")).trim();
      if (!mine || at["lk.transcription_final"] !== "true" || !text || room !== r) return;
      finals.set(at["lk.segment_id"] ?? reader.info?.id ?? String(finals.size), text);
      set({ pending: [...finals.values()].join(" ") });
    });
    clearFinals = () => finals.clear();
    r.on(E.ParticipantAttributesChanged, (_changed: Record<string, string>, p: Participant) => readAgent(p));
    r.on(E.ParticipantConnected, (p: Participant) => readAgent(p));
    r.on(E.AudioPlaybackStatusChanged, () => set({ audioBlocked: !r.canPlaybackAudio }));
    r.on(E.Disconnected, () => { if (room === r) void cleanup(); });

    await audioSession(true);
    sessionOn = true;
    await r.connect(tok.url, tok.token);
    if (room !== r) return null;
    await r.localParticipant.setMicrophoneEnabled(true, { echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    if (room !== r) return null;
    analyse("mic", r.localParticipant.getTrackPublication(m.Track.Source.Microphone)?.track?.mediaStreamTrack);
    void r.startAudio().catch(() => {});
    r.remoteParticipants.forEach(readAgent);
    set({ status: "listening", startedAt: Date.now(), audioBlocked: !r.canPlaybackAudio });
    updateStatus();
    return tok.chat_id;
  } catch (e: any) {
    if (room === r) {
      await cleanup(sessionOn);
      set({ status: "error", error: callError(e) });
    }
    return null;
  }
}

function callError(e: any): string {
  const name = e?.name ?? "";
  if (name === "NotAllowedError") return "Microphone access was denied.";
  if (name === "NotFoundError") return "No microphone was found.";
  return e?.message ? `Could not start the call: ${e.message}` : "Could not start the call.";
}

let clearFinals = () => {};
/** The chat now holds the learner's message (chat_user): the live transcript line goes. */
export function clearPending() { clearFinals(); if (voice.get().pending) set({ pending: "" }); }

async function cleanup(session = true) {
  const r = room;
  room = null;
  testCall = false;
  testLevels = null;
  agentSpeaking = false;
  agentState = agentPhase = undefined;
  clearFinals = () => {};
  removeAudio();
  closeAudio();
  set({ status: "idle", chatId: null, muted: false, startedAt: null, audioBlocked: false, pending: "" });
  if (r) await r.disconnect(true).catch(() => {}); // also stops the mic track
  if (session) await audioSession(false);
}

export async function hangUp() { if (room || testCall || voice.get().status !== "idle") await cleanup(); }

export const clearCallError = () => { if (voice.get().status === "error") set({ status: "idle", error: null }); };

export async function setMuted(muted: boolean) {
  if (testCall) { set({ muted }); return; }
  if (!room) return;
  set({ muted });
  try { await room.localParticipant.setMicrophoneEnabled(!muted); } catch { set({ muted: !muted }); }
}

/** After the browser blocked autoplay: a tap on "Enable audio" calls this. */
export function resumeAudio() { void room?.startAudio().then(() => set({ audioBlocked: !room?.canPlaybackAudio })).catch(() => {}); }

addEventListener("pagehide", () => { if (room) void cleanup(); });

// A call without LiveKit for the UI tests (Playwright mocks the audio): put the store into a call, then drive the
// phase and the levels. Harmless in production: nothing calls it.
declare global { interface Window { __lhVoiceTest?: unknown } }
window.__lhVoiceTest = {
  enter(status: CallStatus = "connecting", chatId: string | null = null) {
    testCall = true;
    testLevels = { mic: 0, out: 0 };
    set({ status, chatId, startedAt: status === "connecting" ? null : Date.now(), muted: false, error: null });
  },
  connected() { set({ status: "listening", startedAt: Date.now() }); updateStatus(); },
  setPhase(p: string) { agentPhase = p; updateStatus(); },
  setLevels(mic: number, out: number) { testLevels = { mic, out }; },
  setPending(text: string) { set({ pending: text }); },
  setAudioBlocked(b: boolean) { set({ audioBlocked: b }); },
};

// The app going to the background (spec 11 §Reconnecting). In the iPad app WKWebView stops the mic and suspends the
// page, so the call ends here, cleanly: the room is left (the worker hangs up, the server's turn finishes in text)
// and the audio session is released. Nothing tries to keep audio alive in the background. On any host, a call whose
// room dropped while the page was away is cleared when it comes back, so the orb never stays on a dead call.
if (typeof document !== "undefined") {
  const away = () => {
    if (document.visibilityState === "hidden") { if (shell && (room || voice.get().status !== "idle")) void hangUp(); return; }
    if (room && room.state === "disconnected") void cleanup();
  };
  document.addEventListener("visibilitychange", away);
  window.addEventListener("pagehide", () => { if (shell && room) void hangUp(); });
  native.on("app_active", () => { if (room && room.state === "disconnected") void cleanup(); });
}
