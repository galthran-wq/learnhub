# 0003: iPad app = hand-written Swift shell hosting web views, not Capacitor
Status: superseded by 0023 · Date: 2026-12-03

## Context
Following 0002, the central screen (the reader) is native. Chat, artifacts, map and settings should be shared with the PC web UI.

## Decision
- A plain Swift/SwiftUI app.
- The native reader takes the main area. `WKWebView`s host the web UI panels.
- A small typed message bridge carries reader events up and tool calls down (verified by spike S4):
  - every message is `{id, type, payload}`; replies are `{id, ok, result}` or `{id, ok: false, error: {code, message}}`;
  - web → native requests use `WKScriptMessageHandlerWithReply` (the JS call returns a Promise);
  - native → web requests and events use `callAsyncJavaScript` (events have an empty `id`);
  - both sides time out on the caller's side;
  - the message types are the same ones the server uses for client tools over its WebSocket (`request_id` = `id`), so a tool call passes through the shell unchanged.
- **Keyboard action names must be unique** (prefixed `lh…`). UIKit sends a shortcut to the first responder that has a method of that name, and `WKWebView.goBack` and PDFView's `nextPage` silently took ⌘[ and page shortcuts in S4.

## Alternatives considered
- **Capacitor:** built for "a web app with a few native plugins". Its plugin and build layer adds little when a main screen is native.
- **React Native / Expo DOM:** the web parts would still be WebViews, plus another runtime.
- **Flutter:** a full UI rewrite with mediocre Pencil support.
- **Fully native UI:** no shared web UI, so the PC app would be built twice.

## Consequences
- We own the Xcode project and the bridge code.
- Web panels are served from the backend (or bundled) and must work at iPad sizes.

## Evidence
- [ipad-platform-and-ink §Hybrid](../research/2026-12-03-ipad-platform-and-ink.md)

## Spike results (2026-12-03)
**S4 (native reader + web panel): PASS** ([results](../../apps/ipad/S4-RESULTS.md)).
- PDFView and a resizable, collapsible WKWebView panel side by side.
- The bridge round trip itself is 0.66 ms p50 and 2.6 ms p95. End to end, `navigate`/`highlight`/`view_state` take 16 ms p50. The p95 is 89–173 ms on the CI simulator, because the main thread is busy drawing PDF pages there; it is re-measured on a device.
- Shortcuts reach both sides, and typing in the chat doesn't turn pages. Esc is unverified (the simulator never delivers it).

## Revisit when
- The bridge grows large enough that Capacitor's plugin conventions would save work.
