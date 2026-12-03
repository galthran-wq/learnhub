# 0017: An artifact is a document of pages; pages are "flow" or "canvas"
Status: proposed · Date: 2026-12-03

## Context
Review comments (2026-12-03):
- An artifact should be a page, or a set of pages, mixing text, math, figures, SVG, images and ink.
- The user wants to place images **anywhere** on a page, which Markdown can't do.

There are two kinds of content:
- **Flow:** text that wraps and reflows, which is what the AI writes best.
- **Free layout:** things placed at positions, which is how you write on an iPad, as in Goodnotes.

Ink over reflowing text drifts out of place when the text reflows, so the two kinds don't mix safely on one page.

## Decision (proposed)
An artifact is a folder `artifacts/<slug>/` with an ordered list of pages. Each page is one of two kinds:
- **Flow page** (`NN.md`): Markdown with math, code, embedded SVG and images, and citation links. The AI writes these.
- **Canvas page** (`NN.canvas.json`, plus `NN.pkdrawing` and `NN.ink.png`):
  - a fixed-size page with positioned elements: text boxes (Markdown, math), images, SVG figures, PDF snippets copied from a source (with their anchor);
  - one PencilKit ink layer on top.
  - You lay these out freely on iPad, and the AI can add elements at positions.

`artifact.yaml` holds the title, the page order and the anchors the artifact is attached to.

## Alternatives considered
- **Markdown only:** no free placement and no stable surface for ink.
- **Canvas only:** the AI is bad at laying out long explanations with coordinates.
- **One mixed format** (Notion-like blocks with drawing blocks): ink still can't sit over text.

## Consequences
- Two page editors: Markdown (web) and canvas (native on iPad, view and maybe simple editing on PC).
- The canvas page format needs a spike (see [spec/08](../spec/08-roadmap.md)).

## Evidence
- Review comments 9 and 17.
- [ipad-platform-and-ink](../research/2026-12-03-ipad-platform-and-ink.md) (ink cannot follow reflowing text).

## Revisit when
- The spike shows canvas pages are too costly. Fallback: flow pages plus separate ink-only pages.
