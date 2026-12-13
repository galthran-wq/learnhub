// The pronunciation player (lib/pronounce.ts): the text, its IPA, Play and Slow. Shown for ```pronounce blocks in the
// tutor's answers, in the learner's messages and in notes. `usePlayer` is its state (also the reader's highlight
// popup), `SayButton` a bare speaker button (a highlight's mark on the page, the highlights list).
import { useEffect, useRef, useState } from "react";
import { CircleAlert, Play, Square, Turtle, Volume2 } from "lucide-react";
import { coarse } from "@/lib/host";
import { play, type PlayState, type PronounceBlock } from "@/lib/pronounce";
import { cn } from "@/lib/utils";
import { Spinner, Tip } from "./ui";

export type PlayMode = "normal" | "slow";
/** One player: Play or Slow (pressing the one that runs stops it), its state and the last error. */
export function usePlayer() {
  const [state, setState] = useState<PlayState>("idle");
  const [mode, setMode] = useState<PlayMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const busy = state === "playing" || state === "loading";
  const run = (block: PronounceBlock, m: PlayMode) => {
    if (!block.text) return;
    if (mode === m && busy) { stop.current?.(); return; }
    setError(null);
    setMode(m);
    stop.current = play(block, m === "slow", (s, why) => {
      setState(s);
      if (s === "error") setError(why ?? "Could not play the audio");
      if (s === "idle" || s === "error") { setMode(null); stop.current = null; }
    });
  };
  const reset = () => { stop.current?.(); setError(null); };
  return { state, mode, error, run, reset, on: (m: PlayMode) => mode === m && state !== "idle" && state !== "error" };
}

/** A speaker button that plays `block` at normal speed (a second press stops it). */
export function SayButton({ block, className, style, iconClass = "size-3.5", label = "Play pronunciation", ...rest }: { block: PronounceBlock; className?: string; style?: React.CSSProperties; iconClass?: string; label?: string } & Record<`data-${string}`, string | undefined>) {
  const p = usePlayer();
  const on = p.on("normal");
  return (
    <button type="button" {...rest} aria-label={on ? "Stop" : label} title={p.error ?? undefined} data-state={p.state}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); p.run(block, "normal"); }} className={className} style={style}>
      {on && p.state === "loading" ? <Spinner className={iconClass} /> : on ? <Square className={cn(iconClass, "scale-75 fill-current")} /> : <Volume2 className={iconClass} />}
    </button>
  );
}

export function PronounceCard({ block, placeholder, className }: { block: PronounceBlock; placeholder?: string; className?: string }) {
  const { state, mode, error, run: runBlock, reset } = usePlayer();
  useEffect(reset, [block.text, block.lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = (m: PlayMode) => runBlock(block, m);

  const btn = (m: PlayMode) => {
    const on = mode === m && state !== "idle" && state !== "error";
    const Icon = m === "normal" ? Play : Turtle;
    return (
      <button type="button" data-pronounce-btn={m} aria-label={on ? "Stop" : m === "normal" ? "Play" : "Play slowly"} disabled={!block.text}
        onMouseDown={(e) => e.preventDefault()} onClick={() => run(m)}
        className={cn("flex shrink-0 items-center gap-1 rounded-md px-2 text-meta text-stone-600 hover:bg-stone-100 hover:text-stone-900 disabled:opacity-40", coarse ? "h-10" : "h-7", on && "bg-accent-soft text-accent-strong hover:bg-accent-soft")}>
        {on && state === "loading" ? <Spinner className="size-3.5" /> : on ? <Square className="size-3 fill-current" /> : <Icon className={cn("size-3.5", m === "normal" && "fill-current")} />}
        {on && state === "playing" ? "Stop" : m === "normal" ? "Play" : "Slow"}
      </button>
    );
  };

  return (
    <div data-pronounce="" data-state={state} data-mode={mode ?? undefined} contentEditable={false}
      className={cn("my-2 flex items-center gap-3 rounded-lg bg-white px-3 py-2 not-italic shadow-[var(--sh-sm)]", className)}>
      <div className="min-w-0 flex-1">
        <div data-pronounce-text lang={block.lang} className={cn("font-serif text-[1.05rem] leading-snug", block.text ? "text-stone-900" : "text-stone-400")}>{block.text || placeholder}</div>
        {block.ipa && <div data-pronounce-ipa className="mt-0.5 text-meta leading-snug text-stone-500">{block.ipa}</div>}
      </div>
      {error && (
        <Tip label={error}><span data-pronounce-error className="shrink-0 text-red-600" aria-label={error} role="img"><CircleAlert className="size-4" /></span></Tip>
      )}
      <div className="flex shrink-0 items-center gap-0.5">{btn("normal")}{btn("slow")}</div>
    </div>
  );
}
