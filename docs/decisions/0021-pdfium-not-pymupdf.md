# 0021: Server PDF work uses PDFium (pypdfium2), not PyMuPDF
Status: accepted · Date: 2026-12-04 · Amends: 0005

## Context
- The spec named PyMuPDF for page text, TOC and page renders. PyMuPDF and MuPDF are **AGPL-3.0** (or a paid licence). The server is reachable over the network, so AGPL would apply to the whole server; the project is MIT (0015).
- The server needs per-page text, page sizes (display space, as pdf.js reports them), the outline, and later page renders for `view_page`.

## Decision
- Use **pypdfium2** (Apache-2.0 / BSD-3-Clause) over **PDFium** (BSD-3-Clause / Apache-2.0) for all server-side PDF work.
- Page sizes come from PDFium's page size: the CropBox clipped to the MediaBox, with `/Rotate` applied. On the S2 synthetic PDF (rotated, cropped, negative-origin and odd-size pages) these equal pdf.js's viewport sizes at scale 1.
- Page text: PDFium's text for the whole page, line breaks normalized to `\n`, C0 controls stripped, trailing spaces trimmed.

## Alternatives considered
- **PyMuPDF:** best text quality and the engine S3 was tuned on, but AGPL.
- **pdfminer.six / pypdf (MIT/BSD):** pure Python, slower, weaker reading order; no rendering.
- **Poppler (`pdftotext`, GPL):** a separate binary and a GPL licence.

## Consequences
- S3's quote verification was measured on PyMuPDF text. PDFium's reading order and spacing differ slightly, so the M5 quote verifier must be re-run against PDFium text on the test books before relying on the S3 numbers.
- The S3 private-use glyph table (SICP's Libertine ligatures) still applies; PDFium extracts the same code points.

## Evidence
- pypdfium2 package metadata: `BSD-3-Clause, Apache-2.0`; PyMuPDF: `AGPL-3.0` or commercial.
- `apps/server/tests/test_sources.py` checks sizes on a rotated page.

## Re-run of S3 on PDFium text (M5, 2026-12-04)
The server verifier (`apps/server/learnhub/tutor/quotes.py`) ports S3's rules to the canonical PDFium page text. `spikes/s3-quote-verification/run_pdfium.py` re-runs both case sets on the 5 books, scored geometrically with PDFium char boxes.

| set | cases | correct | refused | scored wrong |
|---|---:|---:|---:|---:|
| `cases.jsonl` (tuning) | 305 | 299 (98.0%) | 6 | 0 |
| `cases_heldout.jsonl` | 305 | 299 (98.0%) | 4 | 2 |

Neither of the two held-out cases scored wrong is a highlight in a wrong place:
- **`mcs-short-occurrence-155`:** "king king" with `occurrence: 2`. The occurrence was counted in PyMuPDF's reading order, and PDFium orders that diagram's text differently. The model counts occurrences in the text it is shown, which is the canonical PDFium text, so this is the expected behaviour.
- **`openstax-calc1-math-297`:** a line of stacked math, highlighted at the right line and x-range. The rect uses the median line height, which leaves the exponents' centres outside it, so the 80% char-overlap score fails.

What the port needed:
- the effective CropBox comes from `FPDF_GetPageBoundingBox` (`page.get_bbox()`), because `get_cropbox()`/`get_mediabox()` ignore inherited boxes (SICP);
- `get_text_bounded` text is aligned to PDFium's char stream greedily on non-space chars;
- lines for rects are found from the geometry, because the bounded text sometimes joins two visual lines;
- neighbours on the same line are merged when math moves left.

PDFium's text also rejoins hyphenated line breaks itself. Latency: 35 ms median, 280 ms p95, including lazy geometry for each page touched. Repeated quotes on the same pages are about 1 ms.

## Revisit when
- PDFium text breaks quote verification noticeably more often than S3 measured.
