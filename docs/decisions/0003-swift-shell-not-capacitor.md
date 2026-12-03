# 0003: iPad app = hand-written Swift shell hosting web views, not Capacitor
Status: accepted · Date: 2026-12-03

## Context
Following 0002, the central screen (the reader) is native. Chat, artifacts, map and settings should be shared with the PC web UI.

## Decision
- A plain Swift/SwiftUI app.
- The native reader takes the main area. `WKWebView`s host the web UI panels.
- A small typed message bridge (`WKScriptMessageHandler` ⇄ JS) carries reader events up and tool calls down.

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

## Revisit when
- The bridge grows large enough that Capacitor's plugin conventions would save work.
