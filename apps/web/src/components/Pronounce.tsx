// The pronunciation player (lib/pronounce.ts): the text, its IPA, Play and Slow. Shown for ```pronounce blocks in the
// tutor's answers, in the learner's messages and in notes.
import { useEffect, useRef, useState } from "react";
import { CircleAlert, Play, Square, Turtle } from "lucide-react";
import { coarse } from "@/lib/host";
import { play, type PlayState, type PronounceBlock } from "@/lib/pronounce";
import { cn } from "@/lib/utils";
import { Spinner, Tip } from "./ui";

export function PronounceCard({ block, placeholder, className }: { block: PronounceBlock; placeholder?: string; className?: string }) {
  const [state, setState] = useState<PlayState>("idle");
  const [mode, setMode] = useState<"normal" | "slow" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => { stop.current?.(); setError(null); }, [block.text, block.lang]);

  const run = (m: "normal" | "slow") => {
    if (!block.text) return;
    if (mode === m && (state === "playing" || state === "loading")) { stop.current?.(); return; }
    setError(null);
    setMode(m);
    stop.current = play(block, m === "slow", (s, why) => {
      setState(s);
      if (s === "error") setError(why ?? "Could not play the audio");
      if (s === "idle" || s === "error") { setMode(null); stop.current = null; }
    });
  };

  const btn = (m: "normal" | "slow") => {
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
