import {
  classifyAssistantFileLink,
  decodeAssistantHrefPath,
  isFileLookingAssistantToken,
  type AssistantFileLinkClassification,
  type InlinePathTarget,
} from "./parse";
import { i18n } from "@/i18n/i18next";
import { isAbsolutePath } from "@/utils/path";

export interface AssistantFileLinkSource {
  href: string;
  text?: string;
  title?: string;
  markup?: string;
  sourceInfo?: string;
  sourceType?: "inline-code";
}

export interface TurnFileLinks {
  /** Workspace-relative for local changes, absolute for files outside the workspace. */
  paths: readonly string[];
  shellCwd?: string;
}

export interface AssistantFileLinkContext {
  workspaceRoot?: string;
  turnFiles?: TurnFileLinks;
}

export interface DirectorySuggestionEntry {
  path: string;
  kind: "file" | "directory";
}

export interface DirectorySuggestionResult {
  entries: DirectorySuggestionEntry[];
  error: string | null;
}

export type GetDirectorySuggestions = (input: {
  query: string;
  cwd: string;
  includeFiles: true;
  includeDirectories: false;
  matchMode: "suffix";
  limit: number;
}) => Promise<DirectorySuggestionResult>;

export type ResolvedAssistantFileLink =
  | { kind: "external"; url: string }
  | { kind: "file"; target: InlinePathTarget }
  | { kind: "ignored" };

export type AssistantFileLinkResolution =
  | { kind: "resolved"; value: ResolvedAssistantFileLink }
  | {
      kind: "needsLookup";
      ambiguousQuery: string;
      token: string;
      target: InlinePathTarget;
      shellCwd?: string;
    };

export interface FetchDaemonResolutionInput {
  ambiguousQuery: string;
  token: string;
  target: InlinePathTarget;
  workspaceRoot?: string;
  shellCwd?: string;
  getDirectorySuggestions: GetDirectorySuggestions;
}

export class UnresolvedFileLinkError extends Error {
  constructor(readonly token: string) {
    super(i18n.t("common.errors.noFileFound", { token }));
    this.name = "UnresolvedFileLinkError";
  }
}

export async function fetchDaemonResolution({
  ambiguousQuery,
  token,
  target,
  workspaceRoot,
  shellCwd,
  getDirectorySuggestions,
}: FetchDaemonResolutionInput): Promise<InlinePathTarget> {
  const trimmedRoot = workspaceRoot?.trim();
  if (!trimmedRoot) {
    throw new UnresolvedFileLinkError(token);
  }

  async function lookup(cwd: string) {
    const suggestions = await getDirectorySuggestions({
      query: ambiguousQuery,
      cwd,
      includeFiles: true,
      includeDirectories: false,
      matchMode: "suffix",
      limit: 1,
    });
    if (suggestions.error) throw new UnresolvedFileLinkError(token);
    return suggestions.entries.find((entry) => entry.kind === "file");
  }

  try {
    const match = await lookup(trimmedRoot);
    if (shellCwd && match?.path.replace(/\\/g, "/") !== ambiguousQuery) {
      // Unlike a committed edit, a build cwd is only a hint. Require an exact
      // path there, not another file returned by the daemon's suffix search.
      const output = await lookup(shellCwd);
      if (output && output.path.replace(/\\/g, "/") === ambiguousQuery) {
        return {
          ...target,
          path: joinWorkspacePath(shellCwd, output.path),
          externalTurnFile: true,
        };
      }
    }
    if (match) return { ...target, path: joinWorkspacePath(trimmedRoot, match.path) };
  } catch {
    throw new UnresolvedFileLinkError(token);
  }
  throw new UnresolvedFileLinkError(token);
}

function resolveTurnFile(
  target: InlinePathTarget,
  token: string,
  workspaceRoot: string,
  turn: TurnFileLinks,
): { path?: string; shellCwd?: string } | undefined {
  const root = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const prefix = `${root}/`;
  if (!target.path.startsWith(prefix)) {
    if (
      turn.paths.includes(target.path) ||
      (turn.shellCwd && target.path.startsWith(`${turn.shellCwd}/`))
    ) {
      return { path: target.path };
    }
    return;
  }
  if (isAbsoluteInlineCodeToken(token) || token.endsWith("/")) return;
  const relative = target.path.slice(prefix.length);
  if (!relative) return;
  const windows = /^[A-Za-z]:/.test(root);
  const key = windows ? relative.toLowerCase() : relative;
  let path: string | undefined;
  for (const candidate of turn.paths) {
    const value = windows ? candidate.toLowerCase() : candidate;
    if (value !== key && !value.endsWith(`/${key}`)) continue;
    // A local change or multiple matching destinations make rebasing unsafe.
    if (!isAbsolutePath(candidate) || path) return;
    path = candidate;
  }
  if (path) return { path };
  if (turn.shellCwd && relative.includes("/")) return { shellCwd: turn.shellCwd };
}

export function classifyForResolution(
  source: AssistantFileLinkSource,
  context: AssistantFileLinkContext,
): AssistantFileLinkResolution {
  const token = getAssistantFileLinkToken(source).trim();
  if (!token) {
    return { kind: "resolved", value: { kind: "ignored" } };
  }

  const urlEncoded = source.sourceType !== "inline-code" && !isLinkifiedSource(source);
  const classification = classifyAssistantFileLink(token, {
    workspaceRoot: context.workspaceRoot,
    urlEncoded,
  });
  if (!classification) {
    return { kind: "resolved", value: { kind: "ignored" } };
  }
  if (classification.kind === "external") {
    return { kind: "resolved", value: { kind: "external", url: classification.raw } };
  }
  const workspaceRoot = context.workspaceRoot?.trim();
  const turnFile =
    workspaceRoot && context.turnFiles
      ? resolveTurnFile(
          classification.target,
          urlEncoded ? decodeAssistantHrefPath(token) : token,
          workspaceRoot,
          context.turnFiles,
        )
      : undefined;
  if (turnFile?.path) {
    const target = {
      ...classification.target,
      path: turnFile.path,
      externalTurnFile: true as const,
    };
    return { kind: "resolved", value: { kind: "file", target } };
  }
  if (
    classification.kind === "directFile" &&
    !turnFile?.shellCwd &&
    !shouldResolveDirectFileThroughSuggestions({
      context,
      source,
      token,
      target: classification.target,
    })
  ) {
    return { kind: "resolved", value: { kind: "file", target: classification.target } };
  }

  if (!workspaceRoot) {
    return { kind: "resolved", value: { kind: "ignored" } };
  }

  return {
    kind: "needsLookup",
    ambiguousQuery: getAmbiguousSuggestionQuery(classification.target, workspaceRoot),
    token,
    target: classification.target,
    ...(turnFile?.shellCwd ? { shellCwd: turnFile.shellCwd } : {}),
  };
}

export function getAssistantFileLinkToken(source: AssistantFileLinkSource): string {
  if (isLinkifiedSource(source) || source.sourceType === "inline-code") {
    const text = source.text?.trim();
    if (text && isFileLookingAssistantToken(text)) {
      return text;
    }
  }

  return source.href;
}

export function getAmbiguousSuggestionQuery(
  target: InlinePathTarget,
  workspaceRoot: string,
): string {
  const normalizedRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedPath = target.path.replace(/\\/g, "/");
  const prefix = `${normalizedRoot}/`;
  if (normalizedPath.startsWith(prefix)) {
    return normalizedPath.slice(prefix.length);
  }

  const lastSlash = normalizedPath.lastIndexOf("/");
  return lastSlash >= 0 ? normalizedPath.slice(lastSlash + 1) : normalizedPath;
}

export function shouldResolveDirectFileThroughSuggestions(input: {
  context: AssistantFileLinkContext;
  source: AssistantFileLinkSource;
  token: string;
  target: InlinePathTarget;
}): boolean {
  if (input.source.sourceType !== "inline-code") {
    return false;
  }

  if (isAbsoluteInlineCodeToken(input.token)) {
    return false;
  }

  const workspaceRoot = input.context.workspaceRoot?.trim();
  if (!workspaceRoot) {
    return false;
  }

  const normalizedRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedPath = input.target.path.replace(/\\/g, "/");
  return normalizedPath.startsWith(`${normalizedRoot}/`);
}

function isAbsoluteInlineCodeToken(token: string): boolean {
  const value = token.replace(/^['"`]/, "");
  return isAbsolutePath(value) || value.startsWith("\\") || /^file:/i.test(value);
}

function isLinkifiedSource(source: AssistantFileLinkSource): boolean {
  return source.markup === "linkify" || source.sourceInfo === "auto";
}

function joinWorkspacePath(workspaceRoot: string, relativePath: string): string {
  const root = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const child = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return root ? `${root}/${child}` : child;
}

export type { AssistantFileLinkClassification };
