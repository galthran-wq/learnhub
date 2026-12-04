// TeX source (text with $…$ math) with a live preview; Apply re-renders the map image in place.
import { useMemo, useState } from "react";
import { renderMath } from "./math";

export function MathEditor({ tex, onApply, onCancel }: { tex: string; onApply: (tex: string) => void; onCancel: () => void }) {
  const [src, setSrc] = useState(tex);
  const preview = useMemo(() => { try { return renderMath(src); } catch (e) { return { svg: "", width: 0, height: 0, error: String(e) }; } }, [src]);
  return (
    <div data-math-editor className="card-in absolute right-3 top-3 z-20 flex w-[360px] flex-col gap-2 rounded-xl border border-stone-200 bg-white p-3 shadow-xl"
      onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onApply(src); } if (e.key === "Escape") onCancel(); e.stopPropagation(); }}>
      <div className="text-[12px] text-stone-500">Text with $…$ math</div>
      <textarea autoFocus value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} data-math-source
        className="min-h-[80px] w-full rounded-md border border-stone-200 p-2 font-mono text-[13px] focus:border-indigo-400 focus:outline-none" />
      <div className="min-h-10 overflow-auto rounded-md border border-dashed border-stone-200 p-1.5" dangerouslySetInnerHTML={{ __html: preview.svg }} />
      {preview.error && <div className="text-[12px] text-red-600">{preview.error}</div>}
      <div className="flex items-center gap-2">
        <span className="flex-1 text-[11.5px] text-stone-400">⌘/Ctrl+Enter applies</span>
        <button onClick={onCancel} className="h-8 rounded-md px-3 text-[13px] text-stone-600 hover:bg-stone-100">Cancel</button>
        <button onClick={() => onApply(src)} data-math-apply className="h-8 rounded-md bg-stone-900 px-3 text-[13px] font-medium text-white hover:bg-stone-800">Apply</button>
      </div>
    </div>
  );
}
