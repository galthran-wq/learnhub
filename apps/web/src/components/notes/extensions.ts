// TipTap extensions for notes: images stored as Markdown (resized/aligned via the title), a context extension
// that tells node views how to resolve relative asset paths and open lh:// links.
import { Extension, InputRule } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Image from "@tiptap/extension-image";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { ImageView } from "./ImageView";
import { MermaidView } from "./MermaidView";
import { PronounceView } from "./PronounceView";

export interface LhStorage { resolveSrc: (src: string) => string; openLink: (href: string) => void }

export const LhContext = Extension.create<LhStorage, LhStorage>({
  name: "lh",
  addOptions() { return { resolveSrc: (s: string) => s, openLink: () => {} }; },
  addStorage() { return { resolveSrc: this.options.resolveSrc, openLink: this.options.openLink }; },
});

const parseTitle = (t: string | null | undefined) => {
  const out: { width?: number; align?: string } = {};
  for (const part of (t ?? "").split(/\s+/)) {
    const [k, v] = part.split("=");
    if (k === "width" && Number(v) > 0) out.width = Math.round(Number(v));
    if (k === "align" && ["left", "right", "center"].includes(v)) out.align = v;
  }
  return out;
};

/** `$x^2$` typed in a sentence becomes inline math as the next space or punctuation is typed (the file stores
 *  inline math as $…$; TipTap's own rule wants $$…$$). Pandoc's rule keeps prices as text: no space just inside
 *  the dollars, and the closing $ is followed by a space or punctuation, not a digit. */
export const DollarMath = Extension.create({
  name: "dollarMath",
  addInputRules() {
    const type = this.editor.schema.nodes.inlineMath;
    if (!type) return [];
    return [new InputRule({
      find: /(^|[^$\\\w])\$([^\s$](?:[^$\n]*?[^\s$])?)\$([\s.,;:!?)])$/,
      handler: ({ state, range, match }) => {
        const from = range.from + match[1].length;
        state.tr.replaceWith(from, range.to, type.create({ latex: match[2] })).insertText(match[3]);
      },
    })];
  },
});

/** Code blocks; a ```mermaid block renders as a diagram (MermaidView), a ```pronounce block as a pronunciation
 *  player (PronounceView), other languages stay plain <pre><code>. */
const VIEWS = { mermaid: MermaidView, pronounce: PronounceView } as const;
const special = (l: unknown): l is keyof typeof VIEWS => typeof l === "string" && l in VIEWS;
export const CodeBlockMermaid = CodeBlock.extend({
  addNodeView() {
    const views = Object.fromEntries(Object.entries(VIEWS).map(([lang, view]) => [lang, ReactNodeViewRenderer(view, {
      update: ({ newNode, updateProps }) => {
        if (newNode.attrs.language !== lang) return false; // another kind of block: new view
        updateProps();
        return true;
      },
    })]));
    return (props) => {
      if (special(props.node.attrs.language)) return views[props.node.attrs.language](props);
      const dom = document.createElement("pre");
      const code = document.createElement("code");
      const lang = (l: unknown) => { code.className = l ? `language-${l}` : ""; };
      lang(props.node.attrs.language);
      dom.append(code);
      return {
        dom, contentDOM: code,
        update: (n) => {
          if (n.type !== props.node.type || special(n.attrs.language)) return false;
          lang(n.attrs.language);
          return true;
        },
      };
    };
  },
});

/** Images: Markdown `![caption](src "width=420 align=left")`; resizable, aligned, with a caption. */
export const Figure = Image.extend({
  draggable: true,
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: null, parseHTML: (el) => Number(el.getAttribute("data-width")) || null, renderHTML: (a) => (a.width ? { "data-width": a.width } : {}) },
      align: { default: "center", parseHTML: (el) => el.getAttribute("data-align") || "center", renderHTML: (a) => ({ "data-align": a.align }) },
    };
  },
  addNodeView() { return ReactNodeViewRenderer(ImageView); },
  parseMarkdown: (token: any, helpers: any) => {
    const t = parseTitle(token.title);
    return helpers.createNode("image", { src: token.href, alt: token.text || "", title: null, width: t.width ?? null, align: t.align ?? "center" });
  },
  renderMarkdown: (node: any) => {
    const a = node.attrs ?? {};
    const parts = [a.width ? `width=${Math.round(a.width)}` : "", a.align && a.align !== "center" ? `align=${a.align}` : ""].filter(Boolean).join(" ");
    const alt = String(a.alt ?? "").replace(/[[\]\n]/g, " ");
    return parts ? `![${alt}](${a.src} "${parts}")` : `![${alt}](${a.src})`;
  },
}).configure({ inline: false, allowBase64: false });
