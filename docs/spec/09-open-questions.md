# 09: Open questions

When one is answered, record a decision (`../decisions/`) and remove it from here.

- **Text box height on canvas pages:** the AI can't know a box's rendered height. Grow the box after an AI insert, or allow `"h": "auto"`?
- **Map freehand on iPad:** Excalidraw draws with web ink; judge its feel against PencilKit on the device (S7 checklist). Fallback: native ink layer.
- **Ink that follows elements:** today ink belongs to the canvas page, so moving an element leaves its ink behind. Fine for v1.
- **Pencil marker over text → automatic text highlight?** Deferred; for now the marker makes ink only.
- **Selecting text while the Pencil can draw:** PDFKit turns selection off in markup mode (spike S1). Options: Pencil always draws and a finger long-press or the trackpad selects (our own gesture), or a toolbar switch between "write" and "select". Decide after the device test.
- **Spaced repetition:** deferred ([0013](../decisions/0013-fsrs-scheduling.md)). Revisit once the tutor is in daily use.
- Should `navigate` jump immediately, or show a "go there" chip? (Draft: jump, with a back stack.)
- When do you need offline reading on the iPad?
- Which textbooks should be the test set? Spikes S2 and S3 need about 5 real ones, including a two-column one and one with rotated or cropped pages.
