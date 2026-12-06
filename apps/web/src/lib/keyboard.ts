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

/** px: taller than this is the full on-screen keyboard; lower is iPadOS's compact shortcut bar. */
export const FULL_KEYBOARD = 140;

function set(px: number) {
  const v = Math.max(0, Math.round(Number(px) || 0));
  if (v === keyboard.get()) return;
  keyboard.set(v);
  document.documentElement.style.setProperty("--kb", `${v}px`);
  fullKeyboard();
}

/** The iPad app: a full keyboard typing into the page shortens the app so it ends above it (the shell never shifts the
 *  page). The compact shortcut bar (hardware keyboard, Pencil) floats over the content and only lifts the bottom
 *  overlays; a keyboard for a native field (the shell's own) leaves the page alone. */
function fullKeyboard() {
  if (!shell) return;
  const v = keyboard.get();
  const typing = editable(document.activeElement);
  document.documentElement.style.setProperty("--kb-full", `${v >= FULL_KEYBOARD && typing ? v : 0}px`);
}
const editable = (e: Element | null) =>
  !!e && (e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "submit", "file"].includes(e.type)) || (e as HTMLElement).isContentEditable);

if (shell) {
  native.on("keyboard", (p) => { set(p?.bottom ?? 0); return { ok: true }; });
  addEventListener("focusin", fullKeyboard);
  addEventListener("focusout", () => setTimeout(fullKeyboard, 0)); // after focus has moved on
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
