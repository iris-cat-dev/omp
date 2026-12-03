import { useEffect, useSyncExternalStore } from "react";
import { loadHighlighterModule } from "./highlight-loader";
import type { LoadedHighlighter } from "./lazy-highlight-types";

export type { LoadedHighlighter } from "./lazy-highlight-types";

let loadedHighlighter: LoadedHighlighter | null = null;
let loadPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getLoadedHighlighter(): LoadedHighlighter | null {
  return loadedHighlighter;
}

export function subscribeHighlighterLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function ensureHighlighterLoaded(): void {
  if (loadedHighlighter || loadPromise) return;
  loadPromise = loadHighlighterModule()
    .then((mod) => {
      loadedHighlighter = mod;
      notify();
    })
    .catch(() => {
      loadPromise = null;
    });
}

export function useLazyHighlighter(enabled: boolean): LoadedHighlighter | null {
  const highlighter = useSyncExternalStore(
    subscribeHighlighterLoaded,
    getLoadedHighlighter,
    getLoadedHighlighter,
  );
  useEffect(() => {
    if (enabled && !highlighter) {
      ensureHighlighterLoaded();
    }
  }, [enabled, highlighter]);
  return highlighter;
}
