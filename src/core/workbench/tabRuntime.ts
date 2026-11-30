import { type SetStateAction, createContext, useContext, useRef } from 'react';
import { createStore, useStore } from 'zustand';

/** A tab keeps this identity when moved between workbench surfaces in the same window. */
export const WorkbenchTabContext = createContext<object | null>(null);

export function defineTabResource<Args extends unknown[], T extends object>(
  initialize: (...params: Args) => T,
) {
  const resources = new WeakMap<object, T>();
  return function useTabResource(...params: Args): T {
    const fallback = useRef(null);
    const owner = useContext(WorkbenchTabContext) ?? fallback;
    const existing = resources.get(owner);
    if (existing) return existing;
    const resource = initialize(...params);
    resources.set(owner, resource);
    return resource;
  };
}

/** Async operations update the open tab even while its UI is unmounted. */
export function defineTabModel<Args extends unknown[], S extends object>(
  initialize: (...params: Args) => S,
) {
  const useModel = defineTabResource((...params: Args) => {
    const store = createStore<S>(() => initialize(...params));
    const set = <K extends keyof S>(key: K, value: SetStateAction<S[K]>) => {
      const prev = store.getState()[key];
      const next = typeof value === 'function' ? (value as (previous: S[K]) => S[K])(prev) : value;
      if (!Object.is(prev, next)) store.setState({ ...store.getState(), [key]: next }, true);
    };
    return { store, set };
  });
  return function useTabModel(...params: Args) {
    const { store, set } = useModel(...params);
    return { state: useStore(store), set, read: store.getState };
  };
}
