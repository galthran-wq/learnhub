// S8: one note = one TipTap block document laid out at a fixed column width (decision 0017).
// The same bundle runs in the iPad WKWebView (host.html, editable, ink is native PencilKit on top) and in a
// desktop browser (view.html, read-only, the saved ink PNG is overlaid at the note origin).
//
// Note coordinates: CSS px relative to the top-left corner of #note (border box). 1 CSS px = 1 note pt.
// window.LHNote is the API native code calls with callAsyncJavaScript; events go to native over the S4 bridge
// envelope {id: "", type, payload}.
import { Editor, Mark } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { fixtureNote, insertedParagraphs } from "./fixture.js";

export const COLUMN = 720;

// Test marker (teal box): <span data-m="M01">MMM</span>.
const Marker = Mark.create({
  name: "marker",
  inclusive: false,
  addAttributes() {
    return { id: { default: null, parseHTML: (el) => el.getAttribute("data-m"), renderHTML: (a) => ({ "data-m": a.id }) } };
  },
  parseHTML() {
    return [{ tag: "span[data-m]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
});

let editor = null;
let note = null;
let inkExtent = 0;
let changeTimer = null;
let changes = 0;

function post(type, payload) {
  try {
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge;
    if (h) h.postMessage({ id: "", type, payload, sentAt: Date.now() }).catch(() => {});
  } catch (e) {
    /* not on the iPad */
  }
}

const r2 = (v) => Math.round(v * 100) / 100;

function rel(r, o) {
  return [r2(r.left - o.left), r2(r.top - o.top), r2(r.width), r2(r.height)];
}

function frames(n = 2) {
  return new Promise((res) => {
    const step = (k) => (k <= 0 ? res() : requestAnimationFrame(() => step(k - 1)));
    step(n);
  });
}

async function fontsReady() {
  const faces = ["17px LHSerif", "italic 17px LHSerif", "700 17px LHSerif", "700 22px LHSerif", "14px LHMono"];
  await Promise.all(faces.map((f) => document.fonts.load(f).catch(() => null)));
  await document.fonts.ready;
}

function measure() {
  const o = note.getBoundingClientRect();
  const de = document.documentElement.getBoundingClientRect();
  const markers = [...note.querySelectorAll("span[data-m]")].map((el) => ({ id: el.getAttribute("data-m"), rect: rel(el.getBoundingClientRect(), o) }));
  const blocks = [...editor.view.dom.children].slice(0, 60).map((el) => ({ tag: el.tagName.toLowerCase(), rect: rel(el.getBoundingClientRect(), o) }));
  const sel = editor.state.selection;
  const text = editor.state.doc.textContent;
  return {
    noteOrigin: [r2(o.left - de.left), r2(o.top - de.top)],
    width: r2(o.width),
    height: r2(o.height),
    textBottom: r2(editor.view.dom.getBoundingClientRect().bottom - o.top),
    docHeight: document.documentElement.scrollHeight,
    scale: window.visualViewport ? r2(window.visualViewport.scale * 1000) / 1000 : 1,
    innerWidth: window.innerWidth,
    scrollY: r2(window.scrollY),
    markers,
    blocks,
    fonts: { serif: document.fonts.check("17px LHSerif"), bold: document.fonts.check("700 17px LHSerif"), mono: document.fonts.check("14px LHMono") },
    ua: navigator.userAgent,
    dpr: window.devicePixelRatio,
    selection: {
      from: sel.from,
      to: sel.to,
      empty: sel.empty,
      text: editor.state.doc.textBetween(sel.from, sel.to, " "),
      around: editor.state.doc.textBetween(Math.max(0, sel.from - 30), Math.min(editor.state.doc.content.size, sel.to + 30), " "),
    },
    focused: editor.isFocused,
    editable: editor.isEditable,
    chars: text.length,
    head: text.slice(0, 160),
    blocksCount: editor.state.doc.childCount,
    changes,
    inkExtent,
  };
}

async function init(opts = {}) {
  note = document.getElementById("note");
  if (editor) editor.destroy();
  editor = new Editor({
    element: document.getElementById("editor"),
    extensions: [StarterKit.configure({ link: false }), Marker],
    content: opts.content || fixtureNote(),
    editable: opts.editable !== false,
    onUpdate: () => {
      changes += 1;
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => post("note_changed", { chars: editor.state.doc.textContent.length, height: note.offsetHeight }), 250);
    },
    onFocus: () => post("note_focus", { focused: true }),
    onBlur: () => post("note_focus", { focused: false }),
  });
  setInkExtent(opts.inkExtent || 0);
  await fontsReady();
  await frames(2);
  if (window.ResizeObserver) {
    new ResizeObserver(() => post("note_resized", { height: note.offsetHeight })).observe(note);
  }
  return measure();
}

// The note is at least as tall as its ink, plus room below to keep writing (#note padding-bottom).
function setInkExtent(h) {
  inkExtent = Math.max(0, Math.ceil(h || 0));
  note.style.setProperty("--ink-h", inkExtent + "px");
  return note.offsetHeight;
}

async function insertAbove(n) {
  editor.chain().insertContentAt(0, insertedParagraphs(n)).run();
  await frames(3);
  return measure();
}

// Finger-tap stand-in for tests that need a caret at a known spot without touching the screen.
function focusEnd() {
  editor.commands.focus("end");
  return measure();
}

window.LHNote = {
  COLUMN,
  init,
  measure,
  setInkExtent,
  insertAbove,
  focusEnd,
  getJSON: () => editor.getJSON(),
  get editor() {
    return editor;
  },
};
