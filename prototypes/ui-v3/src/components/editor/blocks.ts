import { Extension, mergeAttributes, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import Image from "@tiptap/extension-image";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { ImageView } from "./ImageView";
import { uid } from "@/lib/utils";

const BLOCKS = ["paragraph", "heading", "blockquote", "bulletList", "orderedList", "codeBlock", "image", "imageRow", "blockMath", "tutorBlock", "drawing", "horizontalRule"];

// Every top-level block gets a stable id (data-bid), so ink can be anchored to it.
export const BlockIds = Extension.create({
  name: "blockIds",
  addGlobalAttributes() {
    return [{ types: BLOCKS, attributes: { bid: { default: null, parseHTML: el => el.getAttribute("data-bid"), renderHTML: a => (a.bid ? { "data-bid": a.bid } : {}) } } }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey("blockIds"),
      appendTransaction: (_trs, _old, state) => {
        const tr = state.tr; let changed = false; const seen = new Set<string>();
        state.doc.forEach((node, pos) => {
          if (!BLOCKS.includes(node.type.name)) return;
          const bid = node.attrs.bid as string | null;
          if (!bid || seen.has(bid)) { tr.setNodeMarkup(pos, undefined, { ...node.attrs, bid: uid() }); changed = true; }
          else seen.add(bid);
        });
        return changed ? tr.setMeta("addToHistory", false) : null;
      },
    })];
  },
});

// Images: resizable, aligned (left/right wrap, centre), with a caption.
export const Figure = Image.extend({
  draggable: true,
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: 420, parseHTML: el => Number(el.getAttribute("data-width") || el.getAttribute("width") || 420), renderHTML: a => ({ "data-width": a.width }) },
      align: { default: "center", parseHTML: el => el.getAttribute("data-align") || "center", renderHTML: a => ({ "data-align": a.align }) },
      caption: { default: "", parseHTML: el => el.getAttribute("data-caption") || "", renderHTML: a => ({ "data-caption": a.caption }) },
    };
  },
  addNodeView() { return ReactNodeViewRenderer(ImageView); },
  renderMarkdown: (node: any) => `![${node.attrs.caption || node.attrs.alt || "image"}](${String(node.attrs.src).startsWith("data:") ? "image.png" : node.attrs.src})`,
}).configure({ allowBase64: true, inline: false });

// Two or more images side by side.
export const ImageRow = Node.create({
  name: "imageRow",
  group: "block",
  content: "image{2,4}",
  parseHTML() { return [{ tag: "div[data-image-row]" }]; },
  renderHTML({ HTMLAttributes }) { return ["div", mergeAttributes(HTMLAttributes, { "data-image-row": "", class: "image-row" }), 0]; },
  renderMarkdown: (node: any, h: any) => h.renderChildren(node.content ?? [], " "),
});
