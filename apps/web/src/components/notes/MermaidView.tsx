// A ```mermaid block in a note: the rendered diagram, and its source with a live preview while the caret is in it.
// The Markdown keeps plain Mermaid. Rendering uses Pele (DOM-free Mermaid renderer), loaded on first use.
import { useEffect, useRef, useState } from "react";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import * as Popover from "@radix-ui/react-popover";
import { Map as MapIcon, Pencil } from "lucide-react";
import { api } from "@/lib/api";
import { mapTitleFromPath } from "@/lib/maps";
import { useProject } from "@/lib/project";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { popoverCls } from "@/components/ui";

/** Pele's SVG without anything active: no scripts, foreign objects, event handlers or javascript: links. */
function cleanSvg(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (root.tagName !== "svg") return "";
  root.querySelectorAll("script, foreignObject, iframe, object, embed").forEach((n) => n.remove());
  for (const el of [root, ...root.querySelectorAll("*")]) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || (/href$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
    }
  }
  return new XMLSerializer().serializeToString(root);
}

export async function renderMermaid(src: string): Promise<{ svg: string } | { error: string }> {
  if (!src.trim()) return { error: "Empty diagram" };
  try {
    const { renderAsync } = await import("pele/lazy");
    const r = await renderAsync(src);
    return { svg: cleanSvg(r.svg) };
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

function useRendered(src: string) {
  const [out, setOut] = useState<{ svg: string | null; error: string | null }>({ svg: null, error: null });
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const r = await renderMermaid(src);
      if (!live) return;
      setOut((o) => ("svg" in r ? { svg: r.svg, error: null } : { svg: o.svg, error: r.error }));
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [src]);
  return out;
}

function CopyToMap({ src }: { src: string }) {
  const d = useProject();
  const copy = async (path: string) => {
    try {
      const [{ mermaidToElements, placeDiagram }, { parseMap, serializeScene }] = await Promise.all([import("@/map/mermaid"), import("@/map/mapFile")]);
      const r = await api.read(d.project, path);
      if (!r) throw new Error("the map is gone");
      const s = await parseMap(r.text, mapTitleFromPath(path));
      const c = await mermaidToElements(src);
      placeDiagram(s.elements, c.elements, "right");
      await api.write(d.project, path, serializeScene(s.title, [...s.elements, ...c.elements], s.appState), r.sha, "application/json");
      toast(`Copied the diagram to ${mapTitleFromPath(path)}`);
    } catch (e) {
      toast(`Could not copy the diagram: ${(e as Error).message}`);
    }
  };
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button title="Copy to a map as editable boxes and arrows" data-mermaid-copy className="flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-stone-600 hover:bg-stone-100"><MapIcon className="size-3.5" />Copy to map</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className={cn(popoverCls, "max-h-[50vh] w-64 overflow-auto")} data-mermaid-maps>
          {(d.maps ?? []).length === 0 && <div className="px-2.5 py-2 text-[13px] text-stone-500">No maps yet</div>}
          {(d.maps ?? []).map((m) => (
            <Popover.Close asChild key={m}>
              <button data-mermaid-map={m} onClick={() => void copy(m)} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-stone-100"><MapIcon className="size-4 text-stone-400" /><span className="truncate">{mapTitleFromPath(m)}</span></button>
            </Popover.Close>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function MermaidView({ node, editor, getPos, selectionInside }: ReactNodeViewProps) {
  const src = node.textContent;
  const { svg, error } = useRendered(src);
  const editable = editor.isEditable;
  const posRef = useRef(getPos); posRef.current = getPos;
  const sizeRef = useRef(node.nodeSize); sizeRef.current = node.nodeSize;
  // the source shows while the caret is inside the block
  const inside = !!selectionInside && editable;

  // show the source first, then put the caret at its end (a hidden contentDOM can't hold the browser's selection)
  const [opening, setOpening] = useState(false);
  const edit = () => {
    if (typeof getPos() !== "number" || !editable) return;
    setOpening(true);
  };
  useEffect(() => {
    if (!opening) return;
    const pos = posRef.current();
    if (typeof pos === "number") editor.commands.focus(pos + sizeRef.current - 1, { scrollIntoView: true });
    const t = setTimeout(() => setOpening(false), 50);
    return () => clearTimeout(t);
  }, [opening, editor]);
  const showSource = inside || opening;

  return (
    <NodeViewWrapper data-mermaid-block="" className={cn("mermaid-block group relative my-3 rounded-xl border", showSource ? "border-indigo-300" : "border-transparent hover:border-stone-200")}>
      {!showSource && editable && (
        <div contentEditable={false} className="absolute right-1.5 top-1.5 z-10 flex gap-0.5 rounded-lg border border-stone-200 bg-white p-0.5 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <button title="Edit the diagram" data-mermaid-edit onMouseDown={(e) => e.preventDefault()} onClick={edit} className="flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-stone-600 hover:bg-stone-100"><Pencil className="size-3.5" />Edit</button>
          <CopyToMap src={src} />
        </div>
      )}
      <div className={cn(!showSource && "hidden")}>
        <div contentEditable={false} className="px-2 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-stone-400">Mermaid</div>
        <pre className="!mt-1"><NodeViewContent<"code"> as="code" className="language-mermaid" /></pre>
      </div>
      <div contentEditable={false} onDoubleClick={edit} data-mermaid-diagram=""
        className={cn("flex justify-center overflow-x-auto px-2 py-2 [&_svg]:h-auto [&_svg]:max-w-full", editable && !showSource && "cursor-text")}>
        {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : !error && <div className="h-16" />}
      </div>
      {error && (
        <div contentEditable={false} data-mermaid-error="" className="mx-2 mb-2 whitespace-pre-wrap rounded-md bg-red-50 px-2 py-1.5 font-mono text-[12px] text-red-700">{error}</div>
      )}
    </NodeViewWrapper>
  );
}
