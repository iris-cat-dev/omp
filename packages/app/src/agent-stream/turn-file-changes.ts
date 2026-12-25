import type { ToolFileChange } from "@omp-desktop/protocol/agent-types";
import type { TurnFileLinks } from "@/assistant-file-links/resolver";
import { isAgentToolCallItem, type AgentToolCallData, type StreamItem } from "@/types/stream";
import { isAbsolutePath } from "@/utils/path";
import { continuesTurn } from "./turn-membership";

export type TurnFileChangeKind = "added" | "modified" | "deleted" | "changed";

export interface TurnFileChange {
  path: string;
  kind: TurnFileChangeKind;
  oldText?: string;
}

interface NetFileChange {
  path: string;
  existedBefore: boolean | undefined;
  existsAfter: boolean;
  oldText: string | undefined;
  newText: string | undefined;
}

/** Scan the anchor's entire turn in timeline order, including tools before its final message. */
export function collectTurnFileChanges(
  items: readonly StreamItem[],
  startIndex: number,
  workspaceRoot?: string | null,
): TurnFileChange[] {
  return collectTurnFiles(items, startIndex, workspaceRoot, items.length).changes;
}

/** Only preceding tools can describe a reply. Use the ungrouped chronological timeline. */
export function collectTurnFileLinks(
  items: readonly StreamItem[],
  messageId: string,
  workspaceRoot: string,
): TurnFileLinks | undefined {
  const index = items.findLastIndex((item) => item.id === messageId);
  if (index <= 0 || !workspaceRoot) return;
  const { changes, shellCwd } = collectTurnFiles(items, index, workspaceRoot, index);
  if (!shellCwd && !changes.some((change) => isAbsolutePath(change.path))) return;
  const paths = changes.filter((change) => change.kind !== "deleted").map((change) => change.path);
  return { paths, shellCwd };
}

function mergeShellCwd(
  current: string | null | undefined,
  { detail, status }: AgentToolCallData,
  workspace: string | null,
): string | null | undefined {
  if (
    !workspace ||
    detail.type !== "shell" ||
    !detail.cwd ||
    status !== "completed" ||
    (detail.exitCode != null && detail.exitCode !== 0)
  )
    return current;
  const cwd = canonicalChangePath(detail.cwd, workspace)?.path;
  if (!cwd || !isAbsolutePath(cwd)) return current;
  // A cwd is a lookup hint, not evidence of a write. Never pick between projects.
  return current === undefined || current === cwd ? cwd : null;
}

function collectTurnFiles(
  items: readonly StreamItem[],
  startIndex: number,
  workspaceRoot: string | null | undefined,
  end: number,
): { changes: TurnFileChange[]; shellCwd?: string } {
  if (!items[startIndex]) return { changes: [] };
  let turnStart = startIndex;
  while (turnStart > 0 && continuesTurn(items[turnStart - 1], items[turnStart])) {
    turnStart -= 1;
  }

  const root = workspaceRoot ? normalizeChangePath(workspaceRoot) : null;
  const workspace = root && isAbsolutePath(root) ? root : null;
  const byPath = new Map<string, NetFileChange>();
  let shellCwd: string | null | undefined;
  for (let index = turnStart; index < end; index += 1) {
    const item = items[index];
    if (index > turnStart && !continuesTurn(items[index - 1], item)) break;
    if (!item || !isAgentToolCallItem(item)) continue;
    shellCwd = mergeShellCwd(shellCwd, item.payload.data, workspace);
    const changes = confirmedToolFileChanges(item.payload.data);
    if (!changes) continue;
    for (const change of changes) {
      const target = canonicalChangePath(change.path, workspace);
      if (!target) continue;
      if (change.kind === "renamed") {
        const source = canonicalChangePath(change.sourcePath, workspace);
        if (!source) continue;
        if (source.key === target.key) {
          record(target, "modified", change.oldText, change.newText);
        } else {
          record(source, "deleted", change.oldText, undefined);
          record(target, "added", undefined, change.newText);
        }
      } else {
        record(target, change.kind, change.oldText, change.newText);
      }
    }
  }

  return { changes: summarizeFileChanges(byPath.values()), shellCwd: shellCwd ?? undefined };

  function record(
    target: { key: string; path: string },
    kind: TurnFileChangeKind,
    oldText: string | undefined,
    newText: string | undefined,
  ) {
    const existsAfter = kind !== "deleted";
    const current = byPath.get(target.key);
    if (current) {
      current.existsAfter = existsAfter;
      current.newText = existsAfter ? newText : undefined;
    } else {
      const existedBefore =
        kind === "changed" && oldText === undefined ? undefined : kind !== "added";
      byPath.set(target.key, {
        path: target.path,
        existedBefore,
        existsAfter,
        oldText: existedBefore ? oldText : undefined,
        newText: existsAfter ? newText : undefined,
      });
    }
  }
}

function summarizeFileChanges(files: Iterable<NetFileChange>): TurnFileChange[] {
  const changes: TurnFileChange[] = [];
  for (const file of files) {
    if (file.existedBefore === false && !file.existsAfter) continue;
    if (
      file.existedBefore &&
      file.existsAfter &&
      file.oldText !== undefined &&
      file.oldText === file.newText
    ) {
      continue;
    }
    let kind: TurnFileChangeKind = "changed";
    if (file.existedBefore === false) kind = "added";
    if (file.existedBefore === true) kind = file.existsAfter ? "modified" : "deleted";
    changes.push({
      path: file.path,
      kind,
      ...(file.oldText !== undefined ? { oldText: file.oldText } : {}),
    });
  }
  return changes;
}

/** Render projections collapse consecutive tool calls, so prefer the ungrouped timeline. */
export function collectTurnFileChangesForBar(
  items: readonly StreamItem[],
  startIndex: number,
  rawItems?: readonly StreamItem[] | null,
  workspaceRoot?: string | null,
): TurnFileChange[] {
  if (!rawItems || rawItems === items)
    return collectTurnFileChanges(items, startIndex, workspaceRoot);
  const anchor = items[startIndex];
  if (!anchor) return [];
  const rawAnchorIndex = rawItems.findIndex((item) => item.id === anchor.id);
  return rawAnchorIndex < 0
    ? collectTurnFileChanges(items, startIndex, workspaceRoot)
    : collectTurnFileChanges(rawItems, rawAnchorIndex, workspaceRoot);
}

function confirmedToolFileChanges(data: AgentToolCallData): readonly ToolFileChange[] | undefined {
  const { detail, status } = data;
  if (status === "running" || status === "canceled") return;
  if (detail.type !== "edit" && detail.type !== "write") return;
  // On a partial failure, only explicit, committed file outcomes count.
  if (detail.fileChanges !== undefined) return detail.fileChanges;
  if (status !== "completed" || data.provider === "omp") return;
  if (detail.type === "write") return [{ path: detail.filePath, kind: "changed" }];
  if (
    detail.oldString !== undefined ||
    detail.newString !== undefined ||
    detail.unifiedDiff?.trim()
  ) {
    // Other providers can report edit snippets or a diff, but these aren't whole-file snapshots.
    return [{ path: detail.filePath, kind: "modified" }];
  }
  return undefined;
}

const WINDOWS_ROOT = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+(?:\/|$))/i;
// Multi-letter URI schemes cannot be confused with a Windows drive.
const URI_PATH = /^[a-z][a-z0-9+.-]+:\//i;

function normalizeChangePath(path: string): string | null {
  const unified = path.replace(/\\/g, "/");
  if (!unified.trim() || URI_PATH.test(unified.trimStart()) || unified.includes("\0")) return null;
  if (unified === "~" || unified.startsWith("~/")) return unified;

  let root = WINDOWS_ROOT.exec(unified)?.[0] ?? (unified.startsWith("/") ? "/" : "");
  const suffix = unified.slice(root.length);
  if (root && !root.endsWith("/")) root += "/";
  const parts: string[] = [];
  for (const part of suffix.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") {
      parts.push(part);
    } else if (parts.length > 0 && parts.at(-1) !== "..") {
      parts.pop();
    } else if (!root) {
      parts.push(part);
    }
  }
  return root + parts.join("/") || null;
}

function canonicalChangePath(path: string, root: string | null) {
  const normalized = normalizeChangePath(path);
  if (!normalized || normalized === "~" || normalized === "~/") return null;
  const absolute =
    root && !isAbsolutePath(normalized) && !normalized.startsWith("~/")
      ? normalizeChangePath(`${root.replace(/\/$/, "")}/${normalized}`)
      : normalized;
  if (!absolute || absolute.endsWith("/")) return null;
  const windows = WINDOWS_ROOT.test(absolute);
  const key = windows ? absolute.toLowerCase() : absolute;
  if (!root) return { key, path: absolute };
  const rootKey = windows ? root.toLowerCase() : root;
  if (key === rootKey) return null;
  const prefix = rootKey.endsWith("/") ? rootKey : `${rootKey}/`;
  return { key, path: key.startsWith(prefix) ? absolute.slice(prefix.length) : absolute };
}
