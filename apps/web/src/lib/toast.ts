// Toasts (ui-v4): one at a time, at the top centre under the tab bar (the bottom belongs to the back and step pills).
// An optional action (Undo) keeps the toast up a little longer.
import { createStore } from "./store";

export interface Toast { id: number; text: string; action?: { label: string; run: () => void } }
export const toastStore = createStore<Toast | null>(null);
let n = 0;
export function toast(text: string, opts: { action?: { label: string; run: () => void }; ms?: number } = {}) {
  const id = ++n;
  toastStore.set({ id, text, action: opts.action });
  setTimeout(() => { if (toastStore.get()?.id === id) toastStore.set(null); }, opts.ms ?? (opts.action ? 7000 : 3500));
}
export const dismissToast = () => toastStore.set(null);
