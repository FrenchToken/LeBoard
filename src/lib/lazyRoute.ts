import { createElement, lazy, useEffect, type ComponentProps, type ComponentType, type LazyExoticComponent } from 'react';
import { routeRecovered } from './clientReliability';

/*
 * A page whose code is fetched the first time it is needed. `preload` starts
 * that same request earlier (the page you opened, while the board's data is
 * read; the others once the board is idle) and every caller shares it. A
 * failed fetch is tried once more, then forgotten, so the next attempt asks the
 * server again instead of repeating a cached failure. Nothing is stored beyond
 * the browser's own module cache.
 */

const RETRY_MS = 400;

export interface Preloadable {
  preload: () => Promise<unknown>;
}

// The same constraint as React.lazy: any component, its props kept as declared.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface LazyRoute<T extends ComponentType<any>> extends Preloadable {
  Component: LazyExoticComponent<T>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyRoute<T extends ComponentType<any>>(load: () => Promise<T>): LazyRoute<T> {
  let pending: Promise<{ default: T }> | null = null;
  let resolved: T | null = null;
  const attempt = () => load().then(component => {
    const LoadedPage = (props: ComponentProps<T>) => {
      // A workspace placeholder or an idle prefetch never clears the reload guard.
      useEffect(routeRecovered, []);
      return createElement(component, props);
    };
    const wrapped = LoadedPage as unknown as T;
    resolved = wrapped;
    return { default: wrapped };
  });
  const fetchOnce = () => {
    pending ??= attempt()
      .catch(() => new Promise(resolve => window.setTimeout(resolve, RETRY_MS)).then(attempt))
      .catch((error: unknown) => { pending = null; throw error; });
    return pending;
  };
  const Lazy = lazy(fetchOnce);
  // Once preload() has resolved, bypass React.lazy so the first mount renders synchronously with zero Suspense flash.
  const Component = ((props: ComponentProps<T>) =>
    resolved ? createElement(resolved, props) : createElement(Lazy, props)) as unknown as LazyExoticComponent<T>;
  return { Component, preload: () => fetchOnce().catch(() => undefined) };
}
