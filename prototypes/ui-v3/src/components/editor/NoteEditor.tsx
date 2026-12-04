import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { Mathematics } from "@tiptap/extension-mathematics";
import { Markdown } from "@tiptap/markdown";
import { Bold, Code, Heading2, Italic, List, PenLine, Sigma, Quote as QuoteIcon, Heading1, ListOrdered, Image as ImageIcon, SquareCode, Minus, Pilcrow, Superscript, Columns2 } from "lucide-react";
import "katex/dist/katex.min.css";
import { Citation, DrawingBlock, TutorBlock } from "./extensions";
import { BlockIds, Figure, ImageRow } from "./blocks";
import { InkOverlay, type InkStroke, type InkTool } from "./InkOverlay";
import { bridge, pendingPen, samplePlot, STACK_SVG } from "@/lib/bridge";
import { cn } from "@/lib/utils";

export type NoteEditorHandle = { addQuote: (q: { text: string; page: number }) => void; getMarkdown: () => string; editor: Editor | null };

type Props = { html: string; onChange: (html: string) => void; placeholder?: string; ink: InkStroke[]; onInk: (s: InkStroke[]) => void; tool: InkTool };

type SlashItem = { id: string; label: string; hint: string; icon: React.ReactNode; run: (e: Editor) => void };
const SLASH: SlashItem[] = [
  { id: "text", label: "Text", hint: "Plain paragraph", icon: <Pilcrow />, run: e => e.chain().focus().setParagraph().run() },
  { id: "h1", label: "Heading", hint: "Large section title", icon: <Heading1 />, run: e => e.chain().focus().toggleHeading({ level: 2 }).run() },
  { id: "h2", label: "Subheading", hint: "Smaller title", icon: <Heading2 />, run: e => e.chain().focus().toggleHeading({ level: 3 }).run() },
  { id: "bullets", label: "Bulleted list", hint: "", icon: <List />, run: e => e.chain().focus().toggleBulletList().run() },
  { id: "numbers", label: "Numbered list", hint: "", icon: <ListOrdered />, run: e => e.chain().focus().toggleOrderedList().run() },
  { id: "drawing", label: "Drawing", hint: "Sketch with the Pencil; add images and snippets", icon: <PenLine />, run: e => e.chain().focus().insertContent([{ type: "drawing", attrs: { height: 300 } }, { type: "paragraph" }]).run() },
  { id: "math", label: "Math block", hint: "LaTeX, e.g. T(n) = T(n-1) + 1", icon: <Sigma />, run: e => e.chain().focus().insertBlockMath({ latex: "T(n) = T(n-1) + 1" }).run() },
  { id: "inline", label: "Inline math", hint: "Or type $x^2$ in a sentence", icon: <Superscript />, run: e => e.chain().focus().insertInlineMath({ latex: "x^2" }).run() },
  { id: "quote", label: "Quote", hint: "", icon: <QuoteIcon />, run: e => e.chain().focus().toggleBlockquote().run() },
  { id: "code", label: "Code", hint: "Code block", icon: <SquareCode />, run: e => e.chain().focus().toggleCodeBlock().run() },
  { id: "image", label: "Image", hint: "Insert a picture (or paste / drop one)", icon: <ImageIcon />, run: e => e.chain().focus().insertContent({ type: "image", attrs: { src: samplePlot(), width: 420, caption: "Frames on the stack during countdown(3)" } }).run() },
  { id: "row", label: "Images side by side", hint: "Two images in a row", icon: <Columns2 />, run: e => e.chain().focus().insertContent({ type: "imageRow", content: [{ type: "image", attrs: { src: samplePlot(), caption: "Calls" } }, { type: "image", attrs: { src: "data:image/svg+xml;utf8," + encodeURIComponent(STACK_SVG), caption: "Stack" } }] }).run() },
  { id: "divider", label: "Divider", hint: "", icon: <Minus />, run: e => e.chain().focus().setHorizontalRule().run() },
];

export const NoteEditor = forwardRef<NoteEditorHandle, Props>(function NoteEditor({ html, onChange, placeholder, ink, onInk, tool }, ref) {
  const wrap = useRef<HTMLDivElement>(null);
  const [slash, setSlash] = useState<null | { from: number; to: number; q: string; x: number; y: number }>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [mathEdit, setMathEdit] = useState<null | { pos: number; latex: string; kind: "inline" | "block"; x: number; y: number }>(null);
  const [showMd, setShowMd] = useState(false);
  const slashRef = useRef(slash); slashRef.current = slash;
  const items = useMemo(() => SLASH.filter(i => !slash?.q || i.label.toLowerCase().includes(slash.q.toLowerCase())), [slash?.q]);
  const itemsRef = useRef(items); itemsRef.current = items; const idxRef = useRef(slashIdx); idxRef.current = slashIdx;

  const editRef = useRef<Editor | null>(null);
  const openMath = (kind: "inline" | "block") => (node: any, pos: number) => {
    const ed = editRef.current; if (!ed) return; const c = ed.view.coordsAtPos(pos);
    setMathEdit({ pos, latex: node.attrs.latex, kind, x: c.left, y: c.bottom });
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false } }),
      Figure, ImageRow, BlockIds,
      Placeholder.configure({ placeholder: ({ node }) => node.type.name === "paragraph" ? (placeholder ?? "Write, or type / for blocks") : "" }),
      Mathematics.configure({ inlineOptions: { onClick: openMath("inline") }, blockOptions: { onClick: openMath("block") } }),
      Markdown,
      Citation, TutorBlock, DrawingBlock,
    ],
    content: html,
    editorProps: {
      attributes: { class: "note-prose outline-none" },
      handlePaste: (_view, e) => insertFiles(e.clipboardData?.files),
      handleDrop: (view, e) => { const files = (e as DragEvent).dataTransfer?.files; if (!files?.length) return false; const p = view.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY }); return insertFiles(files, p?.pos); },
      handleClickOn: (_view, _pos, node) => { if (node.type.name === "citation") { bridge.cite(node.attrs.page, node.attrs.quote); return true; } return false; },
      handleKeyDown: (_view, e) => {
        const s = slashRef.current; if (!s) return false;
        if (e.key === "ArrowDown") { setSlashIdx(i => Math.min(itemsRef.current.length - 1, i + 1)); return true; }
        if (e.key === "ArrowUp") { setSlashIdx(i => Math.max(0, i - 1)); return true; }
        if (e.key === "Enter") { const it = itemsRef.current[idxRef.current]; if (it) { runSlash(it); return true; } }
        if (e.key === "Escape") { setSlash(null); return true; }
        return false;
      },
    },
    onUpdate: ({ editor }) => { onChange(editor.getHTML()); detectSlash(editor); },
    onSelectionUpdate: ({ editor }) => detectSlash(editor),
  });
  editRef.current = editor;
  function insertFiles(files?: FileList | null, at?: number) {
    const imgs = [...(files ?? [])].filter(f => f.type.startsWith("image/")); if (!imgs.length) return false;
    imgs.forEach(f => { const r = new FileReader(); r.onload = () => { const ed = editRef.current; if (!ed) return; const node = { type: "image", attrs: { src: String(r.result), width: 420, caption: "" } }; if (at != null) ed.chain().insertContentAt(at, node).run(); else ed.chain().focus().insertContent(node).run(); }; r.readAsDataURL(f); });
    return true;
  }
  const onInkChange = useCallback((s: InkStroke[]) => onInk(s), [onInk]);

  // "/" at the start of a word opens the block menu
  function detectSlash(ed: Editor) {
    const { $from, empty } = ed.state.selection; if (!empty) { setSlash(null); return; }
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
    const m = /(?:^|\s)\/(\w*)$/.exec(before);
    if (!m) { if (slashRef.current) setSlash(null); return; }
    const from = $from.pos - m[1].length - 1; const c = ed.view.coordsAtPos($from.pos);
    if (!slashRef.current || slashRef.current.q !== m[1]) setSlashIdx(0);
    setSlash({ from, to: $from.pos, q: m[1], x: c.left, y: c.bottom });
  }
  function runSlash(it: SlashItem) {
    const ed = editRef.current; const s = slashRef.current; if (!ed || !s) return;
    ed.chain().focus().deleteRange({ from: s.from, to: s.to }).run(); setSlash(null); it.run(ed);
  }

  useImperativeHandle(ref, () => ({
    editor,
    getMarkdown: () => editor?.getMarkdown() ?? "",
    addQuote: q => {
      if (!editor) return;
      editor.chain().focus("end").insertContent([
        { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: q.text + " " }, { type: "citation", attrs: { page: q.page, quote: q.text } }] }] },
        { type: "paragraph" },
      ]).run();
      setTimeout(() => editor.view.dom.querySelector("blockquote:last-of-type")?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
    },
  }), [editor]);

  // Pencil (or Alt + mouse) in the empty space under the note starts a drawing there
  const onTailDown = (e: React.PointerEvent) => {
    if (!editor || !(e.pointerType === "pen" || (e.pointerType === "mouse" && e.altKey))) { if (e.target === e.currentTarget) editor?.commands.focus("end"); return; }
    e.preventDefault();
    pendingPen.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY + 0, pressure: e.pressure };
    editor.chain().insertContentAt(editor.state.doc.content.size, [{ type: "drawing", attrs: { height: 300, fresh: true } }, { type: "paragraph" }]).run();
  };

  useEffect(() => () => { setSlash(null); }, []);

  return (
    <div className="relative">
      {editor && (
        <BubbleMenu editor={editor} shouldShow={({ editor, from, to }) => from !== to && !editor.isActive("drawing") && !editor.isActive("citation")}>
          <div className="flex items-center gap-0.5 rounded-lg border border-stone-200 bg-white p-0.5 shadow-lg" id="format-bar">
            {([
              ["bold", <Bold />, () => editor.chain().focus().toggleBold().run(), "Bold (⌘B)"],
              ["italic", <Italic />, () => editor.chain().focus().toggleItalic().run(), "Italic (⌘I)"],
              ["code", <Code />, () => editor.chain().focus().toggleCode().run(), "Code (⌘E)"],
              ["heading", <Heading2 />, () => editor.chain().focus().toggleHeading({ level: 2 }).run(), "Heading"],
              ["math", <Sigma />, () => { const { from, to } = editor.state.selection; const t = editor.state.doc.textBetween(from, to); editor.chain().focus().deleteRange({ from, to }).insertInlineMath({ latex: t || "x" }).run(); }, "Make math"],
            ] as const).map(([k, icon, run, label]) => (
              <button key={k} title={label} aria-label={label} onMouseDown={e => e.preventDefault()} onClick={run}
                className={cn("flex size-7 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 [&_svg]:size-4", editor.isActive(k) && "bg-stone-100 text-stone-900")}>{icon}</button>
            ))}
          </div>
        </BubbleMenu>
      )}
      <div ref={wrap} className="relative -mx-12 px-12" id="note-body">
        <EditorContent editor={editor} />
        {editor && <InkOverlay host={wrap} strokes={ink} onChange={onInkChange} tool={tool} />}
      </div>
      <div id="note-tail" onPointerDown={onTailDown} className="min-h-[160px] cursor-text" title="Write here with the Pencil to start a drawing" />
      <div className="mt-2 flex items-center gap-3 border-t border-stone-100 pt-3 text-[12px] text-stone-400">
        <span>Type / for blocks · the Pencil writes anywhere (mouse: Alt+drag) · lasso to move ink (long-press, or Alt+Shift+drag)</span>
        <div className="flex-1" />
        <button id="show-md" onClick={() => setShowMd(s => !s)} className="hover:text-stone-700">{showMd ? "Hide" : "Show"} stored Markdown</button>
      </div>
      {showMd && <pre id="md-source" className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-stone-50 p-3 text-[12px] leading-relaxed text-stone-600">{editor?.getMarkdown()}</pre>}

      {slash && items.length > 0 && (
        <div id="slash-menu" className="card-in fixed z-50 w-72 rounded-xl border border-stone-200 bg-white p-1 shadow-[0_12px_40px_rgba(0,0,0,0.12)]" style={{ top: Math.min(slash.y + 6, innerHeight - 380), left: Math.min(slash.x, innerWidth - 300) }}>
          <div className="max-h-80 overflow-auto">
            {items.map((it, i) => (
              <button key={it.id} data-slash={it.id} onMouseDown={e => { e.preventDefault(); runSlash(it); }} onMouseEnter={() => setSlashIdx(i)}
                className={cn("flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left [&_svg]:size-4 [&_svg]:text-stone-500", i === slashIdx && "bg-stone-100")}>
                <span className="flex size-8 items-center justify-center rounded-md border border-stone-200 bg-white">{it.icon}</span>
                <span className="min-w-0"><span className="block text-[13.5px] text-stone-900">{it.label}</span>{it.hint && <span className="block truncate text-[12px] text-stone-400">{it.hint}</span>}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {mathEdit && (
        <div id="math-edit" className="card-in fixed z-50 w-80 rounded-xl border border-stone-200 bg-white p-2.5 shadow-xl" style={{ top: mathEdit.y + 8, left: Math.min(mathEdit.x, innerWidth - 330) }}>
          <div className="mb-1 text-[12px] text-stone-500">LaTeX</div>
          <input autoFocus defaultValue={mathEdit.latex} className="w-full rounded-md border border-stone-200 px-2 py-1.5 font-mono text-[13px] focus:border-indigo-400 focus:outline-none"
            onKeyDown={e => {
              if (e.key === "Escape") setMathEdit(null);
              if (e.key === "Enter") { const latex = (e.target as HTMLInputElement).value; if (mathEdit.kind === "inline") editor?.chain().focus().updateInlineMath({ latex, pos: mathEdit.pos }).run(); else editor?.chain().focus().updateBlockMath({ latex, pos: mathEdit.pos }).run(); setMathEdit(null); }
            }} onBlur={() => setMathEdit(null)} />
          <div className="mt-1 text-[11.5px] text-stone-400">Enter to apply</div>
        </div>
      )}
    </div>
  );
});
