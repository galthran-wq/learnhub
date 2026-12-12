// The on-screen keyboard's footprint at the bottom of the window (contract 11 §iPad bridge `keyboard`): in the iPad
// app the shell reports it (the full keyboard, or iPadOS's compact shortcut bar shown with a hardware keyboard or the
// Pencil, which WebKit doesn't tell the page about); elsewhere the visual viewport's bottom edge is the fallback.
// Bottom-anchored overlays (the walkthrough step pill, the back pill, the zoom readout) and the floating chat stay
// above it.
import { useLayoutEffect, useState, type RefObject } from "react";
import { native } from "./nativeBridge";
import { shell } from "./host";
import { createStore, useStore } from "./store";

/** px of the window's bottom the keyboard covers (0 = none). */
export const keyboard = createStore<number>(0);

function set(px: number) {
  const v = Math.max(0, Math.round(Number(px) || 0));
  if (v === keyboard.get()) return;
  keyboard.set(v);
  document.documentElement.style.setProperty("--kb", `${v}px`);
  typingRoom();
}

/** The iPad app: while a field in the page has the keyboard, the app ends above the keyboard's strip, the full
 *  keyboard or the compact shortcut bar of a hardware keyboard alike (the shell never shifts the page). A caret under
 *  the strip made WebKit scroll the whole page to reveal it on every keystroke; the shell pins the page at the top,
 *  so each keystroke was a scroll and a jump back, and the tab row, the book and the chat went blank and repainted.
 *  With nothing in the page typing (the Pencil's bar, a keyboard for a native field) the bar floats over the content
 *  and only lifts the bottom overlays. */
function typingRoom() {
  if (!shell) return;
  const v = keyboard.get();
  const px = `${editable(document.activeElement) ? v : 0}px`;
  const s = document.documentElement.style;
  if (s.getPropertyValue("--kb-full") !== px) s.setProperty("--kb-full", px); // a change relayouts the whole app
}
// a notebook's editor (another origin) has the focus: typing goes there, so it counts as a field in the page
const editable = (e: Element | null) =>
  !!e && (e instanceof HTMLIFrameElement && e.hasAttribute("data-nb-frame") ||e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "submit", "file"].includes(e.type)) || (e as HTMLElement).isContentEditable);

if (shell) {
  native.on("keyboard", (p) => { set(p?.bottom ?? 0); return { ok: true }; });
  addEventListener("focusin", typingRoom);
  addEventListener("focusout", () => setTimeout(typingRoom, 0)); // after focus has moved on
} else if (window.visualViewport) {
  const vv = window.visualViewport;
  // the layout viewport's bottom not shown (a browser that overlays its keyboard); ignored while pinch-zoomed
  const update = () => set(Math.abs(vv.scale - 1) < 0.01 ? innerHeight - (vv.height + vv.offsetTop) : 0);
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  update();
}

/** How far an overlay anchored to the bottom of its positioned container (`el` is the overlay) must rise so the
 *  keyboard doesn't cover it (px). */
export function useKeyboardLift(el: RefObject<HTMLElement | null>) {
  const kb = useStore(keyboard, (k) => k);
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    const e = el.current;
    const box = () => (e?.offsetParent as HTMLElement | null) ?? e; // the box the overlay is anchored in
    const update = () => { const b = box(); setLift(kb && b ? Math.max(0, Math.round(kb - (innerHeight - b.getBoundingClientRect().bottom))) : 0); };
    update();
    if (!kb) return;
    addEventListener("resize", update);
    return () => removeEventListener("resize", update);
  }, [kb, el]);
  return lift;
}
