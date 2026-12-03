import { highlightCode, isLanguageSupported, type HighlightToken } from "@omp-desktop/highlight";
import {
  applyTokensToHunks,
  buildFileContent,
  buildTokenLookup,
  hasOversizedDiffLine,
  reconstructNewFile,
  reconstructOldFile,
  type ParsedDiffFile,
} from "./diff-parser.js";

export {
  highlightDiffWithFileContent,
  parseAndHighlightDiff,
  parseDiff,
  reconstructNewFile,
  reconstructOldFile,
  type DiffHunk,
  type DiffLine,
  type HighlightToken,
  type ParsedDiffFile,
} from "./diff-highlighter-async.js";

function buildReconstructedTokenLookups(file: ParsedDiffFile): {
  newTokensByLine: Map<number, HighlightToken[]>;
  oldTokensByLine: Map<number, HighlightToken[]>;
} {
  const newFileLines = reconstructNewFile(file.hunks);
  const oldFileLines = reconstructOldFile(file.hunks);
  const newFileContent = buildFileContent(newFileLines);
  const oldFileContent = buildFileContent(oldFileLines);
  const newHighlighted = highlightCode(newFileContent, file.path);
  const oldHighlighted = highlightCode(oldFileContent, file.path);

  return {
    newTokensByLine: buildTokenLookup(newFileLines, newHighlighted),
    oldTokensByLine: buildTokenLookup(oldFileLines, oldHighlighted),
  };
}

/**
 * Apply syntax highlighting to diff hunks using reconstructed file content.
 * This is the fallback when actual file content is not available.
 */
export function highlightDiffFromHunks(file: ParsedDiffFile): ParsedDiffFile {
  if (!isLanguageSupported(file.path) || hasOversizedDiffLine(file)) {
    return file;
  }

  const reconstructedTokens = buildReconstructedTokenLookups(file);
  return applyTokensToHunks(
    file,
    reconstructedTokens.newTokensByLine,
    reconstructedTokens.oldTokensByLine,
  );
}
