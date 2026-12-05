// The call UI at the bottom of the chat panel (in place of the composer while a call runs): an animated sphere that
// follows the audio, and only mute and hang up next to it. The sphere is a canvas drawn every frame from
// lib/voice.ts `levels()` (WebAudio analysers), so React renders only when the call's state changes.
//   connecting: grey, still · listening: a quiet neutral breath · user (the learner is speaking): cool blue with a
//   rippling edge that follows the mic · thinking: the app's accent (--accent), a slow pulse · speaking: the accent,
//   warmer, swelling with the tutor's voice.
import { useEffect, useRef } from "react";
import { Mic, MicOff, PhoneOff, Volume2 } from "lucide-react";
import { useStore } from "@/lib/store";
import { cn, trunc } from "@/lib/utils";
import { hangUp, levels, resumeAudio, setMuted, voice, type CallStatus } from "@/lib/voice";
import { Button, Tip } from "../ui";

export type OrbState = "connecting" | "listening" | "user" | "thinking" | "speaking";
type RGB = [number, number, number];
// [core, rim] colours per state; the drawn colour eases towards the current state's
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** The --accent CSS colour as RGB (a warm stone when the theme has none). */
function accentRGB(): RGB {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [120, 113, 108];
}
function palette(): Record<OrbState, [RGB, RGB]> {
  const a = accentRGB(), white: RGB = [255, 255, 255], warm: RGB = [245, 158, 11];
  return {
    connecting: [[214, 211, 209], [168, 162, 158]],
    listening: [[231, 229, 228], [168, 162, 158]],
    user: [[186, 230, 253], [56, 132, 246]],
    thinking: [mix(a, white, 0.78), mix(a, white, 0.25)],
    speaking: [mix(mix(a, warm, 0.3), white, 0.7), mix(a, warm, 0.3)],
  };
}
const USER_LEVEL = 0.12; // mic level above which the learner counts as speaking (the orb turns blue)

function orbState(status: CallStatus, mic: number): OrbState {
  if (status === "speaking") return "speaking";
  if (status === "thinking") return "thinking";
  if (status === "listening") return mic > USER_LEVEL ? "user" : "listening";
  return "connecting";
}

/** The sphere itself; sizes itself from its box (works in a docked or a floating chat). */
export function VoiceOrb({ className }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const status = useRef<CallStatus>(voice.get().status);
  useEffect(() => voice.subscribe(() => { status.current = voice.get().status; }), []);

  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    let raf = 0, last = performance.now(), t = 0, shown: OrbState | "" = "";
    let amp = 0, scale = 1;
    const COLORS = palette();
    const col: [RGB, RGB] = [[...COLORS.connecting[0]], [...COLORS.connecting[1]]];
    const fit = () => {
      const r = cv.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    };
    const ro = new ResizeObserver(fit);
    ro.observe(cv);
    fit();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt;
      const lv = levels();
      const st = orbState(status.current, lv.mic);
      if (st !== shown) { shown = st; cv.dataset.state = st; cv.parentElement?.setAttribute("data-state", st); }
      // ease colours (~250 ms) and motion towards the state
      const k = 1 - Math.exp(-dt * 6);
      for (let i = 0; i < 2; i++) for (let c = 0; c < 3; c++) col[i][c] += (COLORS[st][i][c] - col[i][c]) * k;
      const level = st === "user" ? lv.mic : st === "speaking" ? lv.out : 0;
      const breath = st === "thinking" ? 0.05 * Math.sin(t * 2.4) : st === "connecting" ? 0 : 0.025 * Math.sin(t * 1.3);
      scale += ((st === "speaking" ? 1 + level * 0.22 : 1) + breath - scale) * (1 - Math.exp(-dt * 10));
      amp += ((st === "user" ? 0.04 + level * 0.16 : st === "speaking" ? 0.02 + level * 0.05 : st === "thinking" ? 0.025 : 0.012) - amp) * (1 - Math.exp(-dt * 8));

      const W = cv.width, H = cv.height, R = Math.min(W, H) * 0.36 * scale, cx = W / 2, cy = H / 2;
      ctx.clearRect(0, 0, W, H);
      // a soft halo while sound comes through
      const halo = ctx.createRadialGradient(cx, cy, R * 0.8, cx, cy, R * 1.35);
      const hc = col[1];
      halo.addColorStop(0, `rgba(${hc[0] | 0},${hc[1] | 0},${hc[2] | 0},${0.12 + level * 0.3})`);
      halo.addColorStop(1, `rgba(${hc[0] | 0},${hc[1] | 0},${hc[2] | 0},0)`);
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, W, H);
      // the sphere: an outline made wavy by a few travelling sines, a light from the upper left
      ctx.beginPath();
      const N = 72;
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const w = Math.sin(a * 3 + t * 2.1) * 0.5 + Math.sin(a * 5 - t * 3.3) * 0.3 + Math.sin(a * 2 + t * 1.2) * 0.2;
        const r = R * (1 + amp * w);
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      const spin = st === "thinking" ? t * 0.8 : t * 0.25;
      const g = ctx.createRadialGradient(cx - R * 0.35 + Math.cos(spin) * R * 0.1, cy - R * 0.4 + Math.sin(spin) * R * 0.1, R * 0.05, cx, cy, R * 1.05);
      const [c0, c1] = col;
      g.addColorStop(0, "rgba(255,255,255,0.95)");
      g.addColorStop(0.35, `rgb(${c0[0] | 0},${c0[1] | 0},${c0[2] | 0})`);
      g.addColorStop(1, `rgb(${c1[0] | 0},${c1[1] | 0},${c1[2] | 0})`);
      ctx.fillStyle = g;
      ctx.fill();
      raf = requestAnimationFrame(frame);
    };
    const start = () => { if (!raf && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const stop = () => { cancelAnimationFrame(raf); raf = 0; };
    const vis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", vis);
    start();
    return () => { stop(); ro.disconnect(); document.removeEventListener("visibilitychange", vis); };
  }, []);

  return <canvas ref={canvas} id="call-orb" data-state="connecting" aria-hidden className={cn("block size-full", className)} />;
}

const LABEL: Record<string, string> = { connecting: "Connecting…", listening: "Listening", thinking: "Thinking…", speaking: "Speaking" };

/** The bottom of the chat panel during a call. `otherChat` is the call's chat title when the panel shows another. */
export function CallDock({ otherChat, onShowChat }: { otherChat: string | null; onShowChat: () => void }) {
  const v = useStore(voice);
  const connecting = v.status === "connecting";
  return (
    <div id="call-dock" data-call-status={v.status} className="flex shrink-0 flex-col items-center gap-1 border-t border-stone-200 px-3 pb-3 pt-2">
      <div className="flex w-full items-center justify-center gap-4">
        <Tip label={v.muted ? "Unmute" : "Mute"}>
          <Button size="icon" id="call-mute" aria-pressed={v.muted} aria-label={v.muted ? "Unmute the microphone" : "Mute the microphone"} disabled={connecting}
            onClick={() => void setMuted(!v.muted)} className={cn("rounded-full", v.muted && "bg-amber-100 text-amber-800 hover:bg-amber-200 hover:text-amber-900")}>
            {v.muted ? <MicOff /> : <Mic />}
          </Button>
        </Tip>
        <div className="size-[68px] shrink-0" id="call-orb-box" role="img" aria-label={LABEL[v.status] ?? "Call"} title={LABEL[v.status]}>
          <VoiceOrb />
        </div>
        <Tip label="End call">
          <Button size="icon" id="call-hangup" aria-label="End call" onClick={() => void hangUp()} className="rounded-full bg-red-600 text-white hover:bg-red-700 hover:text-white"><PhoneOff /></Button>
        </Tip>
      </div>
      <span className="sr-only" id="call-status" aria-live="polite">{LABEL[v.status] ?? ""}</span>
      {(v.audioBlocked || otherChat) && (
        <div className="flex items-center gap-2 text-[12px] text-stone-500">
          {v.audioBlocked && <button type="button" id="call-enable-audio" onClick={resumeAudio} className="flex items-center gap-1 text-[var(--accent,#57534e)] hover:underline"><Volume2 className="size-3.5" />Enable audio</button>}
          {otherChat && <button type="button" onClick={onShowChat} className="text-[var(--accent,#57534e)] hover:underline" title="This call belongs to that chat: show it">Call in {trunc(otherChat, 40)}</button>}
        </div>
      )}
    </div>
  );
}
