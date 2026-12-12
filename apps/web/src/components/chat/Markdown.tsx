// The tutor's Markdown, rendered safely: raw HTML is escaped, only lh:// and http(s) links are kept, math
// ($…$, $$…$$) goes through KaTeX, and lh://source links become page chips that open and highlight the passage.
// A ```pronounce block becomes a pronunciation player (PronounceCard, mounted into the rendered HTML).
import { notebookTitleFromPath } from "@/lib/nbpath";
import { pageLabel } from "@/lib/labels";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Marked, type Tokens } from "marked";
import katex from "katex";
import "katex/dist/katex.min.css";
import { parseLh } from "@/lib/lhlink";
import { mapTitleFromPath } from "@/lib/maps";
import { installCopy, parseBlock } from "@/lib/pronounce";
import { PronounceCard } from "../Pronounce";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tex = (s: string, display: boolean) => { try { return katex.renderToString(s, { displayMode: display, throwOnError: false }); } catch { return esc(s); } };

const CHIP_MAX = 60;

const md = new Marked({
  gfm: true,
  breaks: false,
  extensions: [
    {
      name: "blockMath", level: "block",
      start: (src: string) => src.indexOf("$$"),
      tokenizer(src: string) { const m = /^\$\$([\s\S]+?)\$\$/.exec(src); if (m) return { type: "blockMath", raw: m[0], text: m[1].trim() }; return undefined; },
      renderer: (t: Tokens.Generic) => `<div class="my-2 overflow-x-auto">${tex(t.text, true)}</div>`,
    },
    {
      name: "inlineMath", level: "inline",
      start: (src: string) => src.indexOf("$"),
      tokenizer(src: string) { const m = /^\$([^$\n]+?)\$(?!\d)/.exec(src); if (m) return { type: "inlineMath", raw: m[0], text: m[1] }; return undefined; },
      renderer: (t: Tokens.Generic) => tex(t.text, false),
    },
  ],
  renderer: {
    code(t: Tokens.Code) {
      if ((t.lang ?? "").trim() !== "pronounce") return false;
      return `<div class="lh-pronounce" data-pronounce-src="${esc(t.text)}"></div>`;
    },
    html: (t: Tokens.HTML | Tokens.Tag) => esc(t.text),
    link(t: Tokens.Link) {
      const inner = this.parser.parseInline(t.tokens);
      const target = parseLh(t.href);
      if (target) {
        const plain = t.text.trim();
        // long link texts are clamped (the full text is in the tooltip); chips wrap like words
        const long = plain.length > CHIP_MAX ? esc(plain.slice(0, CHIP_MAX - 1).trimEnd() + "…") : null;
        const label = target.kind === "source" ? (/^p\.?\s*\d+$/i.test(plain) || !plain ? `p. ${pageLabel(target.source, target.page)}` : long ?? inner) : long ?? (inner || (target.kind === "map" ? mapTitleFromPath(target.path) : target.kind === "notebook" ? notebookTitleFromPath(target.path) : "note"));
        const title = [long ? plain : "", target.kind === "source" ? target.quote ?? "" : ""].filter(Boolean).join(" — ");
        return `<a class="lh-chip" data-lh="${esc(t.href)}" href="${esc(t.href)}" title="${esc(title)}">${label}</a>`;
      }
      if (/^https?:\/\//i.test(t.href)) return `<a href="${esc(t.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      return inner;
    },
    image: (t: Tokens.Image) => esc(t.text || ""),
  },
});

export const Markdown = memo(function Markdown({ text, onLink, className }: { text: string; onLink: (href: string) => void; className?: string }) {
  const html = useMemo(() => md.parse(text ?? "", { async: false }) as string, [text]);
  const box = useRef<HTMLDivElement>(null);
  // the players go into their placeholders once the HTML is in (and again whenever it changes)
  const [slots, setSlots] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const found = [...(box.current?.querySelectorAll<HTMLElement>("[data-pronounce-src]") ?? [])];
    setSlots((old) => (old.length === 0 && found.length === 0 ? old : found));
    if (found.length) installCopy();
  }, [html]);
  return (
    <>
      <div ref={box} className={className} dangerouslySetInnerHTML={{ __html: html }}
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest("a[data-lh]");
          if (a) { e.preventDefault(); onLink(a.getAttribute("data-lh")!); }
        }} />
      {slots.map((el, i) => createPortal(<PronounceCard block={parseBlock(el.getAttribute("data-pronounce-src") ?? "")} />, el, `${i}:${el.getAttribute("data-pronounce-src")}`))}
    </>
  );
});
