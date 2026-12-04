// A tiny external store (useSyncExternalStore), enough for app-wide state shared by panels and tool handlers.
import { useRef, useSyncExternalStore } from "react";

export interface Store<T> {
  get(): T;
  set(next: T | ((cur: T) => T)): void;
  subscribe(l: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const ls = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      const v = typeof next === "function" ? (next as (c: T) => T)(state) : next;
      if (Object.is(v, state)) return;
      state = v;
      ls.forEach((l) => l());
    },
    subscribe(l) { ls.add(l); return () => { ls.delete(l); }; },
  };
}

/** Selected state; the selection is cached per store state, so selectors may build new objects. */
export function useStore<T, S = T>(store: Store<T>, select: (s: T) => S = (s) => s as unknown as S): S {
  const cache = useRef<{ s: T; v: S } | null>(null);
  const sel = useRef(select);
  sel.current = select;
  const get = () => {
    const s = store.get();
    if (cache.current && cache.current.s === s) return cache.current.v;
    const v = sel.current(s);
    cache.current = { s, v };
    return v;
  };
  return useSyncExternalStore(store.subscribe, get);
}
