# Goodnotes' ink engine and why they ported it to the web

Date: 2026-12-03 · Method: Goodnotes engineering posts · Evidence: verified (first-party engineering write-ups)

## What it is
- Goodnotes does **not** use PencilKit. It has its own engine in Swift:
  - input handling: prediction, smoothing, pressure;
  - stroke model: erasing, lasso, recognition, search;
  - GPU rendering: Metal on iOS, WebGL on the web;
  - document model with CRDT sync.
- Web, Windows, Android and ChromeOS run **one web app**: the shared Swift core compiled to WebAssembly with SwiftWasm, with the UI rewritten in React. It is shipped as a native app through PWABuilder (Microsoft Store) and Trusted Web Activities (Android).
- Size: about 2.2M lines of Swift, 1.47M of them shared; the Wasm binary is about 50 MB (about 12 MB with Brotli).
- Timeline: the read-only web version took 6 months, editing another 9.
- Pain points: blocking the main thread, the cost of calls across the Wasm boundary, engineers who are "near impossible" to find.

## Why they ported it
To sell to students on Android tablets, Windows 2-in-1s and Chromebooks, who need to **write**, not just view. Even the read-only phase needed the engine, because showing a stroke exactly as it looks on iPad means running the same renderer.

## Relevance to learnhub
- We only need to *view* ink on the PC. A PNG rendered by PencilKit itself is pixel-identical, so we don't need the engine (decisions 0002, 0006).
- The engine does **not** fix Pencil latency in a browser. Goodnotes is fast on iPad because the app is native and draws with Metal.

## Sources
- https://www.swift.org/blog/bringing-goodnotes-to-web-with-swift/
- https://web.dev/case-studies/goodnotes
- https://www.goodnotes.com/blog/behind-the-scenes-cross-platform
- https://blog.pwabuilder.com/posts/how-goodnotes-uses-web-apis-to-create-a-great-pwa-for-windows/
