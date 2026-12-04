# 0005: Anchors are quotes, verified by the server
Status: accepted, amended by [0021](0021-pdfium-not-pymupdf.md) (PDFium instead of PyMuPDF) · Date: 2026-12-03

## Context
- The AI must highlight and point at passages.
- LLMs are bad at producing coordinates.
- There are two readers (PDFKit and pdf.js) whose text extraction differs on ligatures, hyphens and spaces.
- Readwise, Acrobat, llm-for-zotero and DeepTutor all anchor by exact text.

## Decision
An anchor is `{source, page, quote{exact, prefix, suffix}, position?, rects?}`, following W3C Web Annotation selectors.
- The canonical text is the server's per-page PyMuPDF extraction, normalized: NFKC, whitespace collapsed, soft hyphens removed, hyphenated line breaks rejoined, margin line numbers dropped.
- **The server verifies every AI quote**, modelled on DeepTutor's `verify_quote`; our own implementation:
  1. exact match on the stated page;
  2. normalized match;
  3. search the whole document, returning `corrected_from`.
  - If the quote is ambiguous, the AI must give `occurrence`. If it isn't found, the highlight is refused.
  - `navigate` with an unverified quote still goes to the page, without highlighting.
- Each reader turns the quote into on-screen rectangles with its own text engine. `rects` (in PDF points) is a cached fallback.
- Artifacts cite passages with markdown links, so anchors also live inside plain files.

## Alternatives considered
- **Coordinates as the primary anchor:** breaks across engines, and models can't produce them.
- **Whole-document character offsets:** fragile.
- **Fuzzy-only matching (Hypothesis):** can attach to a lookalike passage elsewhere.

## Consequences
- The normalization code is shared logic. Write it once on the server; each reader needs only a simpler resolver.
- Expect edge cases: two-column layouts, scanned PDFs (these need OCR, out of scope for v1).

## Evidence
- [prior-art-deeptutor-learnharness](../research/2026-12-03-prior-art-deeptutor-learnharness.md)
- [prior-art-reader-agent-tools](../research/2026-12-03-prior-art-reader-agent-tools.md)
- [ipad-platform-and-ink §Anchoring](../research/2026-12-03-ipad-platform-and-ink.md)

## Spike results (2026-12-03)
**S3 (quote verification): PASS.**
- Tuning set: 97.7% correct. Held-out set: 98.7%. **0 wrong highlights** over 610 cases on 5 books.
- About 0.14 ms per verification.
- Details: [spikes/s3-quote-verification](../../spikes/s3-quote-verification/README.md).

**S2 (PDFKit vs pdf.js): PASS with conditions.**
- Page boxes match on 53/53 pages.
- Highlight x-edges agree within 1 pt on 96.6% of quotes, within 2 pt on 99.4%.
- PDFKit's text order differs on about 2% of quotes, and it drops spaces on some books.
- Details: [spikes/s2-pdf-parity](../../spikes/s2-pdf-parity/README.md).

**S4 (highlights in the iPad shell): PASS.**
- A Swift port of the S3 normalizer over `page.string`, then `page.selection(for: NSRange)`, put 5/5 test quotes at the expected x-edges (0.00 pt off), including a line break, ligatures and case/punctuation variants.
- `prefix`/`suffix` only break ties between matches. A repeated quote without them returns `ambiguous`; a made-up one returns `not_found`.
- Details: [apps/ipad/S4-RESULTS.md](../../apps/ipad/S4-RESULTS.md).

**Refinements adopted from these results:**
- **Normalization (all engines):**
  - NFKC, then keep only letters and digits, lowercased;
  - strip C0 control characters;
  - matches must start and end on word boundaries; a change in font size or baseline also counts as a boundary;
  - quotes shorter than 16 chars must also match punctuation;
  - a space-insensitive fallback level.
- **`page` is the 1-based physical page index,** not the printed label. The AI is told this.
- **Search order:** hinted page → ±3 pages → whole document. Only quotes of at least 20 chars and 4 words are moved off the hinted page.
- **`occurrence`** is 1-based, in reading order, on the hinted page.
- **Quotes may contain `…`:** head and tail are matched in order, and the anchor stores the full passage.
- **Quotes crossing a page break** get an optional `continued: {page, position, rects}`.
- **`rects`** are stored in *display page space* (CropBox-relative, rotation applied, top-left origin, points), one rect per visual line, computed with the median line height. They are **the fallback whenever a reader's own text search fails** (different text order, private-use glyphs).
- **Highlight height is engine-specific** (PDFKit line boxes are taller). Only the x-edges and the line are contractual.
- **Tool result shape:** `{status: ok|corrected|ambiguous|not_found, page, occurrence, start, end, rects, corrected_from?, continued?, candidates? (ambiguous), suggestion? (not_found; never highlighted), reason}`.
- **Known edge case:** fonts that map glyphs to private-use code points (seen in SICP). The server decodes the known cases; readers fall back to `rects`.
- **Untested:** scanned PDFs, real two-column body text, vertical CJK text, `/UserUnit`.

## Revisit when
- Quote resolution fails often on real textbooks; measure this in Phase 2 tests.
