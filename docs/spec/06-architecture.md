# 06: Architecture

Decisions: [0018](../decisions/0018-hosting-on-existing-vps.md), [0019](../decisions/0019-single-user-login.md), [0020](../decisions/0020-server-api-and-sync.md), [0002](../decisions/0002-native-ipad-reader.md), [0003](../decisions/0003-swift-shell-not-capacitor.md), [0004](../decisions/0004-web-ui-vite-react.md), [0007](../decisions/0007-harness-pydantic-ai.md), [0008](../decisions/0008-no-mcp-in-core.md), [0009](../decisions/0009-single-vm-gvisor-sandbox.md), [0014](../decisions/0014-ios-builds-in-cloud.md), [0016](../decisions/0016-no-database-files-and-object-store.md), [0021](../decisions/0021-pdfium-not-pymupdf.md)

> **iPad app since [0023](../decisions/0023-ipad-app-is-the-web-app.md) (2026-12-05):** one full-screen WKWebView with the web app; native code only for the login, Pencil ink over the web content and the voice audio session. The diagram below shows the earlier native reader.

```
iPad app (native Swift shell, iPadOS 17+)
  ├─ Reader (NATIVE): PDFKit PDFView, continuous scroll/zoom
  │    ├─ PencilKit canvas on every page (PDFPageOverlayViewProvider), live while scrolling
  │    ├─ highlights drawn as PDFKit annotations from our annotation files (quote → PDFSelection)
  │    └─ executes reader tools: navigate, highlight, get_view_state
  ├─ Everything else (WEB, in WKWebView): tabs bar, chat, artifacts, map, settings
  ├─ Web panels are loaded from the server, so web changes need no reinstall
  └─ Bridge: {id, type, payload} messages (WKScriptMessageHandlerWithReply ⇄ callAsyncJavaScript)

PC browser (WEB): the same web UI + a pdf.js reader; ink shown read-only from *.ink.png
  React + Vite + TS
  ├─ Reader (web): pdf.js, text-layer highlights, annotation list, back stack
  ├─ Chat panel (streams; forwards client tools to whichever reader is active)
  ├─ Artifact editor: CodeMirror 6 (markdown) + KaTeX + sanitized SVG (DOMPurify)
  └─ Map: Excalidraw (pending spike S7)
        │ HTTPS + WebSocket (per project: file-changed events, client-tool calls); API: apps/server/README.md
Server (Docker Compose on the existing VPS, its own Caddy on 443 for TLS: 0018; login: 0019; API and sync: 0020)
  FastAPI (Python)
  ├─ Workspace service: git repos on a volume; one commit per AI turn, your edits batched; undo = revert a commit
  ├─ Ingest: PDF → object store; PDFium page text → sources/<id>/pages/*.txt; page sizes, TOC
  ├─ Harness: pydantic-ai
  │     streaming, compaction, steering, untrusted fencing, cost ledger + caps, strategies ([05](05-tutor.md))
  │     models are pluggable; OpenRouter by default; prompt caching where the provider supports it
  ├─ Tools ([04](04-agent-and-tools.md))
  ├─ Sandbox: a rootless container (gVisor) with the project repo mounted, no secrets, internet only through an
  │     egress proxy (public addresses, HTTP(S)); GPU notebooks run the same runner on RunPod pods ([14](14-gpu-notebooks.md))
  └─ Server data dir: cost ledger, account and sessions (plain files); no database
Object store: SeaweedFS on the same VM (S3 API; Cloudflare R2 as a drop-in alternative)
Backup: nightly git push of each workspace to a private remote, plus an object-store sync
```

**Two readers, one data model.** The iPad uses a native PDFKit reader, because writing directly on a scrolling PDF with Apple-quality latency needs it (this is how Goodnotes works on iPad). The PC uses pdf.js. Both readers:
- read and write the same annotation files ([02 §Anchor](02-workspace-and-formats.md)), anchored by **quote**, not coordinates, so each reader resolves the quote with its own text engine;
- implement the same small reader-tool interface (`navigate`, `highlight`, `get_view_state`).

**Same PDF, same geometry?** Both readers render the same PDF file. Page sizes and coordinates (PDF points, CropBox) are defined by the file, so positions should match. Glyph rendering (anti-aliasing, font hinting) will differ slightly, which is cosmetic. Edge cases (CropBox vs MediaBox, rotated pages, odd page sizes) can break alignment of ink and highlights. **Verified by spike S2 (PASS):** page boxes match on 53/53 pages, including rotated and cropped ones, and overlays line up within 0.2 pt. The PDFKit quirks found (taller line boxes, a different text order on about 2% of quotes) are handled by the rules in [0002](../decisions/0002-native-ipad-reader.md) and [0005](../decisions/0005-quote-anchors.md).

The server stays the single authority for quote verification ([04 §Quote verification](04-agent-and-tools.md)). The cost is that the reader UI exists twice (native and web); that duplication is kept deliberately small.

