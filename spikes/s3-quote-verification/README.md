# Spike S3: quote verification on real textbooks

**Question:** Can the server turn an AI-produced quote `{source, page_hint, quote, occurrence?}`
into the right passage on a real textbook page, without ever highlighting the wrong place?

**Pass criteria** ([roadmap S3](../../docs/spec/08-roadmap.md)): at least 200 AI-style cases,
at least 95% handled correctly, and **zero** wrong highlights. Refusing counts as safe;
highlighting the wrong span counts as a failure.

## Verdict: PASS

| set | cases | handled correctly | refused | wrong highlights |
|---|---:|---:|---:|---:|
| `cases.jsonl` (seed 3; tuned against) | 305 | **298 (97.7%)** | 7 | **0** |
| `cases_heldout.jsonl` (seed 11; run once after tuning) | 305 | **301 (98.7%)** | 4 | **0** |

Latency per verification is 0.14 ms median, 0.66 ms p95 and about 1 ms max, including whole-document fallback on books of about 1000 pages.

## How to run

```sh
cd spikes/s3-quote-verification
python3 -m venv .venv && .venv/bin/pip install "pymupdf==1.26.*"   # poppler-utils (pdftotext) needed for gen_cases
.venv/bin/python -I fetch_books.py                     # -> <repo>/.data/books/<name>/book.pdf, sha256-checked
.venv/bin/python -I gen_cases.py ../../.data/books cases.jsonl            # (re)generate labelled cases, seed 3
.venv/bin/python -I run.py ../../.data/books cases.jsonl --details out/details.jsonl
.venv/bin/python -I run.py ../../.data/books cases.jsonl --fuzzy          # experimental fuzzy step
.venv/bin/python -I verify.py ../../.data/books/sicp/book.pdf 100 "After all, she says … simply written"
```

The PDFs are not committed; `books.json` lists their URLs, hashes and licences.
The arXiv and OpenStax URLs can serve newer revisions. If they do, `fetch_books.py` fails the hash check.

## Files

| file | what |
|---|---|
| `extract.py` | Per-page canonical text from PyMuPDF `rawdict`, with a bbox for every char. Also builds the matching skeleton and merges rects per line. |
| `verify.py` | `verify_quote(doc, quote, page_hint, occurrence=None)`, plus the experimental `verify_quote_fuzzy`. |
| `gen_cases.py` | Case generator: 18 categories, 5 books, 2 extraction engines, geometric ground truth. |
| `run.py` | Evaluation: per-category table, totals, latency, index-build time, rect sanity, and a list of every non-correct case. |
| `cases.jsonl`, `cases_heldout.jsonl` | The generated cases. |
| `books.json`, `fetch_books.py` | Test corpus manifest and downloader. |

## Method

### Canonical text and the matching key (`extract.py`)
- **Page text.** PyMuPDF `rawdict` in reading order: chars, then lines, then blocks. Lines are joined with `\n` and blocks with a blank line. Each char keeps its bbox (PDF points, origin top-left).
- **Skeleton.** Each char goes through NFKC and casefold, and only alphanumerics are kept. Each skeleton char maps back to its raw char.
  - Whitespace, newlines, punctuation, curly and straight quotes, dashes, soft hyphens and hyphenated line breaks all vanish, so they compare equal across engines and LLM rewrites.
  - Ligatures (`ﬁ` becomes `fi`) are handled by NFKC.
- **Word-boundary flags.** A match must start at a word start and end at a word end, so `the set` never matches inside `the settings`.
  - A change of font size or baseline between spans also counts as a possible boundary. This covers footnote markers (`identity¹¹`) and sub/superscripts (`h_{t−1}`).
- **Stray page numbers.** Lines among the first or last two lines of a page that contain only digits or roman numerals are dropped.
- **Private-use glyphs.** The SICP LaTeX edition uses Linux Libertine, which maps ligatures to the Unicode private-use area. Without a fix, "The" extracts as `U+E049 e` and "After" as `A U+E039 er`. Every engine has this problem: pdftotext silently drops these glyphs ("Aer all").
  - `extract.py` decodes them with a per-font table: `Th tt ft ck ch Qu`, small caps a–z, and old-style figures 0–9. I worked out the table from the text, for example `gcd(206, 40)`, publication years and "IBM 704".
  - Glyphs it cannot decode become a noncharacter, `U+FDD0`. It acts as a word char that matches nothing, so the quote is refused rather than guessed.
- **Rects.** One rect per line in the span. The x extent is the full extent of the chars. The y extent is the median top/bottom of the chars, so one tall `√` or `∫` does not make the highlight bleed into the line above. Rotated lines use the plain union of their char boxes.

### Verification (`verify.py`): never guess
The quote is cleaned first: wrapping quotes and a leading or trailing ellipsis are removed. Then the steps run in this order:

1. **Hinted page.**
   - Every word-aligned skeleton match on the page is collected.
   - One match gives `ok`.
   - Several matches need `occurrence` (1-based, in canonical reading order). Without it the result is `ambiguous`.
   - If `occurrence` is out of range, the result is also `ambiguous`.
   - Quotes with a skeleton under 16 chars must also match a **strict key**, which keeps punctuation. This stops `x + y` matching `x − y`, and `of the` matching `of, the`.
2. **Nearby pages (hint ±3).** One page with one match gives `corrected` with `corrected_from`. Matches on several pages give `ambiguous`.
3. **Whole document.** A precomputed skeleton of the whole document, with page sentinels so a match cannot cross pages, is searched with one `str.find`. The outcome is the same as step 2.
   - Steps 2 and 3 run only for quotes that are **specific enough**: at least 20 skeleton chars and at least 4 words. A short phrase that is not on the hinted page is refused, not relocated.
4. **Ellipsis.** The quote is split on `…`, `...`, `. . .` or `[...]`.
   - Each part must be at least 8 skeleton chars and 2 words.
   - The parts must appear in order, each within 1500 skeleton chars of the previous one.
   - The highlight covers the whole passage, head to tail.
   - Search order is the same: page, then nearby, then document.
5. **Page break.**
   - The quote is split at a word boundary into a head and a tail, each at least 12 chars and 3 words.
   - The head must be unique on page p. The tail must be unique on page p+1 and start in the first half of that page, which allows running heads in between.
   - Exactly one split must qualify.
   - The result is `page = p`, plus `continued: {page, start, end, rects}`.
6. Otherwise the result is `not_found`.

`start` and `end` are offsets into that page's canonical text, which is the spec's `position`.

### Cases (`gen_cases.py`)
- **Sources.** Quotes come from two engines:
  - PyMuPDF `get_text("words")`, which is what the LLM would be shown;
  - poppler `pdftotext -bbox-layout`, a different engine that gives realistic drift in spacing, ligatures, math tokenization and line structure.
- **Ground truth is geometric.** It is the page plus the boxes of the source words, so it does not depend on verify.py's text model.
- **Scoring** (`run.py`). Units are the PyMuPDF alphanumeric chars whose centre lies inside the truth boxes (T) or the returned rects (R).
  - Correct means `|T∩R| ≥ 0.8·|T|` and `|T∩R| ≥ 0.8·|R|`, on the right page.
  - For page-break cases this must also hold on the continuation page.
  - Match-category spans are sampled only if they are unique in the book, so the truth is well defined.
  - pdftotext spans containing glyphs that pdftotext could not decode (SICP) are not sampled, because an LLM would not reproduce "Aer".
- **Expected outcomes:**
  - match: everything except the categories below;
  - `ambiguous`: short-ambiguous;
  - refuse: fabricated;
  - refuse, or the correct location: paraphrase.
- **Page-break quotes** are a match category. A refusal is safe but counts as not correct.

Categories in `cases.jsonl`:

| category | n | correct | refused | WRONG | notes |
|---|---:|---:|---:|---:|---|
| exact | 25 | 25 | 0 | 0 | verbatim PyMuPDF words |
| exact-pdftotext | 20 | 19 | 1 | 0 | pdftotext words, ligatures expanded |
| whitespace | 15 | 15 | 0 | 0 | random `\n`, double spaces, tabs |
| quotes-dashes | 15 | 15 | 0 | 0 | curly↔straight, `—`→`--`/` - `, hyphen variants |
| ligature | 15 | 15 | 0 | 0 | fi/fl/ff/ffi words |
| dehyphenated | 15 | 15 | 0 | 0 | `algo-⏎rithm` written `algorithm` |
| line-break | 15 | 15 | 0 | 0 | spans crossing line breaks |
| wrong-hint-near | 25 | 25 | 0 | 0 | hint ±1..3 |
| wrong-hint-far | 15 | 14 | 1 | 0 | hint >10 pages off |
| capital-punct | 15 | 15 | 0 | 0 | first letter capitalised, trailing punctuation dropped |
| ellipsis | 15 | 14 | 1 | 0 | `head … tail` |
| math | 20 | 20 | 0 | 0 | MCS, OpenStax calculus |
| paper | 10 | 10 | 0 | 0 | Attention paper |
| short-ambiguous | 20 | 20 | 0 | 0 | 2–3-word phrase repeated on the page, no occurrence; expect ambiguous |
| short-occurrence | 20 | 20 | 0 | 0 | same, with occurrence k |
| paraphrase | 15 | 15 | 0 | 0 | synonym swap, dropped word, reordered halves; all refused |
| fabricated | 15 | 15 | 0 | 0 | invented sentences, real runs with swapped words; all refused |
| page-break | 15 | 11 | 4 | 0 | end of page p + start of p+1 |
| **TOTAL** | **305** | **298** | **7** | **0** | **97.7%** |

### Latency
Measured on one core of the dev box.

- **Per verification:**

  | | median | p95 | max |
  |---|---|---|---|
  | `cases.jsonl` | 0.14 ms | 0.66 ms | 1.1 ms |
  | held-out set | 0.15 ms | 0.69 ms | 0.9 ms |

- **Whole-document fallback** on books of about 1000 pages: median about 0.5 ms, max under 1 ms. `not_found` runs every step, including document, ellipsis and page-break searches, and costs about 0.5 ms median.
  - It is this cheap because the skeleton of the whole document is precomputed: 1.24 M chars for MCS.
- **Index build** (once per upload, could be cached next to `pages/NNNN.txt`):

  | book | pages | build time |
  |---|---:|---:|
  | MCS | 1048 | 7.3 s |
  | OpenStax | 873 | 5.7 s |
  | SICP | 883 | 5.8 s |
  | Think Python | 244 | 1.9 s |
  | Attention | 15 | 0.3 s |

  Almost all of the time goes to `rawdict` extraction.

### Rect sanity
For every highlight from steps 1–3 and 5, I compared the text inside the returned rects (`page.get_textbox`) with the quote, as skeleton similarity:

| set | mean | rects below 0.9 |
|---|---:|---:|
| `cases.jsonl` | 0.997 | 3 of 234 |
| held-out | 0.997 | 1 of 237 |

I checked the low ones by hand. The rect is right, but `get_textbox` also picks up a few chars of an adjacent line where inline-math lines overlap vertically.

## Iteration log
0. **First extraction (SICP).**
   - Found: "After" came out as `A U+E039 er` and "The" as `U+E049 e`. These are Libertine PUA ligatures, and pdftotext simply drops them.
   - Fixed: per-font PUA decode table. Undecodable glyphs become a hole char that never matches.
1. **Run 1** (288 cases): 96.9%, 2 WRONG.
   - **`car pat` occurrence 2.** Found: the truth word boxes included `(` and `))))`. This was an evaluator artefact. Fixed: score on alphanumeric chars only.
   - **`… by √dmodel`.** Found: the tall `√` glyph stretched the line rect over the previous line. That is a real UX bug. Fixed: median-y rects.
   - **Refusals from glued markers.** Found: `identity¹¹` and `h_{t−1}`. Fixed: a size or baseline change between spans counts as a word boundary.
   - **Ellipsis tail too short.** Found: `for all x in` fell under the part-length minimum. Fixed: part minimum lowered from 10 to 8.
   - **Page-break cases built from running footers.** Found: generator bug. Fixed: footers filtered out of the generator.
2. **Run 2** (302 cases): 97.0%, 1 WRONG.
   - **Rotated figure labels** (Attention, p. 15). Found: median-y rects collapse on vertical lines. Fixed: union rects for non-horizontal lines.
   - **MCS math refusals.** Found: MCS fonts emit control chars (`\x00 \x01 \x8d`) for operators. My hole marker was `\x01`, so they collided. Fixed: hole moved to `U+FDD0`, and the strict key ignores `C*` chars.
   - **Generator page-break cases from index pages and figure labels.** Fixed: generator restricted to prose lines.
3. **Run 3** (305 cases): 97.7%, 0 WRONG, so PASS. Then I generated the held-out set (seed 11) and ran it once with no further changes: 98.7%, 0 WRONG.
4. **Fuzzy step** (`--fuzzy`, OFF by default).
   - How it works: it runs only after `not_found`, on the hinted page only, and needs quotes of at least 8 words. It searches windows of n±2 words for a skeleton `SequenceMatcher` ratio of at least 0.85, and the result must beat any non-overlapping rival by at least 0.10.
   - Results:

     | set | correct | WRONG | fuzzy accepted | p95 latency | max latency |
     |---|---:|---:|---|---:|---:|
     | main | 299/305 | 0 | 11 cases (10 paraphrases, which were already scored as safe refusals) | 9 ms | 39 ms |
     | held-out | 301/305 | 0 | 9 cases (all paraphrases) | – | – |

   - **Kept off for highlights**, for three reasons:
     - It adds almost nothing to the score.
     - Its accepted span is by construction text the AI did *not* quote. For a misquote such as "the derivative is one" where the book says "zero", highlighting the source passage endorses the misquote.
     - The set has no near-duplicate-passage cases to prove it safe.
   - Better use: return the closest passage as a **suggestion**, so the AI can re-quote exactly (see recommendations).

## Failure analysis
Remaining refusals across both sets: 11 of 610 cases. None of them are wrong highlights.

- **Page break (6).**
  - Most are generator artefacts, not verifier misses: the "continuation" was not really continuous text. Examples are figure or code text at the top of the next page, a word hyphenated across the page break, a two-column index page, and an exercise layout.
  - The verifier refuses because the two halves are not adjacent in reading order. That is the safe answer.
- **Math tokenization drift (3).**
  - **`D xH 0 .x/ … C 3`.** pdftotext splits `32x3` into `3 2 x 3`, so the quote ends mid-word in PyMuPDF's text.
  - **`P T T T …`.** A truth table that is too generic to relocate with a far-off hint. It is short and not specific, which is the intended refusal.
  - **`(depth d+1) R U …`.** A diagram.
  - Both engines emit the same broken font encoding (`D` for `=`, `C` for `+`, `.x/` for `(x)`). Matching still works because the LLM sees, and copies, the same broken text.
- **Ellipsis on garbled math (2).** One part was too short to anchor safely, and one head/tail pair occurred twice on the page, so the result was `ambiguous`.
- **Subscript drift (1, fixed by fuzzy).** `offset k, P` is from pdftotext, where PyMuPDF has the word `PE`.

## Limitations
- **Scanned PDFs** have no text layer; they need OCR, which is out of scope for v1, and are untested.
- **Broken font encodings.**
  - MCS maps `=`→`D` and `+`→`C`. Matching works because quotes come from the same broken text, but the text the LLM sees is garbage for math. If the LLM "repairs" `D` to `=`, short math quotes are refused.
  - The Libertine PUA table is hand-made. Production should derive it from glyph names in the embedded font (`T_h`, `f_t`; fontTools) or fall back to OCR of the glyph.
- **Reading order is PyMuPDF's.**
  - Quotes that cross blocks in a different order, such as sidebars, captions or multi-column layouts read by another engine, are refused.
  - The Attention paper on arXiv is **single-column**, so "two-column" was only lightly exercised. OpenStax sidebars and MCS boxes were covered, and no real two-column body text was.
- **Synthetic quotes.** The cases imitate LLM output; they are not real LLM transcripts. Real models may paraphrase more, and may give printed page labels instead of physical page numbers. The far-hint cases cover the second; the whole-document step finds them.
- **No-boundary matches.** Skeleton matching ignores all punctuation for quotes of 16 or more chars. Two passages that differ only in punctuation or spacing would match each other, but then both match and the result is `ambiguous`, so this is not a wrong-highlight risk.
- **Specificity rule.** Off-page relocation needs at least 20 chars and 4 words. Short quotes with a wrong hint are refused even when they are unique in the book.
- **Memory.** Every page holds per-char Python boxes; about 1–2 M chars per big book, which is fine for a spike. Production should store the canonical text and compute rects for a single page on demand.

## Recommendations for decision 0005 and spec 02
1. **Define the skeleton as the canonical normalization.**
   - Beyond NFKC, casefold and whitespace, *drop* punctuation entirely, which makes quote/dash unification unnecessary.
   - Require **word-boundary alignment** at both ends of a match.
   - Add a **strict key** (punctuation kept) for short quotes (under 16 skeleton chars).
   - Readers should implement the same skeleton, which is about 30 lines.
2. **Make the tool contract explicit.** Spell out this return shape, already returned by `verify_quote`:

   ```
   {status: ok|corrected|ambiguous|not_found, page, occurrence, start, end, rects,
    corrected_from?, continued?, reason}
   ```

   - Also return `candidates: [{page, count}]` on `ambiguous`, so the AI can retry with `occurrence` or a longer quote.
   - Optionally return a fuzzy `suggestion` (closest passage text) on `not_found`. Never highlight it.
3. **Define `occurrence`** as 1-based, counted in the canonical reading order of the page's canonical text, and used only on the hinted page. If it is out of range, the result is `ambiguous`, not a guess.
4. **Add a specificity rule** to 0005 step 3, "search the whole document": relocate only quotes of at least 20 chars and 4 words. Shorter quotes not on the hinted page are refused.
5. **Clarify `page` in anchors.** It is the 1-based **physical** page index, not the printed label. Tell the model this in the tool description, because a model citing the printed label lands pages off (8 pages in MCS: printed p. 730 is physical page 738). The whole-document step rescues these cases, but only for specific-enough quotes.
6. **Page-crossing quotes.** Either:
   - add an optional `continued: {page, position, rects}` to the anchor (this spike's behaviour), or
   - require the AI to quote within one page and refuse otherwise.

   I recommend `continued`: it is cheap and was correct in every resolved case.
7. **Ellipsis.** Allow `head … tail` quotes explicitly in the tool description, with each part at least about 2 words. The anchor then stores the full passage span, not the elided quote: `exact` becomes the canonical passage text.
8. **Add PUA/ligature decoding to "Expect edge cases".** It is a real issue in a flagship book (SICP), and it hits every engine, including the readers' PDFKit and pdf.js text layers. The server's decoded `rects` are therefore *more* reliable than reader-side re-resolution for such fonts. Readers should fall back to `rects` when their own text search fails.
9. **Compute rects with median line height**, union for rotated lines. Without this, a tall glyph makes the highlight bleed into neighbouring lines.
10. **Cache the index.** Persisting the skeleton next to `pages/NNNN.txt` makes whole-document verification sub-millisecond and avoids 5–7 s of extraction per 1000-page book per process.
