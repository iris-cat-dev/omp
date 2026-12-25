import { describe, expect, it } from "vitest";
import type { ToolCallDetail, ToolFileChange } from "@omp-desktop/protocol/agent-types";
import type { AgentToolCallItem, StreamItem } from "@/types/stream";
import { classifyForResolution } from "@/assistant-file-links/resolver";
import {
  collectTurnFileChanges,
  collectTurnFileChangesForBar,
  collectTurnFileLinks,
} from "./turn-file-changes";

const timestamp = new Date("2026-01-01T00:00:00Z");
let nextId = 0;

function toolCallItem(
  detail: ToolCallDetail,
  options?: {
    provider?: string;
    name?: string;
    status?: "running" | "completed" | "failed" | "canceled";
    turnId?: string;
  },
): AgentToolCallItem {
  const id = `tool-${nextId++}`;
  return {
    kind: "tool_call",
    id,
    turnId: options?.turnId ?? "turn-1",
    timestamp,
    payload: {
      source: "agent",
      data: {
        provider: options?.provider ?? "omp",
        callId: id,
        name: options?.name ?? detail.type,
        status: options?.status ?? "completed",
        error: null,
        detail,
      },
    },
  } as AgentToolCallItem;
}

function edit(...fileChanges: ToolFileChange[]): AgentToolCallItem {
  return toolCallItem({ type: "edit", filePath: fileChanges[0]!.path, fileChanges });
}

const messageItem = {
  kind: "assistant_message",
  id: "assistant-1",
  turnId: "turn-1",
  timestamp,
} as unknown as StreamItem;

const workspace = "/repo";

describe("collectTurnFileChanges", () => {
  it("uses completed file results and explicitly confirmed entries from a partially failed tool", () => {
    const detail = {
      type: "edit",
      filePath: "preview.txt",
      fileChanges: [{ path: "applied.txt", kind: "added" }],
    } satisfies ToolCallDetail;
    const items = [
      toolCallItem(detail, { status: "running" }),
      toolCallItem(detail, { status: "canceled" }),
      toolCallItem(detail, { status: "failed" }),
      toolCallItem({ type: "edit", filePath: "failed.ts", oldString: "a" }, { status: "failed" }),
      toolCallItem(
        { type: "write", filePath: "pending.ts" },
        { provider: "codex", status: "running" },
      ),
    ];
    expect(collectTurnFileChanges(items, 0)).toEqual([{ path: "applied.txt", kind: "added" }]);
    expect(collectTurnFileChanges(items.slice(0, 2), 0)).toEqual([]);
  });

  it("uses neutral changed for verified writes with no existence fact", () => {
    const items = [
      toolCallItem({
        type: "write",
        filePath: "./alias.ts",
        content: "not a verified after-snapshot",
        fileChanges: [{ path: "/repo/alias.ts", kind: "changed" }],
      }),
      toolCallItem({ type: "write", filePath: "legacy.ts" }, { provider: "codex" }),
      toolCallItem({ type: "write", filePath: "device://target", fileChanges: [] }),
      toolCallItem({ type: "write", filePath: "unverified.ts" }),
    ];
    expect(collectTurnFileChanges(items, 0, workspace)).toEqual([
      { path: "alias.ts", kind: "changed" },
      { path: "legacy.ts", kind: "changed" },
    ]);
  });

  it("keeps compatible provider edit details without treating snippets as snapshots or deletions", () => {
    const items = [
      toolCallItem(
        { type: "edit", filePath: "one.ts", oldString: "snippet" },
        { provider: "codex" },
      ),
      toolCallItem(
        { type: "edit", filePath: "two.ts", unifiedDiff: "a diff" },
        { provider: "antigravity" },
      ),
      toolCallItem({ type: "edit", filePath: "preview.ts", oldString: "snippet", fileChanges: [] }),
    ];
    expect(collectTurnFileChanges(items, 0)).toEqual([
      { path: "one.ts", kind: "modified" },
      { path: "two.ts", kind: "modified" },
    ]);
  });

  it("does not infer changes from shell commands, unknown names, or input-only patch DSL", () => {
    const items = [
      toolCallItem({ type: "shell", command: "rm -rf cache && touch *.ts", exitCode: 0 }),
      toolCallItem({ type: "shell", command: "touch one different; Remove-Item -Recurse dir" }),
      toolCallItem(
        { type: "unknown", input: { path: "maybe-a-dir" }, output: null },
        { name: "delete" },
      ),
      toolCallItem(
        { type: "unknown", input: { input: "[a.ts#0000]\nREM" }, output: null },
        { name: "edit" },
      ),
      toolCallItem({ type: "write", filePath: "xd://browser" }, { provider: "codex" }),
      edit({ path: "xd:/tool", kind: "changed" }),
    ];
    expect(collectTurnFileChanges(items, 0, workspace)).toEqual([]);
  });

  it("folds path aliases in order and removes files created then deleted in the turn", () => {
    const items = [
      edit({ path: "./temporary.ts", kind: "added", newText: "new" }),
      edit({ path: "src/../temporary.ts", kind: "modified", oldText: "new", newText: "updated" }),
      edit({ path: "/repo/temporary.ts", kind: "deleted", oldText: "updated" }),
    ];
    expect(collectTurnFileChanges(items, 0, workspace)).toEqual([]);
  });

  it("summarizes delete and recreate as a modification unless unchanged is proven", () => {
    const items = [
      edit(
        { path: "same.ts", kind: "deleted", oldText: "" },
        { path: "different.ts", kind: "deleted", oldText: "before" },
        { path: "unknown.ts", kind: "deleted", oldText: "before" },
      ),
      edit(
        { path: "same.ts", kind: "added", newText: "" },
        { path: "different.ts", kind: "added", newText: "after" },
        { path: "unknown.ts", kind: "added" },
      ),
    ];
    expect(collectTurnFileChanges(items, 0)).toEqual([
      { path: "different.ts", kind: "modified", oldText: "before" },
      { path: "unknown.ts", kind: "modified", oldText: "before" },
    ]);
  });

  it("uses the first and last whole-file snapshots and does not carry a stale after-snapshot", () => {
    const items = [
      edit(
        { path: "same.ts", kind: "modified", oldText: "original", newText: "original" },
        { path: "reverted.ts", kind: "modified", oldText: "original", newText: "intermediate" },
        { path: "unknown.ts", kind: "modified", oldText: "original", newText: "original" },
        { path: "deleted.ts", kind: "modified", oldText: "", newText: "modified" },
      ),
      edit(
        { path: "reverted.ts", kind: "modified", oldText: "intermediate", newText: "original" },
        { path: "unknown.ts", kind: "changed" },
        { path: "deleted.ts", kind: "deleted", oldText: "modified" },
      ),
    ];
    expect(collectTurnFileChanges(items, 0)).toEqual([
      { path: "unknown.ts", kind: "modified", oldText: "original" },
      { path: "deleted.ts", kind: "deleted", oldText: "" },
    ]);
  });

  it("folds explicit rename chains without counting transient paths or dropping snapshots", () => {
    const items = [
      edit({
        path: "/repo/middle.ts",
        sourcePath: "before.ts",
        kind: "renamed",
        oldText: "a",
        newText: "a",
      }),
      edit({
        path: "after.ts",
        sourcePath: "middle.ts",
        kind: "renamed",
        oldText: "a",
        newText: "a",
      }),
    ];
    expect(collectTurnFileChanges(items, 0, workspace)).toEqual([
      { path: "before.ts", kind: "deleted", oldText: "a" },
      { path: "after.ts", kind: "added" },
    ]);
  });

  it("uses POSIX case and path boundaries and keeps external paths absolute", () => {
    const items = [
      edit(
        { path: "/repo/src/a.ts", kind: "modified" },
        { path: "src/./a.ts", kind: "modified" },
        { path: "/Repo/src/a.ts", kind: "deleted" },
        { path: "/repo-sibling/a.ts", kind: "modified" },
        { path: "../repo-sibling/a.ts", kind: "modified" },
      ),
    ];
    expect(collectTurnFileChanges(items, 0, workspace)).toEqual([
      { path: "src/a.ts", kind: "modified" },
      { path: "/Repo/src/a.ts", kind: "deleted" },
      { path: "/repo-sibling/a.ts", kind: "modified" },
    ]);
  });

  it("normalizes Windows drive and UNC paths, retaining relative paths with no workspace root", () => {
    expect(
      collectTurnFileChanges(
        [
          edit(
            { path: "SRC\\win.ts", kind: "modified" },
            { path: "d:/repo/src/win.ts", kind: "modified" },
          ),
          edit({ path: "D:\\other\\out.ts", kind: "modified" }),
        ],
        0,
        "D:\\Repo",
      ),
    ).toEqual([
      { path: "SRC/win.ts", kind: "modified" },
      { path: "D:/other/out.ts", kind: "modified" },
    ]);
    expect(
      collectTurnFileChanges(
        [
          edit(
            { path: "a.ts", kind: "added" },
            { path: "//SERVER/SHARE/repo/a.ts", kind: "deleted" },
          ),
        ],
        0,
        "\\\\server\\share\\repo",
      ),
    ).toEqual([]);
    expect(collectTurnFileChanges([edit({ path: "./src\\rel.ts", kind: "added" })], 0)).toEqual([
      { path: "src/rel.ts", kind: "added" },
    ]);
  });

  it("includes tools on either side of the anchor without crossing canonical turn boundaries", () => {
    const oldTurn = toolCallItem(
      { type: "write", filePath: "old.ts" },
      { provider: "codex", turnId: "turn-0" },
    );
    const nextTurn = toolCallItem(
      { type: "write", filePath: "other.ts" },
      { provider: "codex", turnId: "turn-2" },
    );
    expect(
      collectTurnFileChanges(
        [
          oldTurn,
          edit({ path: "before.ts", kind: "modified" }),
          messageItem,
          edit({ path: "after.ts", kind: "modified" }),
          nextTurn,
        ],
        2,
      ),
    ).toEqual([
      { path: "before.ts", kind: "modified" },
      { path: "after.ts", kind: "modified" },
    ]);
  });
});

describe("reply file links", () => {
  it("uses only live destinations from preceding tools in this turn, not previews or other replies", () => {
    const relative = "dist/preview/MacNoEditor/release.zip";
    const earlier = { ...edit({ path: `/old/${relative}`, kind: "added" }), turnId: "turn-0" };
    const items = [
      earlier,
      edit({ path: `/deleted/${relative}`, kind: "deleted" }),
      toolCallItem({
        type: "write",
        filePath: relative,
        fileChanges: [{ path: `../project-b/${relative}`, kind: "changed" }],
      }),
      messageItem,
      edit({ path: `/later/${relative}`, kind: "modified" }),
    ];
    const turnFiles = collectTurnFileLinks(items, messageItem.id, workspace);
    expect(
      classifyForResolution(
        { href: relative, sourceType: "inline-code" },
        { workspaceRoot: workspace, turnFiles },
      ),
    ).toMatchObject({
      kind: "resolved",
      value: { kind: "file", target: { path: `/project-b/${relative}` } },
    });
  });

  it("uses only a unique successful external shell cwd and never counts a shell as a file change", () => {
    const build = toolCallItem({ type: "shell", command: "make package", cwd: "../project-b" });
    const failed = toolCallItem({ type: "shell", command: "make", cwd: "/other", exitCode: 1 });
    const items = [build, failed, messageItem];
    expect(collectTurnFileLinks(items, messageItem.id, workspace)?.shellCwd).toBe("/project-b");
    expect(collectTurnFileChanges(items, 2, workspace)).toEqual([]);
    const other = toolCallItem({ type: "shell", command: "make", cwd: "/other" });
    expect(
      collectTurnFileLinks([build, other, messageItem], messageItem.id, workspace),
    ).toBeUndefined();
  });
});

describe("collectTurnFileChangesForBar", () => {
  it("scans all ungrouped tool calls and anchors by the visible message ID", () => {
    const first = edit({ path: "/repo/a.ts", kind: "added" });
    const collapsed = [first, messageItem];
    const rawItems = [first, edit({ path: "./b.ts", kind: "added" }), messageItem];
    expect(collectTurnFileChangesForBar(collapsed, 1, rawItems, workspace)).toEqual([
      { path: "a.ts", kind: "added" },
      { path: "b.ts", kind: "added" },
    ]);
  });

  it("falls back to the visible scan when raw items are absent or missing the anchor", () => {
    const visible = [edit({ path: "/repo/a.ts", kind: "added" }), messageItem];
    const expected = [{ path: "a.ts", kind: "added" }];
    expect(collectTurnFileChangesForBar(visible, 1, undefined, workspace)).toEqual(expected);
    expect(collectTurnFileChangesForBar(visible, 1, visible.slice(0, 1), workspace)).toEqual(
      expected,
    );
  });
});
