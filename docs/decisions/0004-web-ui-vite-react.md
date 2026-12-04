# 0004: Web UI with Vite + React + TypeScript, not Next.js
Status: accepted · Date: 2026-12-03

## Context
The app is single-user, behind a login, and mostly one heavily interactive screen. The backend is FastAPI. distillcourse used Next.js.

## Decision
- Vite + React + TypeScript single-page app.
- pdf.js for the PC reader, CodeMirror 6 for editing, KaTeX for math, DOMPurify for SVG, React Flow for the map (Excalidraw is being evaluated instead in spike S7).

## Alternatives considered
- **Next.js:** server rendering, SEO, file routing and server actions. None of these help here, and pdf.js and canvas code have to avoid server rendering.

## Consequences
- Fast builds and a simple deployment as static files behind Caddy.

## Evidence
- Discussion on 2026-12-03 (no external research needed).

## Revisit when
- We need public, indexable pages (for example, publishing artifacts).
