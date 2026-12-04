import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { AlignCenter, AlignLeft, AlignRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LhStorage } from "./extensions";

export function ImageView({ node, updateAttributes, selected, editor }: NodeViewProps) {
  const { src, width, align, alt } = node.attrs as { src: string; width: number | null; align: "left" | "center" | "right"; alt: string };
  const resolve = ((editor.storage as unknown as { lh?: LhStorage }).lh?.resolveSrc) ?? ((s: string) => s);
  const editable = editor.isEditable;
  const resize = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).closest("figure")!;
    const r = host.getBoundingClientRect();
    const z = r.width / host.offsetWidth;
    const sx = e.clientX, w0 = width ?? host.offsetWidth;
    const move = (ev: PointerEvent) => updateAttributes({ width: Math.round(Math.max(120, Math.min(608, w0 + (ev.clientX - sx) / z))) });
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  return (
    <NodeViewWrapper as="figure" data-figure="" data-align={align} contentEditable={false} className={cn("figure relative", selected && "is-selected")} style={{ width: width ? Math.min(width, 608) : "fit-content", maxWidth: "100%" }}>
      <img src={resolve(src)} alt={alt || ""} draggable={false} className={cn("block max-w-full", width && "w-full")} />
      {selected && editable && (
        <div className="absolute left-1/2 top-2 flex -translate-x-1/2 gap-0.5 rounded-lg border border-stone-200 bg-white p-0.5 shadow" data-image-tools="">
          {([["left", AlignLeft, "Wrap text, image on the left"], ["center", AlignCenter, "Centre"], ["right", AlignRight, "Wrap text, image on the right"]] as const).map(([a, Icon, label]) => (
            <button key={a} title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={() => updateAttributes({ align: a })}
              className={cn("flex size-7 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100", align === a && "bg-stone-100 text-stone-900")}><Icon className="size-4" /></button>
          ))}
        </div>
      )}
      {editable && <div onPointerDown={resize} data-resize="" title="Drag to resize" className={cn("absolute -right-1.5 bottom-6 h-10 w-3 cursor-ew-resize rounded-full border-2 border-white bg-indigo-500 shadow transition-opacity", selected ? "opacity-100" : "opacity-0")} />}
      {(alt || (selected && editable)) && (
        <input value={alt ?? ""} placeholder="Add a caption" readOnly={!editable} onChange={(e) => updateAttributes({ alt: e.target.value })} onKeyDown={(e) => e.stopPropagation()}
          className="mt-1 w-full bg-transparent text-center text-[13px] text-stone-500 outline-none placeholder:text-stone-300" />
      )}
    </NodeViewWrapper>
  );
}
