// Option A editor: TeX source (mixed text with $…$) with a live preview; Apply re-renders the image in place.
import { useMemo, useState } from "react";
import { renderMath } from "./math";

export function MathEditor({ tex, onApply, onCancel }: { tex: string; onApply: (tex: string) => void; onCancel: () => void }) {
  const [src, setSrc] = useState(tex);
  const preview = useMemo(() => { try { return renderMath(src); } catch (e) { return { svg: "", width: 0, height: 0, error: String(e) }; } }, [src]);
  return (
    <div className="math-editor" data-testid="math-editor" onKeyDown={(e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onApply(src); }
      if (e.key === "Escape") onCancel();
      e.stopPropagation();
    }}>
      <textarea autoFocus value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} data-testid="math-source" />
      <div className="preview" data-testid="math-preview" dangerouslySetInnerHTML={{ __html: preview.svg }} />
      {preview.error && <div style={{ color: "#b00", fontSize: 12 }}>{preview.error}</div>}
      <div className="row">
        <span style={{ flex: 1, color: "#888", fontSize: 12 }}>text with $…$ math · Ctrl/⌘+Enter applies</span>
        <button onClick={onCancel}>Cancel</button>
        <button onClick={() => onApply(src)} data-testid="math-apply">Apply</button>
      </div>
    </div>
  );
}
