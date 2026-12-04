// One-shot: builds tests/fixtures/s2-expected.json from the S2 outputs.
//   node scripts/make-s2-expected.mjs <s2 pdfjs results.json> <s2 pdfkit results.json>
// pdfjs results: spikes/s2-pdf-parity/out/pdfjs/results.json (node extract.mjs, pdf.js 6.5.438)
// pdfkit results: artifact `s2-pdfkit` of run 47164520649 (macOS 15, PDFKit)
// Only derived numbers are kept (quotes are short excerpts used as test inputs; no page text).
import fs from "node:fs";

const [pdfjsPath, pdfkitPath] = process.argv.slice(2);
const samples = JSON.parse(fs.readFileSync(new URL("../../../spikes/s2-pdf-parity/samples.json", import.meta.url)));
const pj = JSON.parse(fs.readFileSync(pdfjsPath, "utf8"));
const pk = JSON.parse(fs.readFileSync(pdfkitPath, "utf8"));
const key = (p) => `${p.book}:${p.page}`;
const pjPages = new Map(pj.pages.map((p) => [key(p), p]));
const pkPages = new Map(pk.pages.map((p) => [key(p), p]));

const out = { note: "S2 expected highlight rects in display page space (pt). page = 1-based physical page.", pdfjs: pj.version, quotes: [] };
for (const sp of samples.pages) {
  const a = pjPages.get(key(sp)), b = pkPages.get(key(sp));
  for (const q of sp.quotes) {
    const qa = a?.quotes.find((x) => x.id === q.id);
    const qb = b?.quotes.find((x) => x.id === q.id);
    out.quotes.push({
      id: q.id, book: sp.book, page: sp.page + 1, cat: q.cat, exact: q.exact,
      display_size: a?.display_size,
      pdfjs: qa?.found ? qa.rects : null,
      pdfkit: qb?.found ? qb.rects : null,
    });
  }
}
fs.writeFileSync(new URL("../tests/fixtures/s2-expected.json", import.meta.url), JSON.stringify(out, null, 0).replace(/\},\{"id"/g, '},\n{"id"') + "\n");
console.log(out.quotes.length, "quotes");
