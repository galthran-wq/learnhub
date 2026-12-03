# 0005: Anchors are quotes, verified by the server
Status: accepted · Date: 2026-12-03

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

## Revisit when
- Quote resolution fails often on real textbooks; measure this in Phase 2 tests.
