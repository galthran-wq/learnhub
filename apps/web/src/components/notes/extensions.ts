// TipTap extensions for notes: images stored as Markdown (resized/aligned via the title), a context extension
// that tells node views how to resolve relative asset paths and open lh:// links.
import { Extension } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { ImageView } from "./ImageView";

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
