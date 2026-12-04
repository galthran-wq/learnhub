import { createStore } from "./store";

export const toastStore = createStore<{ id: number; text: string } | null>(null);
let n = 0;
export function toast(text: string) {
  const id = ++n;
  toastStore.set({ id, text });
  setTimeout(() => { if (toastStore.get()?.id === id) toastStore.set(null); }, 3500);
}
