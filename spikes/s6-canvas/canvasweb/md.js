// Minimal Markdown for canvas text boxes (spike S6): paragraphs, "- " lists, **bold**, *italic*,
// `code`, $inline math$ and $$display math$$ (KaTeX). The product would share markdown-it + a KaTeX
// plugin with flow pages; this is just enough to compare iPad and PC rendering.
"use strict";

(function () {
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function tex(src, display) {
    if (!window.katex) return `<code>${esc(src)}</code>`;
    try {
      return window.katex.renderToString(src, { displayMode: display, throwOnError: false, output: "html" });
    } catch (e) {
      return `<code>${esc(src)}</code>`;
    }
  }

  function inline(s) {
    // Pull math and code out first so * and _ inside them are left alone.
    const slots = [];
    const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
    s = s.replace(/\$\$([^$]+)\$\$/g, (_, m) => keep(tex(m, true)));
    s = s.replace(/\$([^$\n]+)\$/g, (_, m) => keep(tex(m, false)));
    s = s.replace(/`([^`]+)`/g, (_, m) => keep(`<code>${esc(m)}</code>`));
    s = esc(s);
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]);
  }

  function render(md) {
    const blocks = String(md || "").replace(/\r\n/g, "\n").split(/\n{2,}/);
    return blocks.map((b) => {
      const lines = b.split("\n");
      if (lines.every((l) => /^\s*[-*] /.test(l))) {
        return "<ul>" + lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ""))}</li>`).join("") + "</ul>";
      }
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    }).join("");
  }

  window.lhMarkdown = { render };
})();
