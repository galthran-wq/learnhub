import { mergeAttributes, Node } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { DrawingView } from "./DrawingView";

// Inline chip that links to a passage in a book: [p. 66](cite:66?q=...)
export const Citation = Node.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      page: { default: 1, parseHTML: el => Number(el.getAttribute("data-page")), renderHTML: a => ({ "data-page": a.page }) },
      quote: { default: "", parseHTML: el => el.getAttribute("data-q") ?? "", renderHTML: a => ({ "data-q": a.quote }) },
    };
  },
  parseHTML() { return [{ tag: "span[data-cite]" }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-cite": "", class: "cite-chip", title: node.attrs.quote }), `p. ${node.attrs.page}`];
  },
  renderText({ node }) { return `p. ${node.attrs.page}`; },
  renderMarkdown: (node: any) => `[p. ${node.attrs.page}](cite:${node.attrs.page}?q=${encodeURIComponent(node.attrs.quote ?? "")})`,
});

// A run of blocks written by the tutor; editable like anything else, subtly marked.
export const TutorBlock = Node.create({
  name: "tutorBlock",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML() { return [{ tag: "div[data-tutor]" }]; },
  renderHTML({ HTMLAttributes }) { return ["div", mergeAttributes(HTMLAttributes, { "data-tutor": "", class: "tutor-block" }), 0]; },
  renderMarkdown: (node: any, h: any) => `<!-- tutor -->\n${h.renderChildren(node.content ?? [], "\n\n")}\n<!-- /tutor -->`,
});

// A sketch area inside the note: ink on top, and freely placed text boxes, images and book snippets.
export const DrawingBlock = Node.create({
  name: "drawing",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      height: { default: 320, parseHTML: el => Number(el.getAttribute("data-height") || 320), renderHTML: a => ({ "data-height": a.height }) },
      strokes: { default: "[]", parseHTML: el => el.getAttribute("data-strokes") || "[]", renderHTML: a => ({ "data-strokes": a.strokes }) },
      elements: { default: "[]", parseHTML: el => el.getAttribute("data-elements") || "[]", renderHTML: a => ({ "data-elements": a.elements }) },
      fresh: { default: false, renderHTML: () => ({}) },
    };
  },
  parseHTML() { return [{ tag: "div[data-drawing]" }]; },
  renderHTML({ HTMLAttributes }) { return ["div", mergeAttributes(HTMLAttributes, { "data-drawing": "" })]; },
  renderMarkdown: (node: any) => {
    const n = JSON.parse(node.attrs.strokes || "[]").length, m = JSON.parse(node.attrs.elements || "[]").length;
    return `![drawing: ${n} strokes, ${m} items](drawing.png)`;
  },
  addNodeView() { return ReactNodeViewRenderer(DrawingView); },
});
