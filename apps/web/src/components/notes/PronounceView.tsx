// A ```pronounce block in a note: the player, and its source (the text, `lang:`, `ipa:`) while the caret is in it.
// The Markdown keeps the plain block.
import { useEffect, useRef, useState } from "react";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { Pencil } from "lucide-react";
import { coarse } from "@/lib/host";
import { parseBlock } from "@/lib/pronounce";
import { cn } from "@/lib/utils";
import { PronounceCard } from "../Pronounce";

export function PronounceView({ node, editor, getPos, selectionInside }: ReactNodeViewProps) {
  const src = node.textContent;
  const block = parseBlock(src);
  const editable = editor.isEditable;
  const posRef = useRef(getPos); posRef.current = getPos;
  const inside = !!selectionInside && editable;

  // show the source first, then put the caret at the end of its text line (a hidden contentDOM can't hold a caret)
  const [opening, setOpening] = useState(false);
  const edit = () => { if (editable && typeof getPos() === "number") setOpening(true); };
  useEffect(() => {
    if (!opening) return;
    const pos = posRef.current();
    if (typeof pos === "number") editor.commands.focus(pos + 1 + (src.split("\n")[0]?.length ?? 0), { scrollIntoView: true });
    const t = setTimeout(() => setOpening(false), 50);
    return () => clearTimeout(t);
  }, [opening, editor]); // eslint-disable-line react-hooks/exhaustive-deps
  const showSource = inside || opening;

  return (
    <NodeViewWrapper data-pronounce-block="" className={cn("pronounce-block group relative my-3 rounded-xl border", showSource ? "border-accent-line" : "border-transparent")}>
      <div className={cn(!showSource && "hidden")}>
        <div contentEditable={false} className="px-2 pt-1.5 text-meta font-medium uppercase tracking-wide text-stone-500">Pronunciation<span className="font-normal normal-case tracking-normal"> · the text, then lang: es and (optional) ipa: /…/</span></div>
        <pre className="!mt-1"><NodeViewContent<"code"> as="code" className="language-pronounce" /></pre>
      </div>
      <div contentEditable={false} onDoubleClick={edit} className={cn("relative", showSource && "px-2 pb-1")}>
        <PronounceCard block={block} placeholder="Type the phrase to hear" className="my-0" />
        {!showSource && editable && (
          <button title="Edit the text" data-pronounce-edit onMouseDown={(e) => e.preventDefault()} onClick={edit}
            className={cn("absolute -top-2.5 right-2 flex h-6 items-center gap-1 rounded-md border border-stone-200 bg-white px-1.5 text-meta text-stone-600 opacity-0 shadow-sm transition-opacity hover:bg-stone-100 group-hover:opacity-100 focus-visible:opacity-100", coarse && "opacity-100")}>
            <Pencil className="size-3" />Edit
          </button>
        )}
      </div>
    </NodeViewWrapper>
  );
}
