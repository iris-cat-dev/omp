import type { LoadedHighlighter } from "./lazy-highlight-types";

export async function loadHighlighterModule(): Promise<LoadedHighlighter> {
  // Cold-start bundle split: share one async entry with CodeMirror views so Metro
  // keeps @omp-desktop/highlight, @codemirror/*, and @lezer/* out of __common.js.
  const mod = await import("@/file-pane/code-bundle.web");
  return {
    highlightToKeyedLines: mod.highlightToKeyedLines,
    highlightDiffLines: mod.highlightDiffLines,
    tokenizeToLines: mod.tokenizeToLines,
  };
}
