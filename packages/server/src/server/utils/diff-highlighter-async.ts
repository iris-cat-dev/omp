import { resolve } from "node:path";
import type { HighlightToken } from "@omp-desktop/highlight";
import {
  applyTokensToHunks,
  buildFileContent,
  buildTokenLookup,
  hasOversizedDiffLine,
  hasOversizedLine,
  parseDiff,
  readHighlightFile,
  reconstructNewFile,
  reconstructOldFile,
  type DiffHunk,
  type DiffLine,
  type HighlightDiffWithFileContentOptions,
  type ParseAndHighlightDiffOptions,
  type ParsedDiffFile,
} from "./diff-parser.js";

export {
  parseDiff,
  reconstructNewFile,
  reconstructOldFile,
  type DiffHunk,
  type DiffLine,
  type HighlightToken,
  type ParsedDiffFile,
};

type HighlightModule = typeof import("@omp-desktop/highlight");
let highlightModulePromise: Promise<HighlightModule> | null = null;
function loadHighlightModule(): Promise<HighlightModule> {
  // Cold-start deferral: keep @omp-desktop/highlight and Lezer grammars off daemon boot until a diff is highlighted.
  highlightModulePromise ??= import("@omp-desktop/highlight");
  return highlightModulePromise;
}

export async function isHighlightLanguageSupported(filePath: string): Promise<boolean> {
  const { isLanguageSupported } = await loadHighlightModule();
  return isLanguageSupported(filePath);
}

function buildFullFileTokenLookup(
  highlightCode: HighlightModule["highlightCode"],
  fileContent: string,
  path: string,
): Map<number, HighlightToken[]> | null {
  if (hasOversizedLine(fileContent)) return null;

  const lookup = new Map<number, HighlightToken[]>();
  const highlighted = highlightCode(fileContent, path);

  for (let i = 0; i < highlighted.length; i++) {
    lookup.set(i + 1, highlighted[i]);
  }

  return lookup;
}

/**
 * Apply syntax highlighting to diff hunks using actual file content.
 * This provides better context for the parser.
 */
export async function highlightDiffWithFileContent(
  file: ParsedDiffFile,
  cwd: string,
  options: HighlightDiffWithFileContentOptions = {},
): Promise<ParsedDiffFile> {
  if (hasOversizedDiffLine(file)) {
    return file;
  }
  const { highlightCode, isLanguageSupported } = await loadHighlightModule();
  if (!isLanguageSupported(file.path)) {
    return file;
  }

  let oldTokensByLine =
    typeof options.oldFileContent === "string"
      ? buildFullFileTokenLookup(highlightCode, options.oldFileContent, file.path)
      : null;
  let newContent = options.newFileContent;
  if (newContent === undefined && !file.isDeleted) {
    newContent = await readHighlightFile(resolve(cwd, file.path));
  }
  let newTokensByLine =
    typeof newContent === "string"
      ? buildFullFileTokenLookup(highlightCode, newContent, file.path)
      : null;
  if (!oldTokensByLine) {
    const lines = reconstructOldFile(file.hunks);
    oldTokensByLine = buildTokenLookup(lines, highlightCode(buildFileContent(lines), file.path));
  }
  if (!newTokensByLine) {
    const lines = reconstructNewFile(file.hunks);
    newTokensByLine = buildTokenLookup(lines, highlightCode(buildFileContent(lines), file.path));
  }

  return applyTokensToHunks(file, newTokensByLine, oldTokensByLine);
}

/**
 * Parse and highlight a complete diff, using actual file content when available.
 */
export async function parseAndHighlightDiff(
  diffText: string,
  cwd: string,
  options: ParseAndHighlightDiffOptions = {},
): Promise<ParsedDiffFile[]> {
  const files = parseDiff(diffText);

  const highlightedFiles = await Promise.all(
    files.map(async (file) => {
      const [oldFileContent, newFileContent] = await Promise.all([
        options.getOldFileContent?.(file),
        options.getNewFileContent?.(file),
      ]);

      return highlightDiffWithFileContent(file, cwd, {
        oldFileContent: oldFileContent ?? undefined,
        newFileContent: newFileContent ?? undefined,
      });
    }),
  );

  return highlightedFiles;
}
