import { forwardRef, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Lasso, PenLine } from "lucide-react";
import type { InkTool } from "@/components/editor/InkOverlay";
import { NoteEditor, type NoteEditorHandle } from "@/components/editor/NoteEditor";
import { cn } from "@/lib/utils";
import type { Note } from "@/types";

type Props = {
  note: Note;
  top?: ReactNode;
  right?: ReactNode;
  meta?: ReactNode;
  onChange: (patch: Partial<Note>) => void;
};

// The note is laid out at one fixed width (like an endless page) and scaled to fit,
// so text, images and ink line up the same on iPad landscape, portrait and the PC.
const PAGE_W = 816; // 720 of content + 48 margins

export const NoteView = forwardRef<NoteEditorHandle, Props>(function NoteView({ note, top, right, meta, onChange }, ref) {
  const outer = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<InkTool>("pen");
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => { const w = outer.current?.clientWidth ?? PAGE_W; if (w > 0) setZoom(Math.min(1.3, w / PAGE_W)); });
    if (outer.current) ro.observe(outer.current); return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} className="h-full overflow-auto overflow-x-hidden bg-white" id="note-view" data-note={note.id}>
      <div className="sticky top-0 z-10 flex h-12 items-center gap-1 border-b border-stone-200 bg-white/95 px-2 backdrop-blur">
        {top}
        <div className="flex-1" />
        <div className="mr-1 flex rounded-lg bg-stone-100 p-0.5" title="Pencil tool">
          {([["pen", PenLine, "Pen"], ["lasso", Lasso, "Lasso: select ink to move or delete"]] as const).map(([t, Icon, label]) => (
            <button key={t} id={`tool-${t}`} title={label} aria-label={label} onClick={() => setTool(t)} className={cn("flex size-7 items-center justify-center rounded-md", tool === t ? "bg-white text-stone-900 shadow-sm" : "text-stone-500")}><Icon className="size-4" /></button>
          ))}
        </div>
        {right}
      </div>
      <article className="mx-auto px-12 pb-24 pt-10" style={{ width: PAGE_W, zoom }} data-zoom={zoom.toFixed(3)}>
        <input id="note-title" value={note.title} onChange={e => onChange({ title: e.target.value })} aria-label="Title"
          className="w-full bg-transparent text-[30px] font-semibold tracking-tight text-stone-900 outline-none" />
        <div className="mb-6 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-stone-500">{meta}</div>
        <NoteEditor key={note.id} ref={ref} html={note.html} onChange={html => onChange({ html })} ink={note.ink ?? []} onInk={ink => onChange({ ink })} tool={tool} />
      </article>
    </div>
  );
});
