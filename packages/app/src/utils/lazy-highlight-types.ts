import type { HighlightToken } from "@omp-desktop/highlight/themes";
import type { DiffLine } from "@/utils/tool-call-parsers";
import type { KeyedLine } from "./highlight-extension";

export interface LoadedHighlighter {
  highlightToKeyedLines: (code: string, ext: string | null) => KeyedLine[] | null;
  highlightDiffLines: (diffLines: DiffLine[], filePath: string | null | undefined) => DiffLine[];
  tokenizeToLines: (code: string, ext: string | null) => HighlightToken[][] | null;
}
