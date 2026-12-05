// The Pencil's tools in the iPad app (decision 0023), as in the ui-v4 prototype: a compact strip floating at the top
// of the page (pen, highlighter, eraser, lasso, select text, four colours, Done), the selected tool's options in a
// small capsule under it, and undo/redo in a capsule at the top left (with a Pencil button that brings the strip
// back after Done). Floating over the content, so it stays in full screen. Only when the shell draws the ink.
import { Check, Eraser, Highlighter, Lasso, PenLine, Redo2, TextCursor, Undo2 } from "lucide-react";
import { inkHost } from "@/lib/host";
import { hideStrip, HL_COLORS, HL_WIDTHS, inkUi, inkUndo, PEN_COLORS, PEN_WIDTHS, setInk, setTool, showStrip, stripShown } from "@/lib/ink";
import type { InkToolName } from "@/lib/nativeBridge";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const TOOLS: { tool: InkToolName; label: string; Icon: typeof PenLine }[] = [
  { tool: "pen", label: "Pen", Icon: PenLine },
  { tool: "highlighter", label: "Highlighter", Icon: Highlighter },
  { tool: "eraser", label: "Eraser", Icon: Eraser },
  { tool: "lasso", label: "Lasso (move ink)", Icon: Lasso },
  { tool: "select", label: "Select text with the Pencil (⌘⇧D)", Icon: TextCursor },
];
const capsule = "rounded-xl border border-stone-200 bg-white/95 shadow-[0_4px_18px_rgba(0,0,0,0.10)] backdrop-blur";
const iconBtn = "flex size-8 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 [&_svg]:size-[18px]";

/** Put it inside the pane content's positioned box. `top`: where the strip sits (below the reader's capsule while it shows). */
export function InkFloating({ top = 8 }: { top?: number }) {
  const s = useStore(inkUi);
  if (!inkHost) return null;
  const inking = s.tool === "pen" || s.tool === "highlighter";
  const colors = s.tool === "highlighter" ? HL_COLORS : PEN_COLORS;
  const cur = s.tool === "highlighter" ? s.highlighter : s.pen;
  const shown = stripShown(s);
  const opts = shown && s.options && (inking || s.tool === "eraser");
  // shown only while the Pencil is in use (the shell's `pencil_active`) or opened by hand from the reader's capsule
  if (!shown) return null;
  return (
    <>
      <div data-ink-occluder data-ink-undo className={cn(capsule, "absolute left-2 top-2 z-30 flex items-center gap-0.5 p-0.5")}>
        <button aria-label="Undo ink" data-ink-undo-btn disabled={!s.canUndo} onClick={() => inkUndo("undo")} className={cn(iconBtn, "disabled:text-stone-300 disabled:hover:bg-transparent")}><Undo2 /></button>
        <button aria-label="Redo ink" data-ink-redo-btn disabled={!s.canRedo} onClick={() => inkUndo("redo")} className={cn(iconBtn, "disabled:text-stone-300 disabled:hover:bg-transparent")}><Redo2 /></button>
      </div>
      {shown && (
        <div className="pointer-events-none absolute inset-x-0 z-30 flex flex-col items-center gap-1.5 pl-[92px] pr-2 transition-[top] duration-150" style={{ top }}>
          <div data-ink-occluder data-ink-strip role="toolbar" aria-label="Pencil tools" className={cn(capsule, "pointer-events-auto flex items-center gap-0.5 p-1")}>
            {TOOLS.map(({ tool, label, Icon }) => {
              const on = s.tool === tool;
              return (
                <button key={tool} data-ink-tool={tool} aria-label={label} aria-pressed={on} onClick={() => setTool(tool)}
                  className={cn(iconBtn, on && "bg-accent-soft text-accent hover:bg-accent-soft")}><Icon strokeWidth={on ? 2.2 : 1.8} /></button>
              );
            })}
            <div className="mx-1 h-5 w-px bg-stone-200" />
            {colors.map((c) => (
              <button key={c} data-ink-color={c} aria-label={`Colour ${c}`} aria-pressed={inking && cur.color === c}
                onClick={() => { if (!inking) setTool("pen"); const t = inking ? (s.tool as "pen" | "highlighter") : "pen"; setInk({ [t]: { ...s[t], color: c } }); }}
                className={cn("flex size-8 items-center justify-center rounded-full", inking && cur.color === c && "ring-2 ring-accent ring-offset-1")}>
                <span className="size-5 rounded-full border border-black/10" style={{ background: c }} />
              </button>
            ))}
            <div className="mx-1 h-5 w-px bg-stone-200" />
            <button aria-label="Done" data-ink-done onClick={hideStrip} className={iconBtn}><Check /></button>
          </div>
          {opts && (
            <div data-ink-occluder data-ink-options={s.tool} className={cn(capsule, "card-in pointer-events-auto flex items-center gap-1 px-1.5 py-1")}>
              {s.tool === "eraser" ? (
                <div className="flex rounded-lg bg-stone-100 p-0.5 text-[13px]">
                  {(["stroke", "pixel"] as const).map((k) => (
                    <button key={k} data-eraser={k} aria-pressed={s.eraser === k} onClick={() => setInk({ eraser: k })}
                      className={cn("rounded-md px-2.5 py-1", s.eraser === k ? "bg-white font-medium text-stone-900 shadow-sm" : "text-stone-500")}>{k === "stroke" ? "Whole strokes" : "Partial"}</button>
                  ))}
                </div>
              ) : (s.tool === "pen" ? PEN_WIDTHS : HL_WIDTHS).map((w, i) => {
                const t = s.tool as "pen" | "highlighter";
                return (
                  <button key={w} data-ink-width={w} aria-label={`Size ${i + 1}`} aria-pressed={cur.width === w} onClick={() => setInk({ [t]: { ...cur, width: w } })}
                    className={cn("flex size-8 items-center justify-center rounded-lg hover:bg-stone-100", cur.width === w && "bg-stone-100")}>
                    <span className="rounded-full bg-stone-800" style={{ width: 4 + i * 3, height: 4 + i * 3 }} />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The Pencil button for the reader's capsule (ui-v4's slot): shows or hides the strip by hand. */
export function InkPencilButton({ className }: { className?: string }) {
  const on = useStore(inkUi, (s) => stripShown(s));
  if (!inkHost) return null;
  return (
    <button aria-label="Pencil tools" aria-pressed={on} data-ink-pencil-btn onClick={() => (on ? hideStrip() : showStrip())}
      className={cn(className, on && "bg-accent-soft text-accent")}><PenLine className="size-4" /></button>
  );
}
