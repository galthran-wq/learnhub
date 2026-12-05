// The Pencil's tools in the iPad app (decision 0023), laid out as Goodnotes does: the tool icons sit in the pane's
// own bar; the selected tool's options (size, colour) float in a small capsule under the bar; undo and redo float at
// the top left of the content. Only rendered when the shell draws the ink (`lhHost.ink`).
import { Eraser, Highlighter, Lasso, PenLine, Redo2, TextCursor, Undo2 } from "lucide-react";
import { inkHost } from "@/lib/host";
import { HL_COLORS, HL_WIDTHS, inkUi, inkUndo, PEN_COLORS, PEN_WIDTHS, setInk, setTool } from "@/lib/ink";
import type { InkToolName } from "@/lib/nativeBridge";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Tip } from "./ui";

const TOOLS: { tool: InkToolName; label: string; Icon: typeof PenLine }[] = [
  { tool: "lasso", label: "Lasso (move ink)", Icon: Lasso },
  { tool: "pen", label: "Pen", Icon: PenLine },
  { tool: "highlighter", label: "Highlighter", Icon: Highlighter },
  { tool: "eraser", label: "Eraser", Icon: Eraser },
  { tool: "select", label: "Select text with the Pencil (⌘⇧D)", Icon: TextCursor },
];

/** The tool icons, for a pane bar. Tapping the selected pen, highlighter or eraser opens its options. */
export function InkToolButtons() {
  const s = useStore(inkUi);
  if (!inkHost) return null;
  return (
    <div className="flex shrink-0 items-center gap-0.5" data-ink-tools role="toolbar" aria-label="Pencil tools">
      {TOOLS.map(({ tool, label, Icon }) => {
        const on = s.tool === tool;
        const color = tool === "pen" ? s.pen.color : tool === "highlighter" ? s.highlighter.color : null;
        return (
          <Tip key={tool} label={label}>
            <button data-ink-tool={tool} aria-label={label} aria-pressed={on} onClick={() => setTool(tool)}
              className={cn("relative flex size-7 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 [&_svg]:size-4", on && "bg-indigo-50 text-indigo-700 hover:bg-indigo-100")}>
              <Icon strokeWidth={on ? 2.2 : 1.8} />
              {color && <span className="absolute bottom-[3px] left-1/2 h-[3px] w-3 -translate-x-1/2 rounded-full" style={{ background: color }} />}
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

/** The selected tool's options and the undo capsule, floating over the top of the pane's content. Put it inside the
 *  content's positioned box, right under the pane bar. */
export function InkFloating() {
  const s = useStore(inkUi);
  if (!inkHost) return null;
  const opts = s.options && (s.tool === "pen" || s.tool === "highlighter" || s.tool === "eraser");
  return (
    <>
      <div data-ink-occluder data-ink-undo className="absolute left-2 top-2 z-30 flex items-center gap-0.5 rounded-xl border border-stone-200 bg-white/95 p-0.5 shadow-sm backdrop-blur">
        <button aria-label="Undo ink" data-ink-undo-btn disabled={!s.canUndo} onClick={() => inkUndo("undo")} className="flex size-7 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 disabled:text-stone-300 disabled:hover:bg-transparent [&_svg]:size-4"><Undo2 /></button>
        <button aria-label="Redo ink" data-ink-redo-btn disabled={!s.canRedo} onClick={() => inkUndo("redo")} className="flex size-7 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 disabled:text-stone-300 disabled:hover:bg-transparent [&_svg]:size-4"><Redo2 /></button>
      </div>
      {opts && (
        <div data-ink-occluder data-ink-options={s.tool} className="card-in absolute left-1/2 top-2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-stone-200 bg-white/95 px-1.5 py-1 shadow-[0_6px_24px_rgba(0,0,0,0.10)] backdrop-blur">
          {s.tool === "eraser" ? (
            <div className="flex rounded-lg bg-stone-100 p-0.5 text-[12.5px]">
              {(["stroke", "pixel"] as const).map((k) => (
                <button key={k} data-eraser={k} aria-pressed={s.eraser === k} onClick={() => setInk({ eraser: k })}
                  className={cn("rounded-md px-2.5 py-1", s.eraser === k ? "bg-white font-medium text-stone-900 shadow-sm" : "text-stone-500")}>{k === "stroke" ? "Whole strokes" : "Partial"}</button>
              ))}
            </div>
          ) : (() => {
            const t = s.tool as "pen" | "highlighter";
            const cur = s[t];
            const widths = t === "pen" ? PEN_WIDTHS : HL_WIDTHS;
            const colors = t === "pen" ? PEN_COLORS : HL_COLORS;
            return (
              <>
                {widths.map((w, i) => (
                  <button key={w} data-ink-width={w} aria-label={`Size ${i + 1}`} aria-pressed={cur.width === w} onClick={() => setInk({ [t]: { ...cur, width: w } })}
                    className={cn("flex size-7 items-center justify-center rounded-lg hover:bg-stone-100", cur.width === w && "bg-stone-100")}>
                    <span className="rounded-full bg-stone-700" style={{ width: 4 + i * 3, height: 4 + i * 3 }} />
                  </button>
                ))}
                <div className="mx-1 h-5 w-px bg-stone-200" />
                {colors.map((c) => (
                  <button key={c} data-ink-color={c} aria-label={`Colour ${c}`} aria-pressed={cur.color === c} onClick={() => setInk({ [t]: { ...cur, color: c } })}
                    className={cn("flex size-7 items-center justify-center rounded-full", cur.color === c && "ring-2 ring-indigo-400 ring-offset-1")}>
                    <span className="size-5 rounded-full border border-black/10" style={{ background: c }} />
                  </button>
                ))}
              </>
            );
          })()}
        </div>
      )}
    </>
  );
}
