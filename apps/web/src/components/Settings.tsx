// /settings: account-wide settings, stored on the server (GET /api/settings, PUT /api/settings/<section>). One section
// so far, Voice; each section is a <Section> with an id the Cmd+K entries link to (/settings#voice).
// Voice settings apply from the next call: the server hands them to the voice worker with the call's token.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Pause, Play } from "lucide-react";
import { api, type SettingsResponse, type TtsVoice, type VoiceSettings } from "@/lib/api";
import { chat, loadTutor, viaProvider } from "@/lib/chat";
import { shell } from "@/lib/host";
import { registerCommands } from "@/lib/commands";
import { go } from "@/lib/router";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Button, Spinner } from "./ui";
import { loadDefaults, saveDefaults } from "@/lib/spread";

// the ⌘K palette is the way here (no extra button anywhere)
registerCommands([
  { id: "settings", title: "Settings", group: "Settings", keywords: "preferences options", run: () => go("/settings") },
  { id: "settings-voice", title: "Voice settings", group: "Settings", keywords: "voice call speech speed language tts", run: () => go("/settings#voice") },
]);

export function Settings() {
  const back = () => (history.length > 1 ? history.back() : go("/"));
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id) setTimeout(() => document.getElementById(`settings-${id}`)?.scrollIntoView({ block: "start" }), 50);
  }, []);
  return (
    <div className="h-full overflow-auto bg-stone-50" id="settings">
      <header className="sticky top-0 z-10 flex h-12 items-center gap-1 border-b border-stone-200 bg-white/90 px-2 backdrop-blur">
        <Button size="icon-sm" onClick={back} aria-label="Back" id="settings-back"><ChevronLeft /></Button>
        <h1 className="pl-1 text-body font-medium text-stone-900">Settings</h1>
      </header>
      <main className={cn("mx-auto max-w-[640px] space-y-8 px-5 py-8", shell && "text-body")}>
        <VoiceSection />
        <TutorSection />
        <ReaderSection />
        <AccountSection />
      </main>
    </div>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={`settings-${id}`} className="scroll-mt-16">
      <h2 className="mb-1 text-ui font-medium uppercase tracking-wide text-stone-500">{title}</h2>
      {note && <p className="mb-3 text-ui text-stone-500">{note}</p>}
      <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">{children}</div>
    </section>
  );
}

function Row({ label, hint, children, htmlFor }: { label: string; hint?: React.ReactNode; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <label htmlFor={htmlFor} className="min-w-0 flex-1">
        <span className="block text-ui text-stone-800">{label}</span>
        {hint && <span className="block text-meta text-stone-500">{hint}</span>}
      </label>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

const selectCls = "h-8 max-w-[15rem] rounded-md border border-stone-200 bg-white px-2 text-ui text-stone-800 focus:border-[var(--accent)] focus:outline-none disabled:opacity-50";
// the two voice setups, as in the ui-v4 Settings > Voice (cards rather than a select)
const SETUPS: Record<string, { title: string; text: string; tag: string }> = {
  cascade: { title: "Tutor voice", text: "Your tutor hears and speaks: speech-to-text, the tutor, text-to-speech. It uses the book and its tools.", tag: "Recommended" },
  realtime: { title: "Phonic", text: "A speech-to-speech voice that answers quickly and hands book questions to the tutor; it sometimes answers without it.", tag: "Experimental · about 4.5× the cost" },
};

function VoiceSection() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [voices, setVoices] = useState<TtsVoice[] | null>(null);
  const [voicesErr, setVoicesErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<"saving" | "saved" | null>(null);
  const [speed, setSpeed] = useState<number | null>(null); // the slider while dragging
  const models = useStore(chat, (s) => s.tutor?.models ?? []);
  const savedTimer = useRef<number | undefined>(undefined);
  const speedTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    api.settings().then(setData).catch((e) => setErr(e?.message ?? "Could not load the settings."));
    api.ttsVoices().then((r) => setVoices(r.voices)).catch((e) => setVoicesErr(e?.message || "The voice list is not available."));
    if (!chat.get().tutor) void loadTutor();
  }, []);

  const save = async (patch: Partial<VoiceSettings>) => {
    setSaved("saving");
    try {
      const r = await api.setVoiceSettings(patch);
      setData(r);
      setErr(null);
      setSaved("saved");
      clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaved(null), 1800);
    } catch (e: any) { setSaved(null); setErr(e?.message ?? "Could not save."); }
  };

  if (!data) return <Section id="voice" title="Voice">{err ? <p className="px-4 py-3 text-ui text-red-600">{err}</p> : <div className="flex justify-center py-6"><Spinner /></div>}</Section>;
  const v = data.voice, d = data.voice_defaults, o = data.voice_options;
  const eff = <K extends keyof VoiceSettings>(k: K) => (v[k] ?? d[k]) as VoiceSettings[K];
  const mode = eff("mode") ?? "cascade";
  const curSpeed = speed ?? eff("speed") ?? 1;
  const voiceId = eff("voice_id") ?? "";
  const preview = voices?.find((x) => x.id === voiceId)?.preview_url;
  const tts = mode === "cascade";

  return (
    <Section id="voice" title="Voice" note={<>Applies from your next call.{saved && <span id="settings-saved" className="ml-2 text-emerald-600">{saved === "saving" ? "Saving…" : "Saved"}</span>}</>}>
      <div id="voice-mode" role="radiogroup" aria-label="Voice setup" data-value={mode} className="grid gap-2 px-4 py-3 sm:grid-cols-2">
        {o.modes.map((m) => {
          const info = SETUPS[m.id] ?? { title: m.label, text: "", tag: "" };
          const on = m.id === mode;
          return (
            <button key={m.id} type="button" role="radio" aria-checked={on} data-mode={m.id} onClick={() => { if (!on) void save({ mode: m.id as VoiceSettings["mode"] }); }}
              className={cn("rounded-lg border px-3 py-2.5 text-left transition-colors", on ? "border-[var(--accent)] bg-stone-50" : "border-stone-200 hover:border-stone-300")}>
              <b className="block text-ui font-medium text-stone-900">{info.title}</b>
              <small className="mt-0.5 block text-meta leading-snug text-stone-500">{info.text}</small>
              {info.tag && <span className="mt-1.5 inline-block rounded bg-stone-100 px-1.5 py-0.5 text-meta text-stone-600">{info.tag}</span>}
            </button>
          );
        })}
      </div>
      <Row label="Voice" htmlFor="voice-voice" hint={!tts ? "The realtime mode uses its own voice." : voicesErr ?? undefined}>
        {preview && tts && <PreviewButton url={preview} />}
        <select id="voice-voice" className={selectCls} disabled={!tts || !voices?.length} value={voiceId} onChange={(e) => void save({ voice_id: e.target.value || null })}>
          {!voices?.some((x) => x.id === voiceId) && <option value={voiceId}>{voiceId ? voiceId : "Default"}</option>}
          {(voices ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}{x.labels?.accent ? ` · ${x.labels.accent}` : ""}{x.labels?.gender ? ` · ${x.labels.gender}` : ""}</option>)}
        </select>
      </Row>
      <Row label="Speaking speed" htmlFor="voice-speed" hint={!tts ? "Only for the standard mode." : undefined}>
        <input id="voice-speed" type="range" min={o.speed.min} max={o.speed.max} step={o.speed.step} value={curSpeed} disabled={!tts}
          onChange={(e) => {
            const n = Number(e.target.value);
            setSpeed(n);
            clearTimeout(speedTimer.current);
            // saved once the slider rests, not on every step
            speedTimer.current = window.setTimeout(() => { void save({ speed: n }).then(() => setSpeed(null)); }, 400);
          }}
          className="w-36 accent-[var(--accent)] disabled:opacity-50" />
        <span className="w-10 text-right text-ui tabular-nums text-stone-600" id="voice-speed-value">{curSpeed.toFixed(2)}×</span>
      </Row>
      <Row label="Language" htmlFor="voice-language" hint="What you speak; the tutor answers in it too.">
        <select id="voice-language" className={selectCls} value={eff("language") ?? "en"} onChange={(e) => void save({ language: e.target.value })}>
          {o.languages.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
      </Row>
      <Row label="Tutor model in calls" htmlFor="voice-model" hint="A fast model keeps the pauses short.">
        <select id="voice-model" className={selectCls} value={v.tutor_model ?? ""} onChange={(e) => void save({ tutor_model: e.target.value || null })}>
          <option value="">Default for voice{d.tutor_model ? ` (${models.find((m) => m.id === d.tutor_model)?.name ?? d.tutor_model})` : ""}</option>
          {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          {v.tutor_model && !models.some((m) => m.id === v.tutor_model) && <option value={v.tutor_model}>{v.tutor_model}</option>}
        </select>
      </Row>
      <div className="flex items-center px-4 py-2.5">
        {err && <span className="text-meta text-red-600" id="settings-error">{err}</span>}
        <div className="flex-1" />
        <button type="button" id="voice-reset" className="text-meta text-stone-500 hover:text-stone-800"
          onClick={() => void save({ mode: null, voice_id: null, speed: null, language: null, tutor_model: null })}>Reset to defaults</button>
      </div>
    </Section>
  );
}

const money = (n?: number) => (n == null ? "–" : `$${n.toFixed(2)}`);
/** Tutor (ui-v4: small): the models with their prices, and what you've spent against the caps. */
function TutorSection() {
  const t = useStore(chat, (s) => s.tutor);
  useEffect(() => { if (!chat.get().tutor) void loadTutor(); }, []);
  const c = t?.costs;
  const [err, setErr] = useState<string | null>(null);
  const setDefault = async (default_model: string | null) => {
    setErr(null);
    try { await api.setTutorSettings({ default_model }); await loadTutor(); }
    catch (e: any) { setErr(e?.message ?? "Could not save."); }
  };
  return (
    <Section id="tutor" title="Tutor" note="Each chat keeps its own model: pick it with the chip by the composer.">
      <Row label="Default model" htmlFor="tutor-default-model" hint={err ?? "The model new chats start on."}>
        <select id="tutor-default-model" className={selectCls} value={t?.default_model ?? ""} onChange={(e) => void setDefault(e.target.value || null)}>
          <option value="">The one picked last</option>
          {(t?.models ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}{viaProvider(m) ? ` (${viaProvider(m)})` : ""}</option>)}
        </select>
      </Row>
      <Row label="Spent today" hint={c?.daily_cap ? `Daily cap ${money(c.daily_cap)}` : undefined}><span className="text-ui tabular-nums text-stone-900" id="spend-today">{money(c?.today)}</span></Row>
      <Row label="Spent this month" hint={c?.monthly_cap ? `Monthly cap ${money(c.monthly_cap)}` : undefined}><span className="text-ui tabular-nums text-stone-900">{money(c?.month)}</span></Row>
      {(t?.balances ?? []).map((b) => (
        <Row key={b.provider} label={`${b.provider} balance`}><span className="text-ui tabular-nums text-stone-900" data-balance={b.provider}>{b.usd == null ? "unavailable" : money(b.usd)}</span></Row>
      ))}
      {(t?.models ?? []).map((m) => (
        <Row key={m.id} label={m.name} hint={viaProvider(m) ? `${viaProvider(m)} · ${m.id}` : m.id}><span className="text-meta tabular-nums text-stone-500">{m.price_in != null && m.price_out != null ? `$${m.price_in} / $${m.price_out} per M tokens` : ""}</span></Row>
      ))}
    </Section>
  );
}
/** Reader defaults for books you open for the first time (each book then remembers its own). */
function ReaderSection() {
  const [d, setD] = useState(loadDefaults);
  const set = (patch: Partial<typeof d>) => { const n = { ...d, ...patch }; setD(n); saveDefaults(n); };
  const seg = (on: boolean) => cn("h-7 rounded-[7px] px-2.5 text-ui", on ? "bg-white font-medium text-stone-900 shadow-[var(--sh-sm)]" : "text-stone-700");
  return (
    <Section id="reader" title="Reader" note="For books you open for the first time; each book remembers its own view.">
      <Row label="Layout"><div className="flex gap-0.5 rounded-[9px] bg-stone-100 p-[3px]">{(["auto", "single", "two"] as const).map((l) => <button key={l} data-default-layout={l} aria-pressed={d.layout === l} onClick={() => set({ layout: l })} className={seg(d.layout === l)}>{l === "auto" ? "Auto" : l === "single" ? "Single" : "Two-up"}</button>)}</div></Row>
      <Row label="Turn pages by"><div className="flex gap-0.5 rounded-[9px] bg-stone-100 p-[3px]">{(["scroll", "pages"] as const).map((n) => <button key={n} data-default-nav={n} aria-pressed={d.nav === n} onClick={() => set({ nav: n })} className={seg(d.nav === n)}>{n === "scroll" ? "Scrolling" : "Pages"}</button>)}</div></Row>
    </Section>
  );
}
function AccountSection() {
  return (
    <Section id="account" title="Account">
      <Row label="All projects"><Button variant="outline" onClick={() => go("/")}>Open</Button></Row>
      <Row label="Log out of this device"><Button variant="outline" id="settings-logout" onClick={async () => { await api.logout().catch(() => {}); location.href = "/login"; }}>Log out</Button></Row>
    </Section>
  );
}

/** Plays the voice's sample (ElevenLabs preview_url). */
function PreviewButton({ url }: { url: string }) {
  const [playing, setPlaying] = useState(false);
  const el = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => { el.current?.pause(); }, [url]);
  const toggle = () => {
    if (playing) { el.current?.pause(); setPlaying(false); return; }
    el.current?.pause();
    const a = new Audio(url);
    el.current = a;
    a.onended = a.onpause = () => setPlaying(false);
    void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };
  return <Button size="icon-sm" type="button" id="voice-preview" onClick={toggle} aria-label={playing ? "Stop the sample" : "Play a sample"}>{playing ? <Pause /> : <Play />}</Button>;
}
