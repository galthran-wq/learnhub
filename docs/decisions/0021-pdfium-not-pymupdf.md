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

## Revisit when
- PDFium text breaks quote verification noticeably more often than S3 measured.
