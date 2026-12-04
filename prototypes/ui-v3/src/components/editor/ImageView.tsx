import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { AlignCenter, AlignLeft, AlignRight } from "lucide-react";
import { cn } from "@/lib/utils";

export function ImageView({ node, updateAttributes, selected, editor, getPos }: NodeViewProps) {
  const { src, width, align, caption, alt } = node.attrs as { src: string; width: number; align: "left" | "center" | "right"; caption: string; alt: string };
  const inRow = (() => { const p = typeof getPos === "function" ? getPos() : undefined; return p != null && editor.state.doc.resolve(p).parent.type.name === "imageRow"; })();
  const resize = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).closest("figure")!; const r = host.getBoundingClientRect();
    const z = r.width / host.offsetWidth; const sx = e.clientX, w0 = width;
    const move = (ev: PointerEvent) => updateAttributes({ width: Math.round(Math.max(120, Math.min(720, w0 + (ev.clientX - sx) / z))) });
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  return (
    <NodeViewWrapper as="figure" data-figure="" data-align={inRow ? "row" : align} contentEditable={false}
      className={cn("figure relative", selected && "is-selected")} style={inRow ? { flex: 1, minWidth: 0 } : { width: Math.min(width, 720) }}>
      <img src={src} alt={alt || caption || ""} draggable={false} className="block w-full" />
      {(selected) && !inRow && (
        <div className="absolute left-1/2 top-2 flex -translate-x-1/2 gap-0.5 rounded-lg border border-stone-200 bg-white p-0.5 shadow" data-image-tools="">
          {([["left", AlignLeft, "Wrap text, image on the left"], ["center", AlignCenter, "Centre"], ["right", AlignRight, "Wrap text, image on the right"]] as const).map(([a, Icon, label]) => (
            <button key={a} title={label} aria-label={label} data-align-btn={a} onMouseDown={e => e.preventDefault()} onClick={() => updateAttributes({ align: a })}
              className={cn("flex size-7 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100", align === a && "bg-stone-100 text-stone-900")}><Icon className="size-4" /></button>
          ))}
        </div>
      )}
      {!inRow && <div onPointerDown={resize} data-resize="" title="Drag to resize" className={cn("absolute -right-1.5 bottom-6 h-10 w-3 cursor-ew-resize rounded-full border-2 border-white bg-indigo-500 shadow transition-opacity", selected ? "opacity-100" : "opacity-0")} />}
      <input value={caption} placeholder="Add a caption" onChange={e => updateAttributes({ caption: e.target.value })} onKeyDown={e => e.stopPropagation()}
        className={cn("mt-1 w-full bg-transparent text-center text-[13px] text-stone-500 outline-none placeholder:text-stone-300", !caption && !selected && "opacity-0 focus:opacity-100")} />
    </NodeViewWrapper>
  );
}
