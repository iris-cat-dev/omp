import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import pino from "pino";

import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { streamOmpCoreHistory, type OmpCapturedUserMessageEntry } from "./message-history.js";
import type { OmpAgentMessage } from "./rpc-types.js";
import { FakeOmp } from "./test-utils/fake-omp.js";
import { OMP_HISTORY_MAPPER_HOOKS } from "./history-hooks.js";
import {
  getOmpColdHistoryStats,
  readActiveOmpEntryChain,
  readOmpHistoryPage,
  streamOmpHistory,
} from "./history.js";
import { ompHistoryRuntimeSettings } from "./test-utils/history-sdk.js";
import { OmpSdkRuntime } from "./sdk-runtime.js";
import { OmpCliRuntime } from "./cli-runtime.js";
import { AgentManager } from "../../agent-manager.js";
import { buildProviderRegistry } from "../../provider-registry.js";
import { OmpAgentClient } from "./agent.js";
import { buildOmpToolIntentPrompt } from "./workflow-prompt.js";

async function collectHistory(
  messages: OmpAgentMessage[],
  userEntries: OmpCapturedUserMessageEntry[] = [],
): Promise<AgentStreamEvent[]> {
  const events: AgentStreamEvent[] = [];
  for await (const event of streamOmpCoreHistory(
    "omp",
    messages,
    userEntries,
    OMP_HISTORY_MAPPER_HOOKS,
  )) {
    events.push(event);
  }
  return events;
}

describe("OMP history mapper", () => {
  test("durable native history retains successful sandbox image metadata and suppresses failed projections", async () => {
    const generatedImages = [
      { path: ".qqbot-media/generated/01234567-abcd.png", mimeType: "image/png" },
    ];
    for (const isError of [false, true]) {
      const messages = [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "image",
              name: "generate_image",
              arguments: { subject: "A pixel" },
            },
          ],
          timestamp: 1,
        },
        {
          role: "toolResult",
          toolCallId: "image",
          toolName: "generate_image",
          content: [{ type: "text", text: generatedImages[0]!.path }],
          details: { generatedImagesSource: "omp-sandbox-image", generatedImages },
          isError,
          timestamp: 2,
        },
      ] as OmpAgentMessage[];
      const events = await collectHistory(messages);
      const completed = events
        .filter((event) => event.type === "timeline" && event.item.type === "tool_call")
        .at(-1);
      expect(completed).toMatchObject({
        type: "timeline",
        item: { status: isError ? "failed" : "completed" },
      });
      if (completed?.type !== "timeline" || completed.item.type !== "tool_call")
        throw new Error("Missing replay result");
      if (isError) expect(completed.item.metadata?.generatedImages).toBeUndefined();
      else
        expect(completed.item.metadata).toMatchObject({
          generatedImagesSource: "omp-sandbox-image",
          generatedImages,
        });
    }
  });
  test("reports an unavailable explicitly selected journal SDK instead of losing CLI history", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-missing-journal-"));
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, JSON.stringify({ type: "session", id: "root", cwd: dir }) + "\n");
    const runtimeSettings = { ompBackend: "cli" as const, ompSdkPath: join(dir, "missing-sdk") };
    const client = new OmpAgentClient({ logger: pino({ level: "silent" }), runtimeSettings });
    try {
      await expect(
        client.readHistoryPage({
          sessionFile,
          provider: "omp",
          epoch: "missing",
          timestamp: "2026-10-01T00:00:00Z",
          options: { direction: "tail" },
        }),
      ).rejects.toThrow("cold history requires its indexed journal module");
      const events: AgentStreamEvent[] = [];
      await expect(
        (async () => {
          for await (const event of streamOmpHistory({
            sessionFile,
            provider: "omp",
            runtimeSettings,
          }))
            events.push(event);
        })(),
      ).rejects.toThrow("including when using a standalone CLI runtime");
      expect(events).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each(["sdk", "cli"] as const)(
    "reads the selected %s client's journal through provider wrappers without starting a host",
    async (ompBackend) => {
      expect(process.env.OMP_DESKTOP_SDK_ROOT).toBeUndefined();
      const dir = mkdtempSync(join(tmpdir(), "omp-selected-journal-"));
      const sessionFile = join(dir, "parent.jsonl");
      const childFile = join(dir, "parent", "Worker.jsonl");
      const screenshot = {
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aShoAAAAASUVORK5CYII=",
        mimeType: "image/png",
      };
      mkdirSync(join(dir, "parent"));
      writeFileSync(
        sessionFile,
        [
          { type: "session", id: "root", cwd: dir },
          {
            type: "message",
            id: "prompt",
            parentId: "root",
            message: {
              role: "user",
              content: [
                { type: "text", text: "Selected root" },
                { type: "image", ...screenshot },
              ],
            },
          },
          {
            type: "message",
            id: "spawn",
            parentId: "prompt",
            message: {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "task",
                  name: "task",
                  arguments: { tasks: [{ task: "Inspect" }] },
                },
              ],
            },
          },
          {
            type: "message",
            id: "result",
            parentId: "spawn",
            message: {
              role: "toolResult",
              toolCallId: "task",
              toolName: "task",
              content: [{ type: "text", text: "Done" }],
              details: { results: [{ id: "Worker", exitCode: 0 }] },
            },
          },
          {
            type: "message",
            id: "off-branch",
            parentId: "root",
            message: { role: "user", content: "Excluded" },
          },
          { type: "model_usage", id: "usage", parentId: "off-branch", activeLeafId: "result" },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
      writeFileSync(
        childFile,
        [
          { type: "session", id: "child-root", cwd: dir },
          {
            type: "message",
            id: "answer",
            parentId: "child-root",
            message: { role: "assistant", content: [{ type: "text", text: "Real child journal" }] },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
      const sdkStart = vi
        .spyOn(OmpSdkRuntime.prototype, "startSession")
        .mockImplementation(async () => {
          throw new Error("History must not start an SDK host");
        });
      const cliStart = vi
        .spyOn(OmpCliRuntime.prototype, "startSession")
        .mockImplementation(async () => {
          throw new Error("History must not start a CLI runtime");
        });
      try {
        const logger = pino({ level: "silent" });
        const settings = { ...ompHistoryRuntimeSettings, ompBackend };
        const registry = buildProviderRegistry(logger, {
          runtimeSettings: { omp: settings, pi: settings, codex: settings },
        });
        for (const provider of ["omp", "pi", "codex"]) {
          const selectedClient = registry[provider]!.createClient(logger);
          const manager = new AgentManager({ logger, clients: { [provider]: selectedClient } });
          const client = manager.getRegisteredClient(provider)!;
          expect(client).toBe(selectedClient);
          expect(manager.getRegisteredClient("missing")).toBeUndefined();
          const page = await client.readHistoryPage!({
            sessionFile,
            provider,
            epoch: "selected",
            timestamp: "2026-10-01T00:00:00Z",
            options: { direction: "tail", limit: 0 },
          });
          expect(page.rows.map((row) => row.item)).toContainEqual(
            expect.objectContaining({
              type: "user_message",
              text: "Selected root",
              images: [screenshot],
            }),
          );
          expect(JSON.stringify(page.rows)).not.toContain("Excluded");
          const children: AgentStreamEvent[] = [];
          for await (const event of client.streamPersistedSubagentHistory!({
            sessionFile,
            provider,
          }))
            children.push(event);
          expect(children).toContainEqual(
            expect.objectContaining({
              type: "provider_subagent",
              provider,
              event: expect.objectContaining({
                type: "timeline",
                id: "Worker",
                item: expect.objectContaining({
                  type: "assistant_message",
                  text: "Real child journal",
                }),
              }),
            }),
          );
          expect(manager.listAgents()).toEqual([]);
        }
        expect(getOmpColdHistoryStats(sessionFile)?.entryEntriesParsed).toBeGreaterThan(0);
        expect(sdkStart).not.toHaveBeenCalled();
        expect(cliStart).not.toHaveBeenCalled();
        expect(process.env.OMP_DESKTOP_SDK_ROOT).toBeUndefined();
      } finally {
        sdkStart.mockRestore();
        cliStart.mockRestore();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("replayed native user records retain distinct client identities for identical prompts", async () => {
    const events = await collectHistory(
      [
        { role: "user", content: "same", clientMessageId: "first-client" },
        { role: "user", content: "same", clientMessageId: "second-client" },
      ],
      [
        { id: "first-native", text: "same" },
        { id: "second-native", text: "same" },
      ],
    );
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "user_message",
          text: "same",
          messageId: "first-native",
          clientMessageId: "first-client",
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "user_message",
          text: "same",
          messageId: "second-native",
          clientMessageId: "second-client",
        },
      },
    ]);
  });

  test("hides injected workflow directives in replayed user messages", async () => {
    const planPrompt = [
      "<system-directive>",
      "Plan mode active for this turn. The working tree and system are read-only: NEVER create, edit, delete, or rename files, and NEVER run state-changing commands. You may inspect with read-only tools. Produce or refine the requested plan only.",
      "</system-directive>",
      "",
      "draft the migration",
    ].join("\n");
    const standardPrompt = [
      "<system-directive>",
      "Plan mode is inactive for this turn. All earlier per-turn Plan mode directives have expired. Follow the current user request normally; working-tree changes are permitted subject to the active tool-approval policy.",
      "</system-directive>",
      "",
      "implement the migration",
    ].join("\n");

    const events = await collectHistory(
      [
        { role: "user", content: planPrompt },
        { role: "user", content: standardPrompt },
      ],
      [
        { id: "entry-plan", text: planPrompt },
        { id: "entry-standard", text: standardPrompt },
      ],
    );

    expect(events.map((event) => event.item)).toEqual([
      { type: "user_message", text: "draft the migration", messageId: "entry-plan" },
      { type: "user_message", text: "implement the migration", messageId: "entry-standard" },
    ]);
  });

  test("strips only exact Desktop intent directives through workflow wrappers", async () => {
    const originalDirective =
      "<system-directive>\nThe user's own instruction.\n</system-directive>\n\nkeep this";
    const prompts = [
      buildOmpToolIntentPrompt("draft the migration", "zh-CN"),
      buildOmpToolIntentPrompt("implement the migration", "en"),
      buildOmpToolIntentPrompt("/plan inspect only", "zh-CN"),
      buildOmpToolIntentPrompt("/goal ship safely", "en"),
      buildOmpToolIntentPrompt("/skill:browser", "zh-CN"),
      buildOmpToolIntentPrompt(`/skill:browser ${originalDirective}`, "zh-CN"),
      buildOmpToolIntentPrompt(originalDirective, "zh-CN"),
    ];
    const events = await collectHistory(prompts.map((content) => ({ role: "user", content })));
    expect(events.map((event) => event.item)).toEqual([
      { type: "user_message", text: "draft the migration" },
      { type: "user_message", text: "implement the migration" },
      { type: "user_message", text: "/plan inspect only" },
      { type: "user_message", text: "/goal ship safely" },
      { type: "user_message", text: "/skill:browser" },
      { type: "user_message", text: `/skill:browser ${originalDirective}` },
      { type: "user_message", text: originalDirective },
    ]);
  });

  test("retains native and fallback intent on completed history without inventing an active turn", async () => {
    const events = await collectHistory([
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "read",
            name: "read",
            intent: "  阅读原始文件。 ",
            arguments: { i: "ignored fallback", path: "source.ts" },
          },
          {
            type: "toolCall",
            id: "device",
            name: "write",
            arguments: {
              i: "Opening browser...",
              path: "xd://browser",
              content: '{"url":"https://example.com"}',
            },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "device",
        toolName: "write",
        content: [{ type: "text", text: "opened" }],
        details: {
          xdev: { mode: "execute", tool: "browser", args: { url: "https://example.com" } },
        },
      },
      {
        role: "toolResult",
        toolCallId: "read",
        toolName: "read",
        content: [{ type: "text", text: "source" }],
      },
    ]);
    const tools = events.flatMap((event) =>
      event.type === "timeline" && event.item.type === "tool_call" ? [event.item] : [],
    );
    expect(tools.map((item) => [item.callId, item.status, item.metadata])).toEqual([
      ["read", "running", { intent: "阅读原始文件" }],
      ["device", "running", { intent: "Opening browser" }],
      ["device", "completed", { intent: "Opening browser" }],
      ["read", "completed", { intent: "阅读原始文件" }],
    ]);
    expect(tools[0]?.detail).toMatchObject({ type: "read", filePath: "source.ts" });
    expect(tools[2]?.name).toBe("browser");
  });

  test("coalesces replayed subagent poll calls by target set", async () => {
    const events = await collectHistory([
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "poll-1",
            name: "subagent",
            arguments: { poll: ["job-a"] },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "poll-1",
        toolName: "subagent",
        content: [{ type: "text", text: "first poll" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "poll-2",
            name: "subagent",
            arguments: { poll: ["job-a"] },
          },
          {
            type: "toolCall",
            id: "poll-3",
            name: "subagent",
            arguments: { poll: ["job-b"] },
          },
          {
            type: "toolCall",
            id: "spawn-1",
            name: "subagent",
            arguments: { spawn: [{ task: "go" }] },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "poll-2",
        toolName: "subagent",
        content: [{ type: "text", text: "second poll" }],
      },
      {
        role: "toolResult",
        toolCallId: "poll-3",
        toolName: "subagent",
        content: [{ type: "text", text: "other poll" }],
      },
      {
        role: "toolResult",
        toolCallId: "spawn-1",
        toolName: "subagent",
        content: [{ type: "text", text: "spawned" }],
      },
    ]);

    expect(
      events.map((event) => (event.item.type === "tool_call" ? event.item.callId : null)),
    ).toEqual([
      "omp-poll:job-a",
      "omp-poll:job-a",
      "omp-poll:job-a",
      "omp-poll:job-b",
      "spawn-1",
      "omp-poll:job-a",
      "omp-poll:job-b",
      "spawn-1",
    ]);
  });

  test("absorbs replayed omp system-notice custom messages as synthetic tool calls", async () => {
    const notice = [
      "<system-notice>",
      "Background job DocsSmokeTwo has completed. Resume your work using the result below.",
      '<task-result id="DocsSmokeTwo" agent="explore" status="completed" duration="21.6s">',
      "<output>done</output>",
      "</task-result>",
      "</system-notice>",
    ].join("\n");

    await expect(
      collectHistory(
        [
          { role: "user", content: "first prompt" },
          { role: "custom", content: notice },
          { role: "user", content: "second prompt" },
        ],
        [
          { id: "entry-user-1", text: "first prompt" },
          { id: "entry-user-2", text: "second prompt" },
        ],
      ),
    ).resolves.toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "user_message",
          text: "first prompt",
          messageId: "entry-user-1",
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: "omp-notice:DocsSmokeTwo",
          name: "task_notification",
          status: "completed",
          detail: {
            type: "plain_text",
            label: "Background job DocsSmokeTwo completed",
            text: notice,
            icon: "wrench",
          },
          metadata: {
            synthetic: true,
            source: "omp_system_notice",
            taskId: "DocsSmokeTwo",
            subagentType: "explore",
            status: "completed",
          },
          error: null,
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "user_message",
          text: "second prompt",
          messageId: "entry-user-2",
        },
      },
    ]);
  });

  test("renders replayed IRC messages as synthetic tool-call blocks", async () => {
    const message = [
      "<irc>",
      "Incoming IRC message from agent NativeDefaultApply (reply to 15732a2de67fceec):",
      '<task-result id="NativeDefaultApply" agent="task" status="completed" duration="4.6s">',
      "<output>All assigned changes are submitted.</output>",
      "</task-result>",
      "</irc>",
    ].join("\n");

    const events = await collectHistory([{ role: "custom", content: message }]);

    expect(events).toMatchObject([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: expect.stringMatching(/^omp-irc:[0-9a-f]{12}$/),
          name: "irc_notification",
          status: "completed",
          detail: {
            type: "plain_text",
            label: "NativeDefaultApply completed",
            text: message,
            icon: "bot",
          },
          metadata: {
            synthetic: true,
            source: "omp_irc",
            sender: "NativeDefaultApply",
            taskId: "NativeDefaultApply",
            subagentType: "task",
            status: "completed",
          },
          error: null,
        },
      },
    ]);
  });

  test("renders replayed OMP advisor messages as synthetic tool-call blocks", async () => {
    await expect(
      collectHistory([
        {
          role: "custom",
          content: [
            {
              type: "text",
              text: '<advisory severity="blocker">Add an authorization check.</advisory>',
            },
          ],
          customType: "advisor",
          id: "advisor-message-1",
          display: true,
          details: {
            notes: [
              {
                note: "Add an authorization check.",
                severity: "blocker",
                advisor: "security",
              },
              { note: "Exercise the failure path.", severity: "concern" },
            ],
          },
        },
      ]),
    ).resolves.toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: "omp-advisor:advisor-message-1",
          name: "advisor",
          status: "completed",
          detail: {
            type: "plain_text",
            label: "Advisor · 2 notes · 1 blocker",
            text: "[blocker] [security] Add an authorization check.\n\n[concern] Exercise the failure path.",
            icon: "brain",
          },
          metadata: {
            synthetic: true,
            source: "omp_advisor",
            noteCount: 2,
            blockerCount: 1,
          },
          error: null,
        },
      },
    ]);
  });

  test("omits replayed hidden and skill prompt custom messages", async () => {
    await expect(
      collectHistory(
        [
          { role: "user", content: "first prompt" },
          { role: "custom", content: "hidden reminder", display: false },
          { role: "custom", content: "expanded skill instructions", customType: "skill-prompt" },
          { role: "custom", content: "visible explicit custom", display: true },
          { role: "custom", content: "visible legacy custom" },
          {
            role: "assistant",
            content: [{ type: "text", text: "assistant reply" }],
            responseId: "assistant-history",
          },
        ],
        [{ id: "entry-user-1", text: "first prompt" }],
      ),
    ).resolves.toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "user_message",
          text: "first prompt",
          messageId: "entry-user-1",
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "assistant_message", text: "visible explicit custom" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "assistant_message", text: "visible legacy custom" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "assistant_message",
          text: "assistant reply",
          messageId: "assistant-history",
        },
      },
    ]);
  });

  test("replays todo snapshots while suppressing raw todo tool calls", async () => {
    await expect(
      collectHistory([
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "todo-1",
              name: "todo",
              arguments: { op: "view" },
            },
          ],
        },
        {
          role: "toolResult",
          toolCallId: "todo-1",
          toolName: "todo",
          content: [{ type: "text", text: "todos" }],
          details: {
            phases: [
              {
                name: "Implementation",
                tasks: [
                  { content: "Locate submit path", status: "completed" },
                  { content: "Add directory check", status: "in_progress" },
                ],
              },
            ],
          },
        },
      ]),
    ).resolves.toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "todo",
          items: [
            {
              text: "Locate submit path",
              status: "completed",
              completed: true,
              phase: { name: "Implementation", index: 0 },
            },
            {
              text: "Add directory check",
              status: "in_progress",
              completed: false,
              phase: { name: "Implementation", index: 0 },
            },
          ],
        },
      },
    ]);
  });

  test("replays task tool results as static sub-agent details", async () => {
    await expect(
      collectHistory([
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "task-1",
              name: "task",
              arguments: { agent: "explore", description: "Inspect files" },
            },
          ],
        },
        {
          role: "toolResult",
          toolCallId: "task-1",
          toolName: "task",
          content: [
            {
              type: "text",
              text: "done\ntranscript: /tmp/omp-task/Explore.jsonl",
            },
          ],
        },
      ]),
    ).resolves.toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: "task-1",
          name: "task",
          status: "running",
          detail: {
            type: "sub_agent",
            subAgentType: "explore",
            description: "Inspect files",
            log: "",
          },
          error: null,
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: "task-1",
          name: "task",
          status: "completed",
          detail: {
            type: "sub_agent",
            subAgentType: "explore",
            description: "Inspect files",
            childSessionId: "/tmp/omp-task/Explore.jsonl",
            log: "done\ntranscript: /tmp/omp-task/Explore.jsonl",
          },
          error: null,
        },
      },
    ]);
  });
  test("replays OMP 17 xd writes as the executed inner tool", async () => {
    const events = await collectHistory([
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "xd-write-call",
            name: "write",
            arguments: {
              path: "xd://browser",
              content: '{"action":"open","name":"docs","url":"https://example.com"}',
            },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "xd-write-call",
        toolName: "write",
        content: [{ type: "text", text: "Opened Example Domain" }],
        details: {
          xdev: {
            tool: "browser",
            mode: "execute",
            args: { action: "open", name: "docs", url: "https://example.com" },
            inner: { action: "open", name: "docs", url: "https://example.com" },
          },
        },
      } as OmpAgentMessage,
    ]);

    expect(events.at(-1)).toMatchObject({
      item: {
        type: "tool_call",
        callId: "xd-write-call",
        name: "browser",
        status: "completed",
        detail: {
          type: "unknown",
          input: { action: "open", name: "docs", url: "https://example.com" },
          output: {
            content: [{ type: "text", text: "Opened Example Domain" }],
            details: {
              action: "open",
              name: "docs",
              url: "https://example.com",
            },
          },
        },
      },
    });
  });

  test("re-materializes direct and xd native images from disk history after temporary cleanup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-native-history-"));
    const sessionFile = join(dir, "session.jsonl");
    const blobDir = join(dir, "blobs");
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aShoAAAAASUVORK5CYII=";
    const bytes = Buffer.from(data, "base64");
    const nativePath = join(dir, "native-temp.png");
    const previewPath = join(
      blobDir,
      "generated-images",
      `${createHash("sha256").update(bytes).digest("hex")}.png`,
    );
    const imageDetails = {
      provider: "openai",
      model: "native-image-model",
      imageCount: 1,
      imagePaths: [nativePath],
      images: [{ data, mimeType: "image/png" }],
    };
    const messages: OmpAgentMessage[] = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "direct-image",
            name: "generate_image",
            arguments: { subject: "fox" },
          },
          {
            type: "toolCall",
            id: "xd-image",
            name: "write",
            arguments: {
              path: "xd://generate_image",
              content: '{"subject":"fox"}',
            },
          },
          {
            type: "toolCall",
            id: "failed-image",
            name: "generate_image",
            arguments: { subject: "fox" },
          },
          {
            type: "toolCall",
            id: "empty-image",
            name: "generate_image",
            arguments: { subject: "fox" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "direct-image",
        toolName: "generate_image",
        content: [],
        details: imageDetails,
      },
      {
        role: "toolResult",
        toolCallId: "xd-image",
        toolName: "write",
        content: [],
        details: {
          xdev: {
            tool: "generate_image",
            mode: "execute",
            args: { subject: "fox" },
            inner: imageDetails,
          },
        },
      },
      {
        role: "toolResult",
        toolCallId: "failed-image",
        toolName: "generate_image",
        isError: true,
        content: [{ type: "text", text: "Provider failed" }],
        details: imageDetails,
      },
      {
        role: "toolResult",
        toolCallId: "empty-image",
        toolName: "generate_image",
        content: [],
        details: { imageCount: 0, imagePaths: [], images: [] },
      },
    ];
    try {
      writeFileSync(nativePath, bytes);
      writeFileSync(
        sessionFile,
        [
          { type: "session", id: "root", parentId: null },
          ...messages.map((message, index) => ({
            type: "message",
            id: `message-${index}`,
            parentId: index === 0 ? "root" : `message-${index - 1}`,
            message,
          })),
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n"),
      );
      const first: AgentStreamEvent[] = [];
      for await (const event of streamOmpHistory({
        sessionFile,
        provider: "omp",
        blobDir,
        runtimeSettings: ompHistoryRuntimeSettings,
      }))
        first.push(event);
      const toolItems = first.flatMap((event) =>
        event.type === "timeline" && event.item.type === "tool_call" ? [event.item] : [],
      );
      expect(
        toolItems.find((item) => item.callId === "xd-image" && item.status === "running"),
      ).toMatchObject({
        name: "generate_image",
        detail: { type: "plain_text" },
      });
      for (const callId of ["direct-image", "xd-image"]) {
        expect(
          toolItems.find((item) => item.callId === callId && item.status === "completed"),
        ).toMatchObject({
          name: "generate_image",
          detail: { preview: { type: "image", source: previewPath, mimeType: "image/png" } },
        });
      }
      const failed = toolItems.find(
        (item) => item.callId === "failed-image" && item.status === "failed",
      );
      expect(failed).toMatchObject({ status: "failed", detail: { type: "plain_text" } });
      expect(failed?.detail).not.toHaveProperty("preview");
      const empty = toolItems.find(
        (item) => item.callId === "empty-image" && item.status === "completed",
      );
      expect(empty).toMatchObject({ status: "completed", detail: { type: "plain_text" } });
      expect(empty?.detail).not.toHaveProperty("preview");
      expect(readFileSync(previewPath)).toEqual(bytes);
      rmSync(nativePath);
      rmSync(previewPath);
      const replay: AgentStreamEvent[] = [];
      for await (const event of streamOmpHistory({
        sessionFile,
        provider: "omp",
        blobDir,
        runtimeSettings: ompHistoryRuntimeSettings,
      }))
        replay.push(event);
      expect(replay).toEqual(first);
      expect(readFileSync(previewPath)).toEqual(bytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("replays screenshot bytes and stable user IDs from disk without a runtime session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-image-history-"));
    const sessionFile = join(dir, "session.jsonl");
    const screenshot = {
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aShoAAAAASUVORK5CYII=",
      mimeType: "image/png",
    };
    const secondImage = {
      data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      mimeType: "image/gif",
    };
    const blobDir = join(dir, "blobs");
    mkdirSync(blobDir);
    const screenshotBytes = Buffer.from(screenshot.data, "base64");
    const hash = createHash("sha256").update(screenshotBytes).digest("hex");
    writeFileSync(join(blobDir, hash), screenshotBytes);
    try {
      writeFileSync(
        sessionFile,
        [
          { type: "session", id: "root", parentId: null },
          {
            type: "message",
            id: "user-text-image",
            parentId: "root",
            message: {
              role: "user",
              content: [
                { type: "text", text: "Compare these screenshots" },
                { type: "image", ...screenshot, data: `blob:sha256:${hash}` },
                { type: "text", text: "Keep the original bytes" },
                { type: "image", ...secondImage },
              ],
            },
          },
          {
            type: "message",
            id: "user-image-only",
            parentId: "user-text-image",
            message: {
              role: "user",
              content: [{ type: "image", ...screenshot, data: `blob:sha256:${hash}` }],
            },
          },
          {
            type: "message",
            id: "user-text-only",
            parentId: "user-image-only",
            message: { role: "user", content: "Continue" },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n"),
      );

      const events: AgentStreamEvent[] = [];
      for await (const event of streamOmpHistory({
        sessionFile,
        provider: "omp",
        blobDir,
        runtimeSettings: ompHistoryRuntimeSettings,
      })) {
        events.push(event);
      }
      expect(events.flatMap((event) => (event.type === "timeline" ? [event.item] : []))).toEqual([
        {
          type: "user_message",
          text: "Compare these screenshots\n\nKeep the original bytes",
          images: [screenshot, secondImage],
          messageId: "user-text-image",
        },
        {
          type: "user_message",
          text: "",
          images: [screenshot],
          messageId: "user-image-only",
        },
        { type: "user_message", text: "Continue", messageId: "user-text-only" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps readable cold history and prompt identities across damaged message bodies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-damaged-history-"));
    const sessionFile = join(dir, "session.jsonl");
    const messages = [
      { role: "user", content: "first prompt" },
      { role: "assistant", content: null },
      { role: "user", content: { unexpected: true } },
      { role: "custom", content: null },
      { role: "user", content: [null, { type: "text", text: "next prompt" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "answer" },
          null,
          { type: "toolCall", id: "tool", name: "constructor", arguments: {} },
        ],
      },
      { role: "toolResult", toolCallId: "tool", toolName: "constructor", content: [] },
      { role: "assistant", content: "plain text reply" },
    ];
    const journal = [
      { type: "session", id: "root", cwd: dir },
      ...messages.map((message, index) => ({
        type: "message",
        id: `entry-${index}`,
        parentId: index ? `entry-${index - 1}` : "root",
        message,
      })),
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    try {
      writeFileSync(sessionFile, journal);
      const client = new OmpAgentClient({
        logger: pino({ level: "silent" }),
        runtimeSettings: ompHistoryRuntimeSettings,
      });
      const input = {
        sessionFile,
        provider: "omp" as const,
        epoch: "damaged-history",
        timestamp: "2026-10-01T00:00:00Z",
        options: { direction: "tail" as const, limit: 0 },
      };
      const page = await client.readHistoryPage(input);
      expect(page.rows.map((row) => row.item)).toMatchObject([
        { type: "user_message", text: "first prompt", messageId: "entry-0" },
        { type: "user_message", text: "next prompt", messageId: "entry-4" },
        { type: "assistant_message", text: "answer", messageId: "omp-history-assistant-2" },
        { type: "tool_call", name: "constructor", callId: "tool", status: "running" },
        { type: "tool_call", name: "constructor", callId: "tool", status: "completed" },
        { type: "assistant_message", text: "plain text reply" },
      ]);
      const prompts = await client.readHistoryPage({ ...input, onlyUserMessages: true });
      expect(prompts.epoch).toBe(page.epoch);
      expect(prompts.rows).toEqual(page.rows.slice(0, 2));
      expect(readFileSync(sessionFile, "utf8")).toBe(journal);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads only the canonical ranges of a projected tool page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-interleaved-history-"));
    const sessionFile = join(dir, "session.jsonl");
    try {
      const calls = ["a", "b"];
      const entries = [
        { type: "session", id: "root" },
        {
          type: "message",
          id: "calls",
          parentId: "root",
          message: {
            role: "assistant",
            content: calls.map((id) => ({
              type: "toolCall", id, name: "bash", arguments: { command: "pwd" },
            })),
          },
        },
        ...calls.map((id, i) => ({
          type: "message",
          id,
          parentId: i ? "a" : "calls",
          message: {
            role: "toolResult",
            toolCallId: id,
            toolName: "bash",
            content: [{ type: "text", text: id }],
            isError: false,
          },
        })),
      ];
      writeFileSync(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      const client = new OmpAgentClient({
        logger: pino({ level: "silent" }),
        runtimeSettings: ompHistoryRuntimeSettings,
      });
      const input = {
        sessionFile,
        provider: "omp" as const,
        epoch: "tool-page",
        timestamp: "2026-10-01T00:00:00Z",
        projection: "projected" as const,
      };
      const { epoch } = await client.readHistoryPage({
        ...input, options: { direction: "tail", limit: 1 },
      });
      const pages = [["after", 0, [1, 3]], ["before", 5, [2, 4]]] as const;
      for (const [direction, cursorSeq, expected] of pages) {
        const before = getOmpColdHistoryStats(sessionFile)!.pageEntriesParsed;
        const page = await client.readHistoryPage({
          ...input,
          options: { direction, cursor: { epoch, seq: cursorSeq, contentVersion: 0 }, limit: 1 },
        });
        expect(page.rows.map((row) => row.seq)).toEqual(expected);
        // Both the running row and result need the same assistant call body.
        expect(getOmpColdHistoryStats(sessionFile)!.pageEntriesParsed - before).toBe(2);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("replays partial attachment loss without changing journal identities or cached page counts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-missing-image-history-"));
    const sessionFile = join(dir, "session.jsonl");
    const blobDir = join(dir, "blobs");
    const screenshot = {
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aShoAAAAASUVORK5CYII=",
      mimeType: "image/png",
    };
    const inlineImage = {
      data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      mimeType: "image/gif",
    };
    const screenshotBytes = Buffer.from(screenshot.data, "base64");
    const missingBytes = Buffer.from(inlineImage.data, "base64");
    const healthyHash = createHash("sha256").update(screenshotBytes).digest("hex");
    const missingHash = createHash("sha256").update(missingBytes).digest("hex");
    const journalContent = [
      { type: "session", id: "root", parentId: null },
      {
        type: "message",
        id: "user-mixed",
        parentId: "root",
        message: {
          role: "user",
          clientMessageId: "client-mixed",
          content: [
            { type: "text", text: "Before the screenshots" },
            { type: "image", ...screenshot, data: `blob:sha256:${healthyHash}` },
            { type: "text", text: "Between the screenshots" },
            { type: "image", ...inlineImage, data: `blob:sha256:${missingHash}` },
            { type: "text", text: "After the screenshots" },
            { type: "image", ...inlineImage },
          ],
        },
      },
      {
        type: "message",
        id: "user-image-only",
        parentId: "user-mixed",
        message: {
          role: "user",
          clientMessageId: "client-image-only",
          content: [{ type: "image", ...inlineImage, data: `blob:sha256:${missingHash}` }],
        },
      },
      {
        type: "message",
        id: "user-after",
        parentId: "user-image-only",
        message: { role: "user", content: "Continue", clientMessageId: "client-after" },
      },
      {
        type: "message",
        id: "assistant-after",
        parentId: "user-after",
        message: {
          role: "assistant",
          responseId: "response-after",
          content: [{ type: "text", text: "Conversation continues" }],
        },
      },
    ].map((entry) => JSON.stringify(entry)).join("\n");
    const client = new OmpAgentClient({
      logger: pino({ level: "silent" }),
      runtimeSettings: ompHistoryRuntimeSettings,
    });
    const pageInput = {
      sessionFile,
      blobDir,
      provider: "omp" as const,
      epoch: "attachment-loss",
      timestamp: "2026-10-01T00:00:00Z",
      options: { direction: "tail" as const, limit: 0 },
    };
    try {
      mkdirSync(blobDir);
      writeFileSync(join(blobDir, healthyHash), screenshotBytes);
      writeFileSync(join(blobDir, missingHash), missingBytes);
      writeFileSync(sessionFile, journalContent);
      const before = await client.readHistoryPage(pageInput);
      expect(before.rows.map((row) => row.item)).toMatchObject([
        { type: "user_message", images: [screenshot, inlineImage, inlineImage] },
        { type: "user_message", images: [inlineImage] },
        { type: "user_message", text: "Continue" },
        { type: "assistant_message", text: "Conversation continues" },
      ]);
      const catalogEntriesParsed = getOmpColdHistoryStats(sessionFile)!.catalogEntriesParsed;
      rmSync(join(blobDir, missingHash));

      const page = await client.readHistoryPage(pageInput);
      expect(page.epoch).toBe(before.epoch);
      expect(page.window).toEqual(before.window);
      expect(page.rows.map((row) => row.seq)).toEqual(before.rows.map((row) => row.seq));
      expect(getOmpColdHistoryStats(sessionFile)!.catalogEntriesParsed).toBe(catalogEntriesParsed);
      const events: AgentStreamEvent[] = [];
      for await (const event of streamOmpHistory({
        sessionFile,
        blobDir,
        provider: "omp",
        runtimeSettings: ompHistoryRuntimeSettings,
      })) {
        events.push(event);
      }
      const items = events.flatMap((event) =>
        event.type === "timeline" ? [event.item] : [],
      );
      expect(page.rows.map((row) => row.item)).toEqual(items);
      expect(items).toEqual([
        {
          type: "user_message",
          text: expect.stringMatching(/image.*unavailable/i),
          images: [screenshot, inlineImage],
          messageId: "user-mixed",
          clientMessageId: "client-mixed",
        },
        {
          type: "user_message",
          text: expect.stringMatching(/image.*unavailable/i),
          messageId: "user-image-only",
          clientMessageId: "client-image-only",
        },
        {
          type: "user_message",
          text: "Continue",
          messageId: "user-after",
          clientMessageId: "client-after",
        },
        {
          type: "assistant_message",
          text: "Conversation continues",
          messageId: "response-after",
        },
      ]);
      expect(items[0]).toMatchObject({
        text: expect.stringMatching(
          /Before the screenshots[\s\S]*Between the screenshots[\s\S]*image.*unavailable[\s\S]*After the screenshots/i,
        ),
      });
      expect(readFileSync(sessionFile, "utf8")).toBe(journalContent);
      expect(readFileSync(join(blobDir, healthyHash))).toEqual(screenshotBytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("replays submitted Markdown as a separate card through the cold history page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-plan-history-"));
    const sessionFile = join(dir, "session.jsonl");
    const review = {
      id: "review",
      title: "Migration",
      path: "local://migration-plan.md",
      markdown: "# Migration\n\n- Back up first\n",
    };
    const entries = [
      { type: "session", id: "root", parentId: null },
      {
        type: "message",
        id: "chat",
        parentId: "root",
        message: { role: "assistant", content: [{ type: "text", text: "Here is my approach." }] },
      },
      { type: "custom", customType: "desktop-plan-review", id: "proposal", parentId: "chat", data: review },
      { type: "custom", customType: "desktop-plan-review-resolved", id: "decision", parentId: "proposal", data: { reviewId: review.id } },
    ];
    const client = new OmpAgentClient({
      logger: pino({ level: "silent" }),
      runtimeSettings: ompHistoryRuntimeSettings,
    });
    try {
      writeFileSync(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n"));
      const page = await client.readHistoryPage({
        sessionFile,
        provider: "omp",
        epoch: "plan",
        timestamp: "2026-10-01T00:00:00Z",
        options: { direction: "tail", limit: 2 },
      });
      expect(page.rows.map((row) => row.item)).toMatchObject([
        { type: "assistant_message", text: "Here is my approach." },
        {
          type: "tool_call",
          callId: review.id,
          status: "completed",
          detail: { type: "plan", text: review.markdown, title: review.title, path: review.path },
        },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("replays image-only records from a cold journal when the blob directory is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-missing-blob-dir-"));
    const sessionFile = join(dir, "session.jsonl");
    const blobDir = join(dir, "missing-blobs");
    const blobRef = `blob:sha256:${"0".repeat(64)}`;
    const journalContent = [
      { type: "session", id: "root", parentId: null },
      {
        type: "message",
        id: "user-image-only",
        parentId: "root",
        message: {
          role: "user",
          clientMessageId: "client-image-only",
          content: [{ type: "image", data: blobRef, mimeType: "image/png" }],
        },
      },
      {
        type: "message",
        id: "assistant-after",
        parentId: "user-image-only",
        message: {
          role: "assistant",
          responseId: "response-after",
          content: [{ type: "text", text: "Still replayed" }],
        },
      },
    ].map((entry) => JSON.stringify(entry)).join("\n");
    const client = new OmpAgentClient({
      logger: pino({ level: "silent" }),
      runtimeSettings: ompHistoryRuntimeSettings,
    });
    try {
      writeFileSync(sessionFile, journalContent);
      const page = await client.readHistoryPage({
        sessionFile,
        blobDir,
        provider: "omp",
        epoch: "missing-directory",
        timestamp: "2026-10-01T00:00:00Z",
        options: { direction: "tail", limit: 0 },
      });
      const events: AgentStreamEvent[] = [];
      for await (const event of streamOmpHistory({
        sessionFile,
        blobDir,
        provider: "omp",
        runtimeSettings: ompHistoryRuntimeSettings,
      })) {
        events.push(event);
      }
      const items = events.flatMap((event) => event.type === "timeline" ? [event.item] : []);
      expect(page.rows.map((row) => row.item)).toEqual(items);
      expect(items).toEqual([
        {
          type: "user_message",
          text: expect.stringMatching(/image.*unavailable/i),
          messageId: "user-image-only",
          clientMessageId: "client-image-only",
        },
        { type: "assistant_message", text: "Still replayed", messageId: "response-after" },
      ]);
      expect(page.window).toEqual({ minSeq: 1, maxSeq: 2, nextSeq: 3 });
      expect(readFileSync(sessionFile, "utf8")).toBe(journalContent);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each(["stream", "page"] as const)(
    "rejects unexpected image blob I/O errors during %s replay",
    async (mode) => {
      const dir = mkdtempSync(join(tmpdir(), "omp-blob-directory-error-"));
      const sessionFile = join(dir, "session.jsonl");
      const blobDir = join(dir, "blobs");
      const hash = "0".repeat(64);
      const journalContent = [
        { type: "session", id: "root", parentId: null },
        {
          type: "message",
          id: "user-image-only",
          parentId: "root",
          message: {
            role: "user",
            content: [{ type: "image", data: `blob:sha256:${hash}`, mimeType: "image/png" }],
          },
        },
      ].map((entry) => JSON.stringify(entry)).join("\n");
      const client = new OmpAgentClient({
        logger: pino({ level: "silent" }),
        runtimeSettings: ompHistoryRuntimeSettings,
      });
      try {
        mkdirSync(join(blobDir, hash), { recursive: true });
        writeFileSync(sessionFile, journalContent);
        const replay = mode === "page"
          ? client.readHistoryPage({
              sessionFile,
              blobDir,
              provider: "omp",
              epoch: "unexpected-io",
              timestamp: "2026-10-01T00:00:00Z",
              options: { direction: "tail", limit: 0 },
            })
          : (async () => {
              for await (const event of streamOmpHistory({
                sessionFile,
                blobDir,
                provider: "omp",
                runtimeSettings: ompHistoryRuntimeSettings,
              })) {
                throw new Error(`Unexpected ${event.type} event before the blob read failed`);
              }
            })();
        await expect(replay).rejects.toMatchObject({ code: "EISDIR" });
        expect(readFileSync(sessionFile, "utf8")).toBe(journalContent);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("replays one indexed branch snapshot across large entries and concurrent appends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-history-snapshot-"));
    const sessionFile = join(dir, "session.jsonl");
    const header = { type: "session", id: "root" };
    const prompt = { type: "message", id: "prompt", parentId: "root", text: "original" };
    const offBranch = { ...prompt, id: "other", text: "y".repeat(8192) };
    const output = { ...prompt, id: "output", parentId: "prompt", text: "x".repeat(1100000) };
    const answer = { ...prompt, id: "answer", parentId: "output" };
    const followup = { ...prompt, id: "followup", parentId: "answer" };
    const journal = (entries: unknown[]) =>
      entries.map((entry) => JSON.stringify(entry) + "\n").join("");
    const original = [header, prompt, offBranch, output, answer];
    try {
      writeFileSync(sessionFile, journal(original));
      const replay = await readActiveOmpEntryChain(
        sessionFile,
        undefined,
        () => writeFileSync(sessionFile, journal([followup]), { flag: "a" }),
        ompHistoryRuntimeSettings,
      );
      expect(replay).toEqual([prompt, output, answer]);
      await expect(
        readActiveOmpEntryChain(sessionFile, undefined, undefined, ompHistoryRuntimeSettings),
      ).resolves.toEqual([prompt, output, answer, followup]);

      // A rewrite with the same IDs and lengths must not silently substitute history
      // from a different revision into the captured branch.
      await expect(
        readActiveOmpEntryChain(
          sessionFile,
          undefined,
          () =>
            writeFileSync(
              sessionFile,
              journal([
                header,
                { ...prompt, text: "modified" },
                offBranch,
                output,
                answer,
                followup,
              ]),
            ),
          ompHistoryRuntimeSettings,
        ),
      ).rejects.toThrow("Session entry prompt source version is stale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each(["complete", "dropped", "paused"])(
    "retains the last %s goal snapshot and replays legacy clears in both history paths",
    async (status) => {
      const dir = mkdtempSync(join(tmpdir(), "omp-goal-history-"));
      const sessionFile = join(dir, "session.jsonl");
      const timestamp = "2026-10-01T00:00:00.000Z";
      const input = {
        sessionFile,
        provider: "omp" as const,
        runtimeSettings: ompHistoryRuntimeSettings,
        epoch: "goal",
        timestamp,
        options: { direction: "tail" as const, limit: 10 },
      };
      const goal = {
        id: "goal-1",
        objective: "Ship",
        status,
        iterations: 3,
        tokensUsed: 123,
        updatedAt: Date.parse(timestamp),
      };
      const snapshot = {
        type: "mode_change",
        id: "snapshot",
        parentId: "root",
        mode: status === "complete" ? "goal" : "goal_paused",
        data: { goal },
      };
      const reset = { type: "mode_change", id: "reset", parentId: "snapshot", mode: "none" };
      try {
        writeFileSync(
          sessionFile,
          [{ type: "session", id: "root" }, snapshot].map((e) => JSON.stringify(e) + "\n").join(""),
        );
        const before = await readOmpHistoryPage(input);
        expect(before.rows).toMatchObject([
          {
            item: {
              name: "omp_goal_updated",
              callId: "omp-goal:goal-1",
              metadata: {
                goalStatus: status,
                goalObjective: "Ship",
                goalIterations: 3,
                goalTokensUsed: 123,
                goalUpdatedAt: timestamp,
              },
            },
          },
        ]);
        writeFileSync(sessionFile, JSON.stringify(reset) + "\n", { flag: "a" });
        const after = await readOmpHistoryPage(input);
        const streamed = [];
        for await (const event of streamOmpHistory(input)) {
          if (event.type === "timeline") streamed.push(event.item);
        }
        expect(after.rows.map((row) => row.item)).toEqual(streamed);
        expect(streamed).toEqual([
          before.rows[0]!.item,
          ...(status === "paused"
            ? [expect.objectContaining({ detail: expect.objectContaining({ text: "OMP goal cleared." }) })]
            : []),
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("maps only the active JSONL chain while hiding internal control records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-history-"));
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(
      sessionFile,
      [
        { type: "session", id: "root", parentId: null },
        {
          type: "message",
          id: "user-old",
          parentId: "root",
          message: { role: "user", content: "old branch" },
        },
        {
          type: "message",
          id: "assistant-old",
          parentId: "user-old",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "old answer" }],
          },
        },
        {
          type: "session_init",
          id: "init-active",
          parentId: "root",
          systemPrompt: "must stay hidden",
        },
        {
          type: "message",
          id: "system-active",
          parentId: "init-active",
          message: { role: "system", content: "secret system prompt" },
        },
        {
          type: "message",
          id: "user-active",
          parentId: "system-active",
          message: { role: "user", content: "active branch" },
        },
        {
          type: "model_usage",
          id: "usage-active",
          parentId: "user-active",
          purpose: "memory",
          role: "memory",
          api: "openai-codex-responses",
          provider: "openai-codex",
          model: "gpt-6-astra",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
          stopReason: "stop",
        },
        {
          type: "compaction",
          id: "compact-active",
          parentId: "usage-active",
          timestamp: "2026-08-01T12:00:00.000Z",
          tokensBefore: 1234,
        },
        {
          type: "title",
          id: "title-control",
          parentId: "compact-active",
          title: "Updated title",
        },
        {
          type: "custom",
          customType: "tool_execution_start",
          id: "custom-control",
          parentId: "title-control",
          data: { toolName: "task" },
        },
        {
          type: "tool_execution_start",
          id: "tool-control",
          parentId: "custom-control",
          command: "secret internal command",
        },
        {
          type: "credential_pin",
          id: "credential-control",
          parentId: "tool-control",
          credentialId: "must stay hidden",
        },
        {
          type: "ttsr_injection",
          id: "ttsr-control",
          parentId: "credential-control",
          text: "must stay hidden",
        },
        {
          type: "custom_message",
          id: "custom-message-control",
          parentId: "ttsr-control",
          content: "<system-reminder>must stay hidden</system-reminder>",
        },
        {
          type: "service_tier_change",
          id: "service-tier-control",
          parentId: "custom-message-control",
          serviceTier: "priority",
        },
        {
          type: "mode_change",
          id: "retired-goal",
          parentId: "service-tier-control",
          mode: "goal",
          data: { goal: { objective: "Not a visible chat message" } },
        },
        {
          type: "mode_change",
          id: "cleared-goal",
          parentId: "retired-goal",
          mode: "none",
        },
        {
          type: "future_control",
          id: "unknown-active",
          parentId: "cleared-goal",
          secret: "must not stringify",
        },
        {
          type: "message",
          id: "developer-active",
          parentId: "unknown-active",
          message: { role: "developer", content: "developer note" },
        },
        {
          type: "message",
          id: "assistant-active",
          parentId: "developer-active",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "active answer" }],
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n"),
    );
    const originalContent = readFileSync(sessionFile);

    const events: AgentStreamEvent[] = [];
    for await (const event of streamOmpHistory({
      sessionFile,
      provider: "omp",
      runtimeSettings: ompHistoryRuntimeSettings,
    })) {
      events.push(event);
    }
    expect(events.map((event) => event.item)).toEqual([
      { type: "user_message", text: "active branch", messageId: "user-active" },
      { type: "compaction", status: "completed", preTokens: 1234 },
      {
        type: "assistant_message",
        text: "[future_control] Unsupported history record",
      },
      {
        type: "assistant_message",
        text: "active answer",
        messageId: "omp-history-assistant-1",
      },
    ]);
    expect(events[1]).toMatchObject({ timestamp: "2026-08-01T12:00:00.000Z" });

    const omp = new FakeOmp();
    const runtimeSession = await omp.startSession({ cwd: dir });
    runtimeSession.activeBranchEntryId = "assistant-old";
    const selectedEvents: AgentStreamEvent[] = [];
    for await (const event of streamOmpHistory({
      sessionFile,
      runtimeSession,
      provider: "omp",
      runtimeSettings: ompHistoryRuntimeSettings,
    })) {
      selectedEvents.push(event);
    }
    expect(
      selectedEvents.flatMap((event) => (event.type === "timeline" ? [event.item] : [])),
    ).toEqual([
      { type: "user_message", text: "old branch", messageId: "user-old" },
      {
        type: "assistant_message",
        text: "old answer",
        messageId: "omp-history-assistant-1",
      },
    ]);
    expect(readFileSync(sessionFile)).toEqual(originalContent);
  });

  test.each([{ provider: "openai-codex", modelId: "gpt-5.5" }, { model: "openai-codex/gpt-5.5" }])(
    "rehydrates batch and nested transcripts with child models from %j",
    async (modelEntry) => {
      const dir = mkdtempSync(join(tmpdir(), "omp-subagent-history-"));
      const parentFile = join(dir, "parent.jsonl");
      const parentStem = parentFile.slice(0, -".jsonl".length);
      const echoId = "EchoChild";
      const echoFile = join(parentStem, `${echoId}.jsonl`);
      const failedFile = join(parentStem, "FailedChild.jsonl");
      const abortedFile = join(parentStem, "AbortedChild.jsonl");
      const nestedId = "EchoChild.NestedChild";
      const nestedFile = join(parentStem, echoId, `${nestedId}.jsonl`);
      mkdirSync(join(parentStem, echoId), { recursive: true });

      const writeEntries = (file: string, entries: object[]): void => {
        writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
      };
      writeEntries(nestedFile, [
        {
          type: "session",
          id: "nested-root",
          parentId: null,
          timestamp: "2026-07-07T03:00:00Z",
        },
        {
          type: "model_change",
          id: "nested-model",
          parentId: "nested-root",
          model: "openai-codex/gpt-5.5",
        },
        {
          type: "message",
          id: "nested-answer",
          parentId: "nested-model",
          timestamp: "2026-07-07T03:00:01Z",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-5",
            responseModel: "claude-sonnet-5-20260701",
            content: [{ type: "text", text: "Nested answer" }],
          },
        },
        {
          type: "message",
          id: "nested-followup",
          parentId: "nested-answer",
          message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
        },
      ]);
      writeEntries(echoFile, [
        {
          type: "session",
          id: "echo-root",
          parentId: null,
          timestamp: "2026-07-07T02:00:00Z",
        },
        {
          type: "model_change",
          id: "echo-model",
          parentId: "echo-root",
          timestamp: "2026-07-07T02:00:00.500Z",
          ...modelEntry,
        },
        {
          type: "message",
          id: "echo-answer",
          parentId: "echo-model",
          timestamp: "2026-07-07T02:00:01Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Found it" }],
          },
        },
        {
          type: "message",
          id: "nested-call",
          parentId: "echo-answer",
          timestamp: "2026-07-07T02:00:02Z",
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "nested-task",
                name: "task",
                arguments: { agent: "task" },
              },
            ],
          },
        },
        {
          type: "message",
          id: "nested-result",
          parentId: "nested-call",
          timestamp: "2026-07-07T02:00:03Z",
          message: {
            role: "toolResult",
            toolCallId: "nested-task",
            toolName: "task",
            content: [{ type: "text", text: "nested done" }],
            details: { results: [{ id: nestedId, exitCode: 0 }] },
          },
        },
      ]);
      writeEntries(failedFile, [
        {
          type: "session",
          id: "failed-root",
          parentId: null,
          timestamp: "2026-07-07T04:00:00Z",
        },
      ]);
      writeEntries(abortedFile, [
        {
          type: "session",
          id: "aborted-root",
          parentId: null,
          timestamp: 1_752_000_000,
        },
        {
          type: "message",
          id: "aborted-answer",
          parentId: "aborted-root",
          message: {
            role: "assistant",
            content: [],
            provider: "anthropic",
            model: "claude-sonnet-5",
            responseModel: " ",
          },
        },
      ]);
      writeEntries(parentFile, [
        {
          type: "session",
          id: "parent-root",
          parentId: null,
          timestamp: "2026-07-07T01:00:00Z",
        },
        {
          type: "message",
          id: "task-call",
          parentId: "parent-root",
          timestamp: "2026-07-07T01:00:01Z",
          message: {
            role: "assistant",
            provider: "parent-provider",
            model: "parent-model",
            content: [
              {
                type: "toolCall",
                id: "task-1",
                name: "task",
                arguments: { agent: "task", model: "default" },
              },
            ],
          },
        },
        {
          type: "message",
          id: "task-result",
          parentId: "task-call",
          timestamp: "2026-07-07T01:00:02Z",
          message: {
            role: "toolResult",
            toolCallId: "task-1",
            toolName: "task",
            content: [{ type: "text", text: "batch done" }],
            details: {
              results: [
                { id: echoId, agent: "task", exitCode: 0 },
                { id: "FailedChild", exitCode: 2, error: "boom" },
                { id: "AbortedChild", aborted: true },
                { id: "MissingChild", exitCode: 1 },
              ],
            },
          },
        },
      ]);

      const events: AgentStreamEvent[] = [];
      for await (const event of streamOmpHistory({
        sessionFile: parentFile,
        provider: "omp",
        runtimeSettings: ompHistoryRuntimeSettings,
      })) {
        events.push(event);
      }
      const subagentEvents = events.flatMap((event) =>
        event.type === "provider_subagent" ? [event.event] : [],
      );
      expect(subagentEvents).toContainEqual({
        type: "timeline",
        id: echoId,
        timestamp: "2026-07-07T02:00:01Z",
        item: {
          type: "assistant_message",
          text: "Found it",
          messageId: "omp-history-assistant-1",
        },
      });
      expect(subagentEvents).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          id: nestedId,
          timestamp: "2026-07-07T03:00:01Z",
        }),
      );
      expect(subagentEvents.filter((event) => event.type === "upsert")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: echoId,
            title: "task",
            model: "openai-codex/gpt-5.5",
            timestamp: "2026-07-07T02:00:00Z",
          }),
          expect.objectContaining({
            id: echoId,
            title: "task",
            model: "openai-codex/gpt-5.5",
            status: "completed",
            timestamp: "2026-07-07T02:00:03Z",
          }),
          expect.objectContaining({ id: "FailedChild", status: "failed", model: null }),
          expect.objectContaining({
            id: "AbortedChild",
            status: "canceled",
            model: "anthropic/claude-sonnet-5",
          }),
          expect.objectContaining({ id: "MissingChild", status: "failed", model: null }),
          expect.objectContaining({
            id: nestedId,
            status: "completed",
            model: "anthropic/claude-sonnet-5-20260701",
          }),
        ]),
      );
    },
  );
});
