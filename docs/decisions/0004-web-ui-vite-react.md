# 0004: Web UI with Vite + React + TypeScript, not Next.js
Status: accepted · Date: 2026-12-03

## Context
The app is single-user, behind a login, and mostly one heavily interactive screen. The backend is FastAPI. distillcourse used Next.js.

## Decision
- Vite + React + TypeScript single-page app.
- pdf.js for the PC reader, CodeMirror 6 for editing, KaTeX for math, DOMPurify for SVG, React Flow for the map (Excalidraw is being evaluated instead in spike S7).

## Spike results (2026-12-04)
**S7 (web reader + map): PASS** ([results](../../apps/web/S7-RESULTS.md)). Proposed amendment, pending discussion with the user:
- **Map: Excalidraw** (MIT npm package, no fork) instead of React Flow, with our own save normalizer (one element per line, volatile fields dropped: a node move is a 2-line diff), link badges, one-finger pan in pen mode, and math as MathJax SVG images with the TeX kept in element data.
- **PC highlights from pdf.js glyph geometry:** 175/177 S2 quotes within 1 pt in Chromium and WebKit.
- Page sizes come from `source.json` (`sizes`), so long books don't stall WebKit; page bitmaps capped at 8 Mpx.

## Alternatives considered
- **Next.js:** server rendering, SEO, file routing and server actions. None of these help here, and pdf.js and canvas code have to avoid server rendering.

## Consequences
- Fast builds and a simple deployment as static files behind Caddy.

## Evidence
- Discussion on 2026-12-03 (no external research needed).

## Revisit when
- We need public, indexable pages (for example, publishing artifacts).
