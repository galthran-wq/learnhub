# Spike S4: native PDFKit reader + WKWebView panel, joined by a message bridge

**Question.** Does a Swift shell work in which the native PDFKit reader takes the main area and the rest of the UI (chat etc.) is web, in a `WKWebView`, connected by a small message bridge?

**Pass criteria** ([roadmap S4](../../docs/spec/08-roadmap.md)):
- the native PDF view and a WKWebView chat panel sit side by side;
- the bridge round-trips `navigate` / `highlight` / `view_state` in under 100 ms;
- hardware-keyboard shortcuts reach both the native reader and the web panel without fighting.

## Verdict: PASS, with two items left for the device check

| # | Check | Result |
|---|---|---|
| 0 | Layout: PDFView + resizable/collapsible WKWebView panel | **PASS** |
| 1 | Bridge latency < 100 ms | **PASS on p50 and on the pure transport.** The CI simulator's end-to-end p95 is 89–173 ms, and the tail is main-thread PDF drawing, not the bridge. Re-measure p95 on a device (S4-DEVICE-TEST.md, item 3). |
| 2 | Highlight correctness (`page.string` + S3 skeleton + `selection(for: NSRange)`) | **PASS**: 5/5 quotes at the exact expected x-edges (0.00 pt off), the line-break quote gives 2 rects, the ambiguous quote returns `ambiguous` and the bogus quote returns `not_found` |
| 3 | Select text → "Ask AI" (⌘J) → quote card in the web panel | **PASS** |
| 4 | Hardware-keyboard shortcuts reach both sides; focus handoff | **PASS** for ⌘↓ ⌘↑ ⌘⇧] ⌘[ ⌘J ⌘L ⌘\\, typing and Enter in the web input, ⌘↓ not stealing from the text field, and tap handoff both ways. **Esc is unverified**: XCUITest never delivered it (see issues). ⌘L also toggles back to the reader. |

Green run: **https://github.com/galthran-wq/learnhub/actions/runs/47207497941**. It ran on a `macos-15` standard runner with the iPad Pro 13-inch (M5) simulator, iOS 26.2 and Xcode 26.3. The `ipad-screenshots` artifact holds the PNGs plus `bench.json`, `keyboard-log.txt`, `rects-*.txt` and `selection.txt`.
Earlier runs used for the numbers and issues below:
- 47178861351 (attempt 2)
- 47188668914 (attempt 2)
- 47196737458
- 47202395370

## What was built (`apps/ipad`)

| Path | What |
|---|---|
| `learnhub/Shell/ShellViewController.swift` | UIKit shell, hosted by SwiftUI (`ShellView`). It contains: a top toolbar (Back, Highlight, Ask AI, Panel); a `ReaderPDFView` (PDFView subclass that can become first responder); a 12 pt draggable divider; and the WKWebView panel (default 380 pt, collapses to 0 by drag or ⌘\\). It also holds the key commands, the bridge handlers, a debug status line (its JSON accessibility value is what XCUITest reads) and a main-thread stall monitor. |
| `learnhub/Shell/Bridge.swift` | The typed bridge (below) |
| `learnhub/Shell/QuoteResolver.swift` | A Swift port of the S3 matching key, in about 100 lines |
| `learnhub/web/` | `index.html` + `app.js` + `style.css`, plain JS with no build step, bundled as a folder resource. It contains a fake chat, test buttons, quote cards and the bench. |
| `learnhub/Resources/book.pdf`, `scripts/make_book_pdf.py` | A 12-page Helvetica book of original prose, generated with the stdlib only. The generator also writes `web/fixture.js` and `learnhubUITests/BookFixture.swift`: the test quotes, plus expected rects computed from the layout and Helvetica AFM widths (PyMuPDF agrees with them exactly). |
| `learnhubUITests/S4ShellUITests.swift` | The four checks |

`ContentView` now shows the shell. `PDFKitView.swift` is untouched, for S1. The S5 test expects `pages:12`.

## Bridge

**Envelope**, in both directions: `{id: string, type: string, payload: object}`.

| Direction | Mechanism | Reply |
|---|---|---|
| JS → native request | `webkit.messageHandlers.bridge.postMessage(env)` with `WKScriptMessageHandlerWithReply`, which returns a Promise. JS adds `sentAt` and a 2 s timeout (`Promise.race`), and checks that `reply.id === id`. | Always resolves to an envelope: `{id, ok: true, result, nativeMs, inMs, repliedAt}` or `{id, ok: false, error: {code, message}}`. Error codes: `unknown_type`, `bad_page`, `bad_payload`, `native_error`. |
| native → JS request | `callAsyncJavaScript("return await window.lhBridge.receive(env)", arguments: ["env": env], in: nil, in: .page)`. It uses the completion-handler form with a 2 s native timeout; the async Swift overload is avoided because of its `nil`-result crash history. | The value the JS handler returns |
| native → JS event | Same call with `id: ""`; the result is ignored. The payload carries `sentAt`. | — |

**Message types**

| type | dir | payload → result |
|---|---|---|
| `navigate` | web→native | `{page, quote?: string \| {exact, prefix?, suffix?}}` → `{page, quote: "found"\|"not_found"\|"ambiguous"\|null, backDepth}`. It pushes the current page onto the back stack. A found quote is scrolled into view; otherwise it just goes to the page (as in 0005). |
| `back` | web→native | `{}` → `{page, backDepth}` |
| `highlight` | web→native | `{page, quote, prefix?, suffix?, color}` → `{status: "ok", page, rects: [[x,y,w,h]…], text, range, occurrences}` \| `{status: "not_found"}` \| `{status: "ambiguous", count}`. There is one `PDFAnnotation(.highlight)` per visual line. Rects are in **display page space** (S2: pt, top-left origin, CropBox-relative, rotation applied). |
| `view_state` | web→native | `{}` → `{page, pageCount, zoom, visiblePages, backDepth, selection?: {text, page}}` |
| `clear_highlights` | web→native | removes `lh:*` annotations |
| `focus_changed`, `focus_reader`, `chat_sent` | web→native | Focus and chat plumbing (the web input reports focus/blur) |
| `pageChanged`, `selectionChanged` (debounced 150 ms), `highlightAdded` | native→web events | |
| `askAI` | native→web request | `{text, page}` → `{shown, cards}`; the web side adds a quote card |
| `focusInput`, `blurInput`, `ping` | native→web request | `focusInput` → `{active: "chatInput", hasFocus}` |

**Quote resolver.** For every scalar of `page.string`: apply NFKC, lowercase, and keep only letters and digits. Each kept character maps back to a UTF-16 range in `page.string`. A match must start at a word start and end at a word end. Prefix and suffix are compared in the same skeleton, and only to break ties. The match range is passed to `page.selection(for: NSRange)`, then `selectionsByLine()`, and segments on the same visual line are merged. `findString` and `characterBounds` are not used (S2). The S3 strict key, nearby-page and whole-document search, and ellipsis and page-break quotes are deliberately left out; they stay on the server.

## Results

### 1. Latency (`bench.json`, run 47207497941)
Each pass makes 60 × (`navigate` to page 1…12 cycling, `highlight` of a cycling quote, `view_state`) = 180 calls, all **sequential**, timed with `performance.now()` in JS from just before `postMessage` until the reply resolves.

**Paced pass** (300 ms idle before each call, like agent tool calls):

| type | p50 | p95 | max | native handling p50 / p95 |
|---|---|---|---|---|
| navigate | 37 | 150 | 225 | 3.0 / 7.7 |
| highlight | 10 | 128 | 233 | 2.5 / 6.3 |
| view_state | 6 | 118 | 162 | 0.5 / 1.7 |
| **all (n = 180)** | **16** | **130** | 233 | |

**Burst pass** (back-to-back):

| type | p50 | p95 | max | native handling p50 / p95 |
|---|---|---|---|---|
| navigate | 61 | 100 | 119 | 5.3 / 11.3 |
| highlight | 15 | 70 | 282 | 4.6 / 9.7 |
| view_state | 8 | 32 | 88 | 1.0 / 1.7 |
| **all (n = 180)** | **16** | **89** | 282 | |

Other measurements:
- **Transport only** (native → JS → native `ping` round trip, 50 calls via `callAsyncJavaScript`): **p50 0.66 ms, p95 2.6 ms, max 7.6 ms.**
- **`pageChanged` event latency** native → JS (Date.now on both sides, 125 events): p50 13 ms, p95 74 ms.
- **Calls from button taps in the UI test** (5 per type): navigate p50 55 ms, highlight p50 45 ms, view_state p50 18 ms. The p95 of these is 111–336 ms, which is noise from XCUITest's own synthesis and snapshotting.

**Where the tail goes.**
- The per-leg timestamps (paced) give JS→native p50 1.8 ms but **p95 130 ms**, and native→JS reply p50 1.6 ms, p95 30 ms. Native handling is ≤ 8 ms at p95. So the slow calls wait to be *delivered* to the main thread.
- The CADisplayLink stall monitor confirms this. During the paced pass, the main thread had **127 stalls over 50 ms, totalling 19.8 s of the 61.7 s pass**. These are PDFKit laying out and drawing pages after each jump and annotation change, on a CPU-only simulator on a shared runner.
- The burst pass has almost no stalls: jumps coalesce before anything gets drawn. That is why burst p95 is *lower* than paced p95.
- The p95 varied between runs of the same code: paced/overall p95 was 41, 150, 126 and 173 ms in runs 47178861351, 47188668914, 47196737458 and 47202395370.

**Verdict for check 1:** the bridge itself is far under 100 ms (transport p95 2.6 ms, p50 of every call type 6–37 ms paced). End-to-end p95 on the CI simulator is dominated by PDF rendering. The test gates p50 < 100 ms and transport p95 < 100 ms. It records p95 < 100 ms as a non-strict `XCTExpectFailure`, so it shows up in the result bundle without turning the run red. On iPad hardware (GPU rendering), the tail should shrink a lot; device check item 3 measures it with the in-app **Bench x60** button.

### 2. Highlights (`rects-*.txt`; screenshots `2a-p3-q1-q2-highlights.png`, `2b-p7-q3-variant.png`, `2c-after-q5-q6-bogus.png`)

| quote | what it exercises | expected x0–x1 (from AFM) | got | lines |
|---|---|---|---|---|
| q1 `every successful recall makes` | plain, inside a line | 236.44–382.53 | 236.44–382.53 | 1 |
| q2 `little easier to find the next` | **crosses a line break** | 455.89–520.69 / 72.00–131.93 | identical | **2** |
| q3 `SPACED  repetition -- beats\nmassed practice!` | case, extra spaces, dashes, newline, punctuation | 72.00–270.70 | 72.00–270.70 | 1 |
| q4 `Efficient readers find the first` | the PDF draws `ﬁ` ligature glyphs (`page.string` has U+FB01) | 72.00–211.39 | 72.00–211.39 | 1 |
| q5 `the same phrase appears twice` + prefix `meant, because` | 2 occurrences on the page; the prefix picks the 2nd | 116.64–269.48 | 116.64–269.48 | 1 |
| q6 same phrase, no prefix | ambiguous | — | `ambiguous`, count 2 | — |
| bogus sentence | not on the page | — | `not_found` | — |

Every rect contains its line's baseline, with height 11 pt (the font size). `navigate` with the q3 variant quote returned `found` and scrolled to it. The screenshots show the yellow highlights exactly over the quoted words, including both halves of q2.

### 3. Selection → Ask AI (`3a-selection.png`, `3b-quote-card-in-web.png`)
- A long-press-drag on PDF text in XCUITest selected `every successful recall make` (the drag ends 3 pt before the last glyph).
- `selectionChanged` reached the web header.
- ⌘J sent the selection with `askAI`, and the web panel showed a "Quote from p.3" card with the text, followed by the fake AI reply.
- The toolbar **Ask AI** button (touch path) worked too.

### 4. Keyboard (`keyboard-log.txt`, `4a-chat-focused.png`, `4b-after-typing.png`, `4c-panel-collapsed.png`)
These are hardware-key events from XCUITest `typeKey` / `typeText`.

| Step | Result |
|---|---|
| Reader focused: ⌘↓ ×2, ⌘↑ | page 2 → 4 → 3 ✔ (⌘⇧] also turns the page) |
| Tap a web button (web view becomes first responder, no input focused), then ⌘[ | back from p.8 to p.3 ✔. Reader shortcuts still work while the web panel holds focus. |
| ⌘L | `focusInput` → `document.activeElement = chatInput`; the input shows a focus ring ✔. **Programmatic `focus()` from native works**, and the on-screen keyboard came up in the simulator. |
| `typeText("hello from keyboard\n")` | text in the web input; Enter sent the chat message ✔ |
| ⌘↓ while the input is focused | page unchanged ✔. The reader drops ⌘↑/⌘↓ from its key commands while the chat input has focus, so they stay caret movement. |
| Esc | not delivered (see issues). ⌘L toggles back to the reader ✔ |
| ⌘↓ after returning | page +1 ✔ |
| Tap into the input, type, Enter; tap the PDF | web focus → `second` sent; tapping the reader takes focus back, and WebKit blurs the input ✔ |
| ⌘\\ ×2 | panel collapses to 0 and restores to 380 ✔ |

## Issues found

1. **Selector collisions in the responder chain (the big one).** The first version named its actions `nextPage`, `previousPage` and `goBack`. Raw `pressesBegan` logging showed ⌘↓ / ⌘[ arriving with the right key codes, but the commands did nothing. UIKit sends a key command's action to the **first responder in the chain that responds to the selector**:
   - `WKWebView` has a public `goBack`, which got ⌘[ whenever the web panel was focused;
   - `PDFView` evidently answers `nextPage` / `previousPage`.
   - Letter shortcuts with unique names (⌘J, ⌘L, ⌘\\) always worked.
   - **Fix:** prefixed selectors (`lhNextPage`, `lhGoBack`, …). This is a rule for the real app: every bridge or shortcut action needs a namespaced selector.
2. **⌘H is iPadOS "Home".** Highlight uses ⌘⇧H.
3. **Esc into a focused WKWebView input was never delivered by XCUITest.** No UIKit key command fired (Esc is registered only while the chat input is focused), WebKit's `keydown` didn't fire, and there was no raw press. It is unknown whether this is an XCUITest/simulator limitation (the simulator showed the software keyboard, i.e. no "hardware keyboard connected" state) or real behaviour. Device check item 2 covers it. ⌘L toggling is the fallback.
4. **Page Down / Page Up** produced no press at all in the simulator (not delivered by XCUITest). It is registered anyway; check on device.
5. **PDFKit `currentDestination` was imprecise in continuous mode.** Going back to it landed 3 pages off, so the back stack stores page numbers.
6. **Main-thread contention sets the latency tail.** Bridge messages are delivered on the main thread, which PDFView uses for layout and drawing. Keep reader work off the main thread where possible, and don't block bridge replies on rendering.
7. **Simulator infrastructure.**
   - One run failed with "Failed to get background assertion" on every launch; a plain rerun fixed it.
   - The UI-test job was once cancelled while queued behind S1's macOS jobs.
   - With the software keyboard up and a focused input, XCUITest sometimes waited 2 min per event for the app to idle (attempt 2 of 47178861351). Typing Enter as `typeText("\n")` instead of `typeKey(.return)` removed that.
8. **The landscape screenshot (`4d-landscape.png`) was captured mid-rotation**: portrait content rotated into a landscape frame, with the panel squeezed. Safe areas and rotation need the device check. In portrait, the toolbar respects the top safe area and the web composer uses `env(safe-area-inset-bottom)`.
9. **Split View / Stage Manager** were not tested (they can't be driven from XCUITest). They are in the device check.

## Recommendations (for the docs owner; docs/ not edited)

**0003 (Swift shell)**: confirmed. Add:
- Bridge = `WKScriptMessageHandlerWithReply` (JS→native, promise reply) + `callAsyncJavaScript` (native→JS, awaited result), with one envelope `{id, type, payload}` → `{id, ok, result | error{code, message}}` and timeouts on the caller's side.
- Use the **same envelope and type names as the server's client-tool WebSocket** (`request_id` = `id`), so the web chat forwards tool calls to the iPad reader unchanged.
- Namespace all native action selectors (issue 1).
- Measured transport: ~1 ms p50 and < 3 ms p95. The end-to-end cost is reader rendering.

**0005 (quote anchors)**:
- The iPad resolver is ~100 lines of Swift. It reproduced the generator's rects exactly, including line breaks, ligatures, case, punctuation and whitespace variants, and prefix disambiguation.
- Add "readers use the S3 skeleton (NFKC + casefold, alphanumerics only, word-aligned) on the page's native text; prefix/suffix only break ties; the reader never relocates to another page (server does)".
- Define `highlight` replies as `{status: ok | not_found | ambiguous, rects (display page space, one per line)}`.

**Spec 03 (Reader interface)**:
- Replace "PDFKit `findString`/`PDFSelection`" with "`page.string` + skeleton + `page.selection(for: NSRange)` → `selectionsByLine`".
- Add `back` and the native→web events `pageChanged` / `selectionChanged`.
- `view_state` returns `{page, pageCount, zoom, visiblePages, selection?}`.
- Add a keyboard section:
  - ⌘↑/⌘↓ previous/next page (not while a text field is focused);
  - ⌘[ back;
  - ⌘⇧H highlight selection (⌘H is reserved by iPadOS);
  - ⌘J ask AI about selection;
  - ⌘L focus/leave chat;
  - ⌘\\ toggle panel;
  - Esc leaves chat (pending device check).

**Spec 04 (client tools)**:
- `navigate` with an unresolvable quote returns `quote: "not_found"` but still moves to the page.
- Client tools time out on the caller (2 s on the bridge).
- "Ask AI about selection" sends `{text, page}` from the reader to the chat as a quote card. The chat should then attach a `quote` anchor to the user's next message.
