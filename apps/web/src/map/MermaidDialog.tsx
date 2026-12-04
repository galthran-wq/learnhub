// "Insert diagram": Mermaid source with a live preview of the editable elements it becomes (rendered with
// Excalidraw's own exporter, so the preview is what lands on the map). Insert places them without overlaps.
import { useEffect, useRef, useState } from "react";
import { exportToSvg } from "@excalidraw/excalidraw";
import { mermaidToElements, type Converted } from "./mermaid";

const SAMPLE = "flowchart TD\n  A[Question] --> B{Clear?}\n  B -- yes --> C[Answer]\n  B -- no --> D[Read again]\n  D --> B";

export function MermaidDialog({ initial, onInsert, onCancel }: { initial?: string; onInsert: (c: Converted, src: string) => void; onCancel: () => void }) {
  const [src, setSrc] = useState(initial ?? SAMPLE);
  const [state, setState] = useState<{ converted: Converted | null; error: string | null; busy: boolean }>({ converted: null, error: null, busy: true });
  const preview = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const n = ++seq.current;
    setState((s) => ({ ...s, busy: true }));
    const t = setTimeout(async () => {
      try {
        const c = await mermaidToElements(src);
        const svg = await exportToSvg({ elements: c.elements, files: null, appState: { exportBackground: false, viewBackgroundColor: "#ffffff" } as any, exportPadding: 8 });
        if (n !== seq.current) return;
        svg.removeAttribute("width"); svg.removeAttribute("height");
        svg.style.width = "100%"; svg.style.height = "auto"; svg.style.maxHeight = "360px";
        preview.current?.replaceChildren(svg);
        setState({ converted: c, error: null, busy: false });
      } catch (e) {
        if (n !== seq.current) return;
        setState({ converted: null, error: String((e as Error)?.message ?? e), busy: false });
      }
    }, 250);
    return () => clearTimeout(t);
  }, [src]);

  const insert = () => { if (state.converted && !state.busy) onInsert(state.converted, src); };
  return (
    <div className="absolute inset-0 z-30 flex items-start justify-center bg-stone-900/10 p-6" onPointerDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div data-mermaid-dialog className="card-in flex max-h-full w-[min(880px,100%)] flex-col gap-2 rounded-xl border border-stone-200 bg-white p-3 shadow-xl"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); insert(); } if (e.key === "Escape") onCancel(); e.stopPropagation(); }}>
        <div className="flex items-baseline gap-2">
          <div className="text-[14px] font-medium text-stone-900">Insert a diagram</div>
          <div className="text-[12px] text-stone-500">Mermaid: flowchart, sequence, class, state, ER… becomes boxes and arrows you can edit</div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2 md:flex-row">
          <textarea autoFocus value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} data-mermaid-source
            className="min-h-[220px] w-full rounded-md border border-stone-200 p-2 font-mono text-[13px] focus:border-indigo-400 focus:outline-none md:w-[45%]" />
          <div className="relative flex min-h-[220px] flex-1 items-center justify-center overflow-auto rounded-md border border-dashed border-stone-200 p-2">
            <div ref={preview} data-mermaid-preview className={state.error ? "hidden" : "w-full"} />
            {state.error && <pre data-mermaid-error className="whitespace-pre-wrap text-[12px] text-red-600">{state.error}</pre>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="flex-1 text-[11.5px] text-stone-400">⌘/Ctrl+Enter inserts</span>
          <button onClick={onCancel} className="h-8 rounded-md px-3 text-[13px] text-stone-600 hover:bg-stone-100">Cancel</button>
          <button onClick={insert} disabled={!state.converted || state.busy} data-mermaid-insert className="h-8 rounded-md bg-stone-900 px-3 text-[13px] font-medium text-white hover:bg-stone-800 disabled:opacity-40">Insert</button>
        </div>
      </div>
    </div>
  );
}
