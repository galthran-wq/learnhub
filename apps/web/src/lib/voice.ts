// Voice mode (spike S9): a call is a LiveKit room with a voice agent, bound to one chat ("one call = one chat").
//   GET /api/voice → {enabled, mode, provider}; POST /api/p/{p}/voice/token {chat_id?, device} → {url, token, room, chat_id, …}
// Everything the agent does lands in the chat as normal turns over the project WebSocket (lib/chat.ts renders them);
// this module only carries the audio. livekit-client is loaded lazily, outside the main bundle.
// iPad: before the mic opens the shell switches AVAudioSession to voiceChat (bridge `voice_audio_session`).
import type { Participant, RemoteTrack, Room } from "livekit-client";
import { api, type VoiceConfig } from "./api";
import { isIpad } from "./host";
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
}

export const voice = createStore<VoiceState>({ config: null, status: "idle", error: null, chatId: null, muted: false, startedAt: null, audioBlocked: false });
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
const audioEls = new Map<string, HTMLMediaElement>();

function updateStatus() {
  const s = voice.get();
  if (!room || s.status === "idle" || s.status === "error" || s.status === "connecting") return;
  const status: CallStatus = agentSpeaking || agentState === "speaking" ? "speaking" : agentState === "thinking" ? "thinking" : "listening";
  if (status !== s.status) set({ status });
}

const isAgent = (p: Participant) => p.isAgent || p.attributes?.["lk.agent.state"] !== undefined;

async function audioSession(active: boolean) {
  if (!isIpad || !native.available) return;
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
  set({ status: "connecting", error: null, chatId: chatId ?? null, muted: false, startedAt: null, audioBlocked: false });
  agentSpeaking = false;
  agentState = undefined;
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
    });
    r.on(E.TrackUnsubscribed, (track: RemoteTrack, pub) => { track.detach(); removeAudio(pub.trackSid); });
    r.on(E.ActiveSpeakersChanged, (speakers: Participant[]) => {
      agentSpeaking = speakers.some((p) => p !== r.localParticipant && isAgent(p));
      updateStatus();
    });
    const readAgent = (p: Participant) => { if (p !== r.localParticipant && isAgent(p)) { agentState = p.attributes["lk.agent.state"]; updateStatus(); } };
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

async function cleanup(session = true) {
  const r = room;
  room = null;
  agentSpeaking = false;
  agentState = undefined;
  removeAudio();
  set({ status: "idle", chatId: null, muted: false, startedAt: null, audioBlocked: false });
  if (r) await r.disconnect(true).catch(() => {}); // also stops the mic track
  if (session) await audioSession(false);
}

export async function hangUp() { if (room || voice.get().status !== "idle") await cleanup(); }

export const clearCallError = () => { if (voice.get().status === "error") set({ status: "idle", error: null }); };

export async function setMuted(muted: boolean) {
  if (!room) return;
  set({ muted });
  try { await room.localParticipant.setMicrophoneEnabled(!muted); } catch { set({ muted: !muted }); }
}

/** After the browser blocked autoplay: a tap on "Enable audio" calls this. */
export function resumeAudio() { void room?.startAudio().then(() => set({ audioBlocked: !room?.canPlaybackAudio })).catch(() => {}); }

addEventListener("pagehide", () => { if (room) void cleanup(); });
