// Option B: math rendered live as DOM inside an Excalidraw embeddable (renderEmbeddable).
import { useMemo } from "react";
import { renderMath } from "./math";

export function MathEmbed({ tex, onEdit }: { tex: string; onEdit: () => void }) {
  const r = useMemo(() => renderMath(tex), [tex]);
  return <div className="math-embed" data-testid="math-embed" onDoubleClick={onEdit} dangerouslySetInnerHTML={{ __html: r.svg }} />;
}
