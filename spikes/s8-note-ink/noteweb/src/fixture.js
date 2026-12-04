// S8 test note: original text, long enough to scroll (about 3000 pt at the 720 pt column).
// Every section starts a paragraph with a teal marker span (`data-m`, the "M" mark): its DOM rect is
// reported over the bridge, and the iPad tests draw ink under each marker and look for both in screenshots.

const words = ("the column keeps a fixed width so that a point in the note means the same place on every " +
  "screen ink drawn next to a line stays next to it when the view scrolls or zooms the text is laid out " +
  "with a bundled font and an integer line height so both browsers wrap it the same way a lasso moves " +
  "strokes the pencil writes and a finger edits text").split(" ");

function sentence(seed, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(words[(seed * 7 + i * 3) % words.length]);
  const s = out.join(" ");
  return s[0].toUpperCase() + s.slice(1) + ".";
}

function para(seed, sentences, marker) {
  const text = [];
  for (let i = 0; i < sentences; i++) text.push(sentence(seed + i, 9 + ((seed + i) % 6)));
  const content = [];
  if (marker) {
    content.push({ type: "text", text: "MMM", marks: [{ type: "marker", attrs: { id: marker } }] });
    content.push({ type: "text", text: " " });
  }
  content.push({ type: "text", text: text.join(" ") });
  return { type: "paragraph", content };
}

export function fixtureNote() {
  const content = [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "S8 note: ink over a block document" }] },
    para(1, 3),
  ];
  for (let s = 1; s <= 12; s++) {
    const id = "M" + String(s).padStart(2, "0");
    content.push({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: `Section ${s}` }] });
    content.push(para(s * 5, 3, id));
    if (s % 3 === 0) {
      content.push({
        type: "bulletList",
        content: [1, 2, 3].map((k) => ({ type: "listItem", content: [para(s * 11 + k, 1)] })),
      });
    } else if (s % 4 === 1) {
      content.push({ type: "codeBlock", content: [{ type: "text", text: `def place(y):\n    return y * zoom - offset  # section ${s}` }] });
    }
    content.push(para(s * 13, 2));
  }
  return { type: "doc", content };
}

export function insertedParagraphs(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(para(100 + i, 1));
  return out;
}
