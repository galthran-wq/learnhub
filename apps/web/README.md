# apps/web: the learnhub web app

Vite + React + TypeScript + Tailwind. One build, two hosts (contract: `docs/spec/11-mvp-contracts.md`):
- **PC browser:** the full app with the pdf.js reader;
- **iPad panels** (`?host=ipad`): the same build in the shell's WKWebView; no pdf.js reader, book actions and client tools go over the bridge (`src/lib/nativeBridge.ts`).

The server (`apps/server`) serves the built app at `/` (the Dockerfile builds it; `LEARNHUB_WEB_DIST`).

## What is where
- `src/lib/`: API client (`api.ts`), live channel (`live.ts`), data hooks (`data.ts`), notes (`notes.ts`, `noteOps.ts`), chat contract (`chat.ts`), client tools (`tools.ts`), the tabbed workspace (`workspace.ts`, spec 12), palette commands (`commands.ts`), full screen and the chat dock (`ui.ts`), lh:// links (`lhlink.ts`, `open.ts`), the quote resolver and glyph geometry from spike S7 (`normalize.ts`, `glyphs.ts`, `doc.ts`).
- `src/components/`: login, projects, project home, the tab bar (`TabBar.tsx`), the ⌘K palette (`Switcher.tsx`), reader (`reader/`), notes (`notes/`, TipTap), chat (`chat/`), collections, iPad panels (`Panel.tsx`).
- `src/map/`: the Excalidraw map. `mapFile.ts` is the normalizer; the server's `learnhub/tutor/maps.py` is checked byte for byte against it in server CI, so change both together.

## Run
```sh
cd apps/web
npm ci
npm run build                      # typecheck + dist/
./scripts/test-server.sh           # the real API on :8931 serving dist/ (fresh data, test-only credentials);
                                   # the notebook host on :9931, the sandbox runner (local marimo) on :9932
LH_API=http://127.0.0.1:8931 npm run dev   # or: Vite on :5174, proxying /api to that server
```

## Tests
Playwright against the real server (started by the config from `scripts/test-server.sh`):
```sh
npx playwright install chromium
npx playwright test --project=chromium     # also: webkit, webkit-ipad (iPad size, touch, panel mode)
```
On Linux hosts without WebKit's libraries, run WebKit in `mcr.microsoft.com/playwright:v1.65.2-noble` with `--network host`. Screenshots go to `out/screens/`. The chat tests answer `chat_send` with a fake responder (a routed WebSocket); everything else talks to the real API.

`LH_SANDBOX_IMAGE=<tag> ./scripts/test-server.sh` runs the sandbox from its Docker image instead (gVisor when Docker has `runsc`; ports on 127.0.0.1 only). `tests/notebooks-kimi-live.spec.ts` is opt-in (`LH_LIVE_KIMI=1`, real money, a few cents): the tutor on Kimi builds a notebook from chat, the learner runs it, the tutor switches its plot to log scale; its header has the commands (the server needs `OPENROUTER_API_KEY`).
