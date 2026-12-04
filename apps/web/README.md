# apps/web: web reader + map (spike S7)

A Vite + React + TypeScript single-page app with:
- a continuous-scroll, virtualized **pdf.js reader**: zoom 1x–4x, a text layer for selection, highlights from pdf.js glyph geometry, iPad ink PNG overlay, and a back stack;
- an **Excalidraw map**: links to passages, artifacts and submaps, AI-added nodes, and math;
- a `{id, type, payload}` **message function** (`window.lh.send`) that stands in for the server WebSocket / native bridge.

Throwaway spike quality. Results: [S7-RESULTS.md](S7-RESULTS.md).

## Run

```sh
cd apps/web
npm ci
npx playwright install chromium webkit      # once; on Linux add --with-deps (needs sudo)
node scripts/make-fixtures.mjs --books ../../.data/books   # builds .workspace/ (gitignored)
npm run dev                                 # http://127.0.0.1:5174
```

- `node scripts/make-fixtures.mjs` builds the fake workspace in `apps/web/.workspace/`:
  - sources: the S2 synthetic PDF (committed in `spikes/s2-pdf-parity/synthetic/`) and a generated 320-page book (`apps/ipad/scripts/make_long_book_pdf.py`, needs `python3`);
  - any of the S2/S3 test books found under `--books <dir>/<name>/book.pdf`. They are never committed. CI downloads them (see `.github/workflows/web.yml`), and `spikes/s3-quote-verification/fetch_books.py` fetches them locally;
  - generated ink (`ink/<source>/NNNN.ink.png` + `.ink.json`) with red marker dots at known page points;
  - maps `overview`, `ch01` (a submap), `big` (150 nodes) and `empty`, written as skeletons. The app converts each one to Excalidraw elements the first time it opens it.
- `LH_WORKSPACE=/path` points the dev server at another folder.
- URL parameters: `?view=split|reader|map`, `&source=<id>`, `&map=<name>`.

Dev server endpoints (`server/workspace.ts`):
- `GET/PUT/POST /ws/<path>` read, write or append workspace files;
- `GET /ws-list/<dir>` list a directory;
- `/pdfjs/*` serves pdf.js fonts and cmaps from `node_modules`;
- `/excalidraw-assets/*` self-hosts the Excalidraw fonts, so there is no CDN.

## Message function

```js
await lh.send({ id: "1", type: "navigate", payload: { source: "synthetic", page: 12, quote: { exact: "carefully hyphenated paragraph" } } })
// -> { id: "1", ok: true, result: { status: "ok", page: 12, rects: [[x0, y0, x1, y1], …] } }
```

| type | payload | result |
|---|---|---|
| `navigate` | `{source?, page?, quote?, annotation?, occurrence?}` | `{status, page, rects}`. It pushes onto the back stack. An unverified quote still goes to the page, with no highlight. |
| `highlight` | `{source?, page, quote, color?, occurrence?}` | `{status: ok\|corrected\|ambiguous\|not_found, page, start, end, rects, annotation}`. It appends to `annotations/<source>.jsonl`. |
| `back` | `{}` | `{status, source, page}` |
| `view_state` | `{}` | `{source, page, zoom, visible_pages, selection, back_depth}` |
| `map_add` | `{label?, tex?, as?: "embed", near?, links?, edge_from?, edge_label?}` | `{id, x, y, width, height}` |
| `map_open` / `map_back` / `map_state` / `map_open_link` | | map navigation |

The app emits events with an empty `id` to `lh.events`: `pageChanged`, `selectionChanged`, `highlightAdded`, `mapLinkOpened` and `mapSaved`.

## Tests

```sh
npx playwright test --project=chromium      # reader + map + smoke
npx playwright test --project=webkit        # same in desktop WebKit
npx playwright test --project=webkit-ipad   # touch/pen tests at iPad size (tests/touch.spec.ts)
npm run build && node scripts/bundle-report.mjs && node scripts/measure-load.mjs
```

- Numbers go to `out/*.json` and screenshots to `out/screens/`. CI uploads both as artifacts.
- `LH_BOOKS=<dir>` makes the rect test use the real books as well as the synthetic pages.
- On a Linux machine without the WebKit system libraries, run the WebKit projects in the Playwright image:
  ```sh
  REPO=$(cd ../.. && pwd); docker run --rm --ipc=host -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$REPO:$REPO" -w "$PWD" \
    mcr.microsoft.com/playwright:v1.65.2-noble npx playwright test --project=webkit-ipad
  ```
- Behind an HTTP proxy, set `NO_PROXY=127.0.0.1,localhost`.

`tests/fixtures/s2-expected.json` holds S2's expected highlight rects: pdf.js in Node and PDFKit on macOS, for 183 quotes on 53 pages. It was built once by `scripts/make-s2-expected.mjs` from S2's outputs.
