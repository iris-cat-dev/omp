import type { LoadedHighlighter } from "./lazy-highlight-types";

export async function loadHighlighterModule(): Promise<LoadedHighlighter> {
  // Cold-start bundle split: defer @omp-desktop/highlight grammars until a code block or diff renders.
  const [cacheMod, diffMod] = await Promise.all([
    import("./highlight-cache"),
    import("./diff-highlight"),
  ]);
  return {
    highlightToKeyedLines: cacheMod.highlightToKeyedLines,
    highlightDiffLines: diffMod.highlightDiffLines,
    tokenizeToLines: cacheMod.tokenizeToLines,
  };
}
