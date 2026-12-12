// The TipTap note editor (0017): one block document stored as Markdown. Math via KaTeX ($…$, $$…$$), images
// uploaded next to the note, lh:// links shown as chips, ```mermaid blocks as diagrams (MermaidView), ```pronounce
// blocks as pronunciation players (PronounceView), "/" for blocks,
// a small format bar on selection.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { Mathematics } from "@tiptap/extension-mathematics";
import { Markdown } from "@tiptap/markdown";
import { Bold, Code, Heading1, Heading2, Image as ImageIcon, Italic, List, ListOrdered, Minus, Pilcrow, Quote as QuoteIcon, Sigma, SquareCode, Superscript, Volume2, Workflow } from "lucide-react";
import "katex/dist/katex.min.css";
import { cn } from "@/lib/utils";
import { CodeBlockMermaid, DollarMath, Figure, LhContext } from "./extensions";

export interface NoteEditorHandle {
  editor: Editor | null;
  getMarkdown: () => string;
  setMarkdown: (md: string) => void;
  insertQuote: (q: { page: number; quote: string; href: string }) => void;
}

interface Props {
  markdown: string;
  editable?: boolean;
  onChange: () => void;
  resolveSrc: (src: string) => string;
  openLink: (href: string) => void;
  uploadImage: (file: File) => Promise<string>; // → relative src
}

type SlashItem = { id: string; label: string; hint: string; icon: React.ReactNode; run: (e: Editor) => void };

/** lh:// links are first-class (Link would otherwise drop the unknown scheme). */
const linkConfig = {
  openOnClick: false, autolink: true, protocols: ["lh"],
  isAllowedUri: (url: string, ctx: { defaultValidate: (u: string) => boolean }) => url.startsWith("lh://") || ctx.defaultValidate(url),
};

export const NoteEditor = forwardRef<NoteEditorHandle, Props>(function NoteEditor({ markdown, editable = true, onChange, resolveSrc, openLink, uploadImage }, ref) {
  const [slash, setSlash] = useState<null | { from: number; to: number; q: string; x: number; y: number }>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [mathEdit, setMathEdit] = useState<null | { pos: number; latex: string; kind: "inline" | "block"; x: number; y: number }>(null);
  const filePick = useRef<HTMLInputElement>(null);
  const slashRef = useRef(slash); slashRef.current = slash;
  const editRef = useRef<Editor | null>(null);
  const cb = useRef({ onChange, resolveSrc, openLink, uploadImage }); cb.current = { onChange, resolveSrc, openLink, uploadImage };

  const SLASH: SlashItem[] = useMemo((): SlashItem[] => [
    { id: "text", label: "Text", hint: "Plain paragraph", icon: <Pilcrow />, run: (e) => e.chain().focus().setParagraph().run() },
    { id: "h1", label: "Heading", hint: "Large section title", icon: <Heading1 />, run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
    { id: "h2", label: "Subheading", hint: "Smaller title", icon: <Heading2 />, run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run() },
    { id: "bullets", label: "Bulleted list", hint: "", icon: <List />, run: (e) => e.chain().focus().toggleBulletList().run() },
    { id: "numbers", label: "Numbered list", hint: "", icon: <ListOrdered />, run: (e) => e.chain().focus().toggleOrderedList().run() },
    { id: "math", label: "Math block", hint: "LaTeX on its own line", icon: <Sigma />, run: (e) => { e.chain().focus().insertBlockMath({ latex: "x^2" }).run(); } },
    { id: "inline", label: "Inline math", hint: "Or type $x^2$ in a sentence", icon: <Superscript />, run: (e) => e.chain().focus().insertInlineMath({ latex: "x" }).run() },
    { id: "quote", label: "Quote", hint: "", icon: <QuoteIcon />, run: (e) => e.chain().focus().toggleBlockquote().run() },
    { id: "code", label: "Code", hint: "Code block", icon: <SquareCode />, run: (e) => e.chain().focus().toggleCodeBlock().run() },
    { id: "mermaid", label: "Diagram (Mermaid)", hint: "Flowchart, sequence, class… from text", icon: <Workflow />, run: (e) => {
      e.chain().focus().insertContent({ type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: "flowchart TD\n  A[Start] --> B[Next]" }] }).run();
    } },
    { id: "pronunciation", label: "Pronunciation", hint: "A phrase to hear, with Play and Slow", icon: <Volume2 />, run: (e) => {
      e.chain().focus().insertContent({ type: "codeBlock", attrs: { language: "pronounce" }, content: [{ type: "text", text: "\nlang: " }] }).run();
      // the caret goes to the block's first line, for the phrase
      let at = -1;
      e.state.doc.descendants((n, pos) => { if (n.type.name === "codeBlock" && n.attrs.language === "pronounce" && pos < e.state.selection.from) at = pos; });
      if (at >= 0) e.commands.setTextSelection(at + 1);
    } },
    { id: "image", label: "Image", hint: "Upload a picture (or paste or drop one)", icon: <ImageIcon />, run: () => filePick.current?.click() },
    { id: "divider", label: "Divider", hint: "", icon: <Minus />, run: (e) => e.chain().focus().setHorizontalRule().run() },
  ], []);
  const items = useMemo(() => SLASH.filter((i) => !slash?.q || i.label.toLowerCase().includes(slash.q.toLowerCase())), [slash?.q, SLASH]);
  const itemsRef = useRef(items); itemsRef.current = items;
  const idxRef = useRef(slashIdx); idxRef.current = slashIdx;

  const openMath = (kind: "inline" | "block") => (node: { attrs: Record<string, any> }, pos: number) => {
    const ed = editRef.current;
    if (!ed || !ed.isEditable) return;
    const c = ed.view.coordsAtPos(pos);
    setMathEdit({ pos, latex: node.attrs.latex, kind, x: c.left, y: c.bottom });
  };

  const insertFiles = (files?: FileList | File[] | null, at?: number) => {
    const imgs = [...(files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return false;
    for (const f of imgs) {
      cb.current.uploadImage(f).then((src) => {
        const ed = editRef.current;
        if (!ed) return;
        const node = { type: "image", attrs: { src, alt: "" } };
        if (at != null) ed.chain().insertContentAt(at, node).run(); else ed.chain().focus().insertContent(node).run();
      }).catch(() => {});
    }
    return true;
  };

  const editor = useEditor({
    editable,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: linkConfig as never, codeBlock: false }),
      CodeBlockMermaid,
      DollarMath,
      Figure,
      Placeholder.configure({ placeholder: ({ node }) => (node.type.name === "paragraph" ? "Write, or type / for blocks" : "") }),
      Mathematics.configure({ inlineOptions: { onClick: openMath("inline") }, blockOptions: { onClick: openMath("block") }, katexOptions: { throwOnError: false } }),
      Markdown,
      LhContext.configure({ resolveSrc: (src) => cb.current.resolveSrc(src), openLink: (h) => cb.current.openLink(h) }),
    ],
    content: markdown,
    contentType: "markdown",
    editorProps: {
      attributes: { class: "note-prose outline-none", "data-note-editor": "" },
      handlePaste: (_view, e) => insertFiles(e.clipboardData?.files),
      handleDrop: (view, e) => {
        const files = (e as DragEvent).dataTransfer?.files;
        if (!files?.length) return false;
        const p = view.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY });
        return insertFiles(files, p?.pos);
      },
      handleClick: (view, pos, event) => {
        const a = (event.target as HTMLElement).closest("a");
        const href = a?.getAttribute("href");
        if (href && (href.startsWith("lh://") || !view.editable || event.metaKey || event.ctrlKey)) { event.preventDefault(); cb.current.openLink(href); return true; }
        void pos;
        return false;
      },
      handleKeyDown: (_view, e) => {
        const s = slashRef.current;
        if (!s) return false;
        if (e.key === "ArrowDown") { setSlashIdx((i) => Math.min(itemsRef.current.length - 1, i + 1)); return true; }
        if (e.key === "ArrowUp") { setSlashIdx((i) => Math.max(0, i - 1)); return true; }
        if (e.key === "Enter") { const it = itemsRef.current[idxRef.current]; if (it) { runSlash(it); return true; } }
        if (e.key === "Escape") { setSlash(null); return true; }
        return false;
      },
    },
    onUpdate: ({ editor }) => { cb.current.onChange(); detectSlash(editor); },
    onSelectionUpdate: ({ editor }) => detectSlash(editor),
  });
  editRef.current = editor;
  useEffect(() => { editor?.setEditable(editable); }, [editor, editable]);

  function detectSlash(ed: Editor) {
    const { $from, empty } = ed.state.selection;
    if (!empty) { setSlash(null); return; }
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
    const m = /(?:^|\s)\/(\w*)$/.exec(before);
    if (!m) { if (slashRef.current) setSlash(null); return; }
    const from = $from.pos - m[1].length - 1;
    const c = ed.view.coordsAtPos($from.pos);
    if (!slashRef.current || slashRef.current.q !== m[1]) setSlashIdx(0);
    setSlash({ from, to: $from.pos, q: m[1], x: c.left, y: c.bottom });
  }
  function runSlash(it: SlashItem) {
    const ed = editRef.current, s = slashRef.current;
    if (!ed || !s) return;
    ed.chain().focus().deleteRange({ from: s.from, to: s.to }).run();
    setSlash(null);
    it.run(ed);
  }

  useImperativeHandle(ref, () => ({
    editor,
    getMarkdown: () => editor?.getMarkdown() ?? "",
    setMarkdown: (md: string) => { editor?.commands.setContent(md, { contentType: "markdown", emitUpdate: false }); },
    insertQuote: ({ page, quote, href }) => {
      if (!editor) return;
      editor.chain().focus().insertContent([
        { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: quote + " " }, { type: "text", text: `p. ${page}`, marks: [{ type: "link", attrs: { href } }] }] }] },
        { type: "paragraph" },
      ]).run();
    },
  }), [editor]);

  return (
    <div className="relative">
      <input ref={filePick} type="file" accept="image/*" className="hidden" data-image-input onChange={(e) => { insertFiles(e.target.files); e.target.value = ""; }} />
      {editor && editable && (
        <BubbleMenu editor={editor} shouldShow={({ from, to }) => from !== to}>
          <div className="flex items-center gap-0.5 rounded-lg border border-stone-200 bg-white p-0.5 shadow-lg" id="format-bar">
            {([
              ["bold", <Bold key="b" />, () => editor.chain().focus().toggleBold().run(), "Bold (⌘B)"],
              ["italic", <Italic key="i" />, () => editor.chain().focus().toggleItalic().run(), "Italic (⌘I)"],
              ["code", <Code key="c" />, () => editor.chain().focus().toggleCode().run(), "Code (⌘E)"],
              ["heading", <Heading2 key="h" />, () => editor.chain().focus().toggleHeading({ level: 2 }).run(), "Heading"],
              ["math", <Sigma key="m" />, () => { const { from, to } = editor.state.selection; const t = editor.state.doc.textBetween(from, to); editor.chain().focus().deleteRange({ from, to }).insertInlineMath({ latex: t || "x" }).run(); }, "Make math"],
            ] as const).map(([k, icon, run, label]) => (
              <button key={k} title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={run}
                className={cn("flex size-7 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 [&_svg]:size-4", editor.isActive(k) && "bg-stone-100 text-stone-900")}>{icon}</button>
            ))}
          </div>
        </BubbleMenu>
      )}
      <EditorContent editor={editor} />
      {slash && items.length > 0 && (
        <div id="slash-menu" className="card-in fixed z-50 w-72 rounded-xl border border-stone-200 bg-white p-1 shadow-[0_12px_40px_rgba(0,0,0,0.12)]" style={{ top: Math.min(slash.y + 6, innerHeight - 380), left: Math.min(slash.x, innerWidth - 300) }}>
          <div className="max-h-80 overflow-auto">
            {items.map((it, i) => (
              <button key={it.id} data-slash={it.id} onMouseDown={(e) => { e.preventDefault(); runSlash(it); }} onMouseEnter={() => setSlashIdx(i)}
                className={cn("flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left [&_svg]:size-4 [&_svg]:text-stone-500", i === slashIdx && "bg-stone-100")}>
                <span className="flex size-8 items-center justify-center rounded-md border border-stone-200 bg-white">{it.icon}</span>
                <span className="min-w-0"><span className="block text-ui text-stone-900">{it.label}</span>{it.hint && <span className="block truncate text-meta text-stone-500">{it.hint}</span>}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {mathEdit && (
        <div id="math-edit" className="card-in fixed z-50 w-80 rounded-xl border border-stone-200 bg-white p-2.5 shadow-xl" style={{ top: mathEdit.y + 8, left: Math.min(mathEdit.x, innerWidth - 330) }}>
          <div className="mb-1 text-meta text-stone-500">LaTeX</div>
          <input autoFocus defaultValue={mathEdit.latex} data-math-input className="w-full rounded-md border border-stone-200 px-2 py-1.5 font-mono text-ui focus:border-accent-line focus:outline-none"
            onKeyDown={(e) => {
              if (e.key === "Escape") setMathEdit(null);
              if (e.key === "Enter") {
                const latex = (e.target as HTMLInputElement).value;
                if (mathEdit.kind === "inline") editor?.chain().focus().updateInlineMath({ latex, pos: mathEdit.pos }).run();
                else editor?.chain().focus().updateBlockMath({ latex, pos: mathEdit.pos }).run();
                setMathEdit(null);
              }
            }} onBlur={() => setMathEdit(null)} />
          <div className="mt-1 text-meta text-stone-500">Enter to apply</div>
        </div>
      )}
    </div>
  );
});
