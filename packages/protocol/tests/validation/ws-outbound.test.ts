import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { describe, expect, it } from "vitest";
import { compileSharedSchemas } from "../../scripts/compile-shared-validation.mjs";
import { WSOutboundMessageSchema as GeneratedWSOutboundMessageSchema } from "../../src/generated/validation/ws-outbound.aot.js";
import { validateWSOutboundMessage } from "../../src/validation/ws-outbound.js";

interface GeneratedSchema {
  safeParse(input: unknown): { success: boolean; data?: unknown };
}

const protocolRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

async function compileSchema(
  sourceSchema: string,
  mode: "shared" | "inline" = "shared",
): Promise<GeneratedSchema> {
  const scratchRoot = resolve(protocolRoot, "../../.tmp");
  await mkdir(scratchRoot, { recursive: true });
  const tempDir = await mkdtemp(join(scratchRoot, "paseo-zod-aot-"));

  try {
    const sourcePath = join(tempDir, "schema.source.js");
    const outputPath = join(tempDir, "schema.generated.ts");
    await writeFile(join(tempDir, "package.json"), '{"type":"module"}\n');
    await writeFile(
      sourcePath,
      [
        'import { z } from "zod";',
        'import { compile } from "zod-aot";',
        sourceSchema,
        "export const Schema = compile(SourceSchema);",
        "",
      ].join("\n"),
    );

    const zodAotEntry = require.resolve("zod-aot");
    const zodAotRoot = resolve(dirname(zodAotEntry), "..");
    const [
      { discoverSchemas },
      { compileSchemas },
      { extractSchema },
      { generateFast },
      { generateSlow },
      context,
      { generateCompiledFileContent },
    ] = await Promise.all([
      import(pathToFileURL(resolve(zodAotRoot, "dist/discovery.js")).href),
      import(pathToFileURL(resolve(zodAotRoot, "dist/core/pipeline.js")).href),
      import(pathToFileURL(resolve(zodAotRoot, "dist/core/extract/index.js")).href),
      import(pathToFileURL(resolve(zodAotRoot, "dist/core/codegen/fast-path.js")).href),
      import(pathToFileURL(resolve(zodAotRoot, "dist/core/codegen/slow-path.js")).href),
      import(pathToFileURL(resolve(zodAotRoot, "dist/core/codegen/context.js")).href),
      import(pathToFileURL(resolve(zodAotRoot, "dist/cli/emitter.js")).href),
    ]);

    const schemas = await discoverSchemas(sourcePath, { cacheBust: true });
    const compiled =
      mode === "inline"
        ? compileSchemas(schemas, { mode: "inline" })
        : compileSharedSchemas(schemas, { extractSchema, generateFast, generateSlow, context });
    const content = generateCompiledFileContent(compiled, "./schema.source.js", {
      zodCompat: false,
    });
    await writeFile(outputPath, content);

    const jiti = createJiti(import.meta.url, { moduleCache: false });
    const generated = await jiti.import(outputPath);
    return generated.Schema as GeneratedSchema;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const sharedSchemaSource = `
const Shared = z.object({
  id: z.string().min(2),
  values: z.array(z.number().int()),
  coordinates: z.tuple([z.number(), z.number()]),
  state: z.enum(["running", "completed", "failed", "canceled"]),
  label: z.string().optional(),
});
`;

describe("WS outbound zod-aot validation", () => {
  it("preserves shared fast-path data and ordered nested union errors", async () => {
    const source = `${sharedSchemaSource}
const SourceSchema = z.object({
  left: Shared,
  right: z.array(Shared),
  records: z.record(z.string(), Shared),
  choice: z.union([z.object({ data: Shared }), z.object({ other: Shared })]),
});
`;
    const [shared, inline] = await Promise.all([
      compileSchema(source),
      compileSchema(source, "inline"),
    ]);
    const item = { id: "ok", values: [1, 2], coordinates: [0, 1], state: "running" };
    const valid = { left: item, right: [item], records: { first: item }, choice: { data: item } };
    expect(shared.safeParse(valid)).toEqual({ success: true, data: valid });
    // An absent optional property must not become an own undefined property.
    expect(shared.safeParse(valid)).toEqual(inline.safeParse(valid));
    const invalid = {
      left: item,
      right: [{ ...item, id: 3 }],
      records: { first: { ...item, id: false } },
      choice: { data: { ...item, values: ["bad"] }, other: null },
    };
    expect(shared.safeParse(invalid)).toEqual(inline.safeParse(invalid));
    expect(shared.safeParse(invalid)).toMatchObject({
      success: false,
      error: {
        issues: [
          { code: "invalid_type", path: ["right", 0, "id"] },
          { code: "invalid_type", path: ["records", "first", "id"] },
          { code: "invalid_union", path: ["choice"] },
        ],
      },
    });
  });

  it("keeps defaults, transforms and fallback stripping beside shared validators", async () => {
    const source = `${sharedSchemaSource}
const Checked = z.object({ token: z.string(), nested: Shared }).superRefine((value, ctx) => {
  if (value.token !== "ok") ctx.addIssue({ code: "custom", path: ["token"], message: "bad token" });
});
const OtherChecked = z.object({ token: z.string(), nested: Shared }).superRefine((value, ctx) => {
  if (value.token !== "other") ctx.addIssue({ code: "custom", path: ["token"], message: "other token" });
});
const fields = {
  items: z.array(Shared),
  enabled: z.boolean().default(true),
  clean: z.string().transform((value) => value.trim()),
  checked: Checked,
  otherChecked: OtherChecked,
};
const SourceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("first"), ...fields }),
  z.object({ type: z.literal("second"), ...fields }),
]);
`;
    const [shared, inline] = await Promise.all([
      compileSchema(source),
      compileSchema(source, "inline"),
    ]);
    const item = { id: "ok", values: [1], coordinates: [0, 1], state: "completed" };
    for (const type of ["first", "second"]) {
      const input = {
        type,
        items: [item],
        clean: "  trimmed  ",
        checked: { token: "ok", nested: item, stripMe: true },
        otherChecked: { token: "other", nested: item, stripMe: true },
      };
      expect(shared.safeParse(input)).toEqual({
        success: true,
        data: {
          type,
          items: [item],
          enabled: true,
          clean: "trimmed",
          checked: { token: "ok", nested: item },
          otherChecked: { token: "other", nested: item },
        },
      });
      expect(shared.safeParse(input)).toEqual(inline.safeParse(input));
      const invalid = {
        ...input,
        items: [{ ...item, id: false }],
        checked: { ...input.checked, token: "bad" },
        otherChecked: { ...input.otherChecked, token: "bad" },
      };
      expect(shared.safeParse(invalid)).toEqual(inline.safeParse(invalid));
      expect(shared.safeParse(invalid)).toMatchObject({
        success: false,
        error: {
          issues: [
            { code: "invalid_type", path: ["items", 0, "id"] },
            { code: "custom", path: ["checked", "token"] },
            { code: "custom", path: ["otherChecked", "token"] },
          ],
        },
      });
    }
  });

  it.each([false, true])(
    "preserves refinement calls and input side effects with defaults=%s",
    async (withDefault) => {
      const source = `${sharedSchemaSource}
const Checked = Shared.extend({ visits: z.array(z.string()) }).refine((value) => {
  value.visits.push(value.id);
  return value.id.startsWith("ok");
}, { message: "not ok" });
const SourceSchema = z.object({
  left: Checked,
  right: Checked,
  ${withDefault ? "enabled: z.boolean().default(true)," : ""}
});
`;
      const [shared, inline] = await Promise.all([
        compileSchema(source),
        compileSchema(source, "inline"),
      ]);
      const fixture = (valid: boolean) => {
        const visits: string[] = [];
        const item = { visits, values: [1], coordinates: [0, 1], state: "running" };
        return {
          left: { ...item, id: valid ? "ok-left" : "bad-left" },
          right: { ...item, id: "ok-right" },
        };
      };
      for (const valid of [true, false]) {
        const input = fixture(valid);
        const original = fixture(valid);
        const result = shared.safeParse(input);
        expect(result).toEqual(inline.safeParse(original));
        expect(result.success).toBe(valid);
        const expected = valid
          ? withDefault
            ? ["ok-left", "ok-right", "ok-left", "ok-right"]
            : ["ok-left", "ok-right"]
          : ["bad-left", "bad-left", "ok-right"];
        expect(input.left.visits).toEqual(expected);
        expect(input.left.visits).toEqual(original.left.visits);
        expect(input.right.visits).toBe(input.left.visits);
        if (!valid) {
          expect(result).toMatchObject({
            error: { issues: [{ code: "custom", path: ["left"] }] },
          });
        }
      }
    },
  );

  it("preserves nested record-key and union issues through refined shared bodies", async () => {
    const source = `${sharedSchemaSource}
const Checked = Shared.refine((value) => value.id === "ok", { message: "not ok" });
const Records = z.record(z.string().min(2), z.union([Checked, z.boolean()]));
const SourceSchema = z.object({ left: Records, right: Records, enabled: z.boolean().default(true) });
`;
    const [shared, inline] = await Promise.all([
      compileSchema(source),
      compileSchema(source, "inline"),
    ]);
    const item = { id: "ok", values: [1], coordinates: [0, 1], state: "running" };
    const input = {
      left: { x: item, good: { ...item, id: "bad" } },
      right: { good: { ...item, values: [false] } },
    };
    const result = shared.safeParse(input);
    expect(result).toEqual(inline.safeParse(input));
    expect(result).toMatchObject({
      error: {
        issues: [
          {
            code: "invalid_key",
            path: ["left", "x"],
            issues: [{ code: "too_small", path: ["left", "x"] }],
          },
          {
            code: "invalid_union",
            path: ["left", "good"],
            errors: [
              [{ code: "custom", path: ["left", "good"] }],
              [{ code: "invalid_type", path: ["left", "good"] }],
            ],
          },
          {
            code: "invalid_union",
            path: ["right", "good"],
            errors: [
              [{ code: "invalid_type", path: ["right", "good", "values", 0] }],
              [{ code: "invalid_type", path: ["right", "good"] }],
            ],
          },
        ],
      },
    });
  });

  it("applies defaults inside discriminated-union branches", async () => {
    const schema = await compileSchema(`
const SourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("with_default"),
    enabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("without_default"),
    label: z.string(),
  }),
]);
`);

    expect(schema.safeParse({ type: "with_default" })).toMatchObject({
      success: true,
      data: { type: "with_default", enabled: true },
    });
  });

  it("routes tool-call-like status unions through the current sequential item union", async () => {
    const schema = await compileSchema(`
const ToolCallItemSchema = z.discriminatedUnion("status", [
  z.object({ type: z.literal("tool_call"), status: z.literal("running"), callId: z.string() }),
  z.object({ type: z.literal("tool_call"), status: z.literal("completed"), callId: z.string(), output: z.string() }),
  z.object({ type: z.literal("tool_call"), status: z.literal("failed"), callId: z.string(), error: z.string() }),
  z.object({ type: z.literal("tool_call"), status: z.literal("canceled"), callId: z.string() }),
]);

const TimelineItemSchema = z.union([
  z.object({ type: z.literal("assistant_message"), text: z.string() }),
  ToolCallItemSchema,
]);

const SourceSchema = z.object({
  item: TimelineItemSchema,
});
`);

    expect(
      schema.safeParse({ item: { type: "tool_call", status: "running", callId: "run" } }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "running", callId: "run" } },
    });
    expect(
      schema.safeParse({
        item: { type: "tool_call", status: "completed", callId: "done", output: "ok" },
      }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "completed", callId: "done", output: "ok" } },
    });
    expect(
      schema.safeParse({
        item: { type: "tool_call", status: "failed", callId: "fail", error: "boom" },
      }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "failed", callId: "fail", error: "boom" } },
    });
    expect(
      schema.safeParse({ item: { type: "tool_call", status: "canceled", callId: "stop" } }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "canceled", callId: "stop" } },
    });
  });

  it("accepts a minimal valid envelope and rejects a corrupted envelope", () => {
    expect(GeneratedWSOutboundMessageSchema.safeParse({ type: "pong" }).success).toBe(true);
    expect(GeneratedWSOutboundMessageSchema.safeParse({ type: "not_a_message" }).success).toBe(
      false,
    );
  });

  function timelineEnvelopes(timelineItem: unknown) {
    const timestamp = "2026-11-10T11:00:00.000Z";
    return [
      {
        type: "session",
        message: {
          type: "agent_stream",
          payload: {
            agentId: "agent-1",
            timestamp,
            event: { type: "timeline", provider: "omp", item: timelineItem },
          },
        },
      },
      {
        type: "session",
        message: {
          type: "fetch_agent_timeline_response",
          payload: {
            requestId: "cold-timeline-1",
            agentId: "agent-1",
            agent: null,
            direction: "tail",
            projection: "projected",
            epoch: "timeline-1",
            reset: false,
            staleCursor: false,
            gap: false,
            window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
            startCursor: { epoch: "timeline-1", seq: 1 },
            endCursor: { epoch: "timeline-1", seq: 1 },
            hasOlder: false,
            hasNewer: false,
            entries: [{
              provider: "omp",
              item: timelineItem,
              timestamp,
              seqStart: 1,
              seqEnd: 1,
              sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
              collapsed: [],
            }],
            error: null,
          },
        },
      },
    ];
  }

  it.each(["edit", "write"])("decodes %s file changes in live and historical messages", (type) => {
    const fileChanges = [
      { kind: "added", path: "a", newText: "new" },
      { kind: "modified", path: "b", oldText: "old", newText: "new" },
      { kind: "deleted", path: "c", oldText: "removed" },
      { kind: "changed", path: "d" },
      { kind: "renamed", path: "e", sourcePath: "f" },
    ];
    const item = {
      type: "tool_call",
      callId: "files",
      name: type,
      status: "completed",
      error: null,
      detail: { type, filePath: "a", fileChanges },
    };
    for (const envelope of timelineEnvelopes(item)) {
      expect(validateWSOutboundMessage(envelope)).toEqual({ success: true, data: envelope });
    }
  });

  it.each([
    { name: "absent", contextKind: undefined, expectedContextKind: undefined },
    { name: "chat history", contextKind: "chat_history", expectedContextKind: "chat_history" },
    { name: "directory", contextKind: "directory", expectedContextKind: "directory" },
    { name: "future", contextKind: "future_context", expectedContextKind: undefined },
  ])("decodes complete external text in warm and cold envelopes with $name context", ({
    contextKind,
    expectedContextKind,
  }) => {
    const attachment = {
      type: "text",
      mimeType: "text/plain",
      title: "Persistent external text",
      text: "Full external resource snapshot\nSecond line survives source removal.\nSearch: durable-query-20261110",
      externalResource: {
        provider: "ui-smoke/external",
        providerLabel: "External snapshot demo",
        resourceType: "document",
        id: "resource",
        identifier: "DEMO-42",
        title: "Persistent external text",
        url: "https://example.com/resource/42",
      },
    };
    const item = {
      type: "user_message",
      text: "/ui-attachment-save durable-ui-snapshot",
      messageId: "local-submission-1",
      clientMessageId: "submitted-1",
      rewindStatus: "unavailable",
    };
    const inputs = timelineEnvelopes({
      ...item,
      attachments: [{ ...attachment, ...(contextKind ? { contextKind } : {}) }],
    });
    const expected = timelineEnvelopes({
      ...item,
      attachments: [{
        ...attachment,
        ...(expectedContextKind ? { contextKind: expectedContextKind } : {}),
      }],
    });

    for (const [index, envelope] of inputs.entries()) {
      expect(validateWSOutboundMessage(envelope)).toEqual({
        success: true,
        data: expected[index],
      });
    }
  });

  it("rejects malformed text in a transformed attachment branch", () => {
    expect(validateWSOutboundMessage({
      type: "session",
      message: {
        type: "agent_stream",
        payload: {
          agentId: "agent-1",
          timestamp: "2026-11-10T11:00:00.000Z",
          event: {
            type: "timeline",
            provider: "omp",
            item: {
              type: "user_message",
              text: "Local submission",
              attachments: [{ type: "text", mimeType: "text/plain", text: 42 }],
            },
          },
        },
      },
    }).success).toBe(false);
  });

  it("accepts project config responses with and without setup commit status", () => {
    const payload = {
      requestId: "project-config-read",
      repoRoot: "/repo",
      ok: true,
      config: null,
      revision: null,
    };
    const envelope = (
      responsePayload: typeof payload & {
        hasUncommittedWorktreeSetupChanges?: boolean;
      },
    ) => ({
      type: "session",
      message: {
        type: "read_project_config_response",
        payload: responsePayload,
      },
    });

    expect(GeneratedWSOutboundMessageSchema.safeParse(envelope(payload)).success).toBe(true);
    expect(
      GeneratedWSOutboundMessageSchema.safeParse(
        envelope({ ...payload, hasUncommittedWorktreeSetupChanges: true }),
      ).success,
    ).toBe(true);
  });

  it("accepts a compact provider snapshot envelope", () => {
    const envelope = {
      type: "session",
      message: {
        type: "get_providers_snapshot_response",
        payload: {
          entries: [],
          compactSnapshot: {
            entries: [
              {
                provider: "pi",
                status: "ready",
                enabled: true,
                models: [{ id: "model-a", label: "Model A", thinkingSet: 0 }],
              },
            ],
            thinkingSets: [
              {
                options: [{ id: "high", label: "High", isDefault: true }],
                defaultOptionId: "high",
              },
            ],
          },
          snapshotHash: "snapshot-hash",
          generatedAt: "2026-08-04T00:00:00.000Z",
          requestId: "provider-snapshot",
        },
      },
    };

    expect(GeneratedWSOutboundMessageSchema.safeParse(envelope)).toEqual({
      success: true,
      data: envelope,
    });
  });

  it.each([
    {
      name: "dedicated attention message",
      message: {
        type: "agent_attention_required",
        payload: {
          agentId: "agent-1",
          reason: "finished",
          timestamp: "2026-07-22T18:00:00.000Z",
          shouldNotify: true,
          notification: {
            title: "Agent finished",
            body: "Done",
            data: {
              serverId: "server-1",
              workspaceId: "workspace-1",
              agentId: "agent-1",
              reason: "finished",
            },
          },
        },
      },
    },
    {
      name: "agent stream attention event",
      message: {
        type: "agent_stream",
        payload: {
          agentId: "agent-1",
          timestamp: "2026-07-22T18:00:00.000Z",
          event: {
            type: "attention_required",
            provider: "codex",
            reason: "finished",
            timestamp: "2026-07-22T18:00:00.000Z",
            shouldNotify: true,
            notification: {
              title: "Agent finished",
              body: "Done",
              data: {
                serverId: "server-1",
                workspaceId: "workspace-1",
                agentId: "agent-1",
                reason: "finished",
              },
            },
          },
        },
      },
    },
  ])("preserves workspaceId in a $name", ({ message }) => {
    const envelope = { type: "session", message };

    expect(GeneratedWSOutboundMessageSchema.safeParse(envelope)).toEqual({
      success: true,
      data: envelope,
    });
  });

  it("accepts a forge.search.response envelope", () => {
    const result = GeneratedWSOutboundMessageSchema.safeParse({
      type: "session",
      message: {
        type: "forge.search.response",
        payload: {
          items: [
            {
              kind: "change_request",
              number: 17,
              title: "Fix search",
              url: "https://gitlab.com/acme/repo/-/merge_requests/17",
              state: "open",
              body: null,
              labels: [],
            },
          ],
          authState: "authenticated",
          error: null,
          requestId: "search-forge",
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("accepts a legacy github_search_response envelope", () => {
    const result = GeneratedWSOutboundMessageSchema.safeParse({
      type: "session",
      message: {
        type: "github_search_response",
        payload: {
          items: [
            {
              kind: "pr",
              number: 42,
              title: "Legacy PR",
              url: "https://github.com/acme/repo/pull/42",
              state: "open",
              body: null,
              labels: [],
            },
          ],
          featuresEnabled: true,
          githubFeaturesEnabled: true,
          authState: "authenticated",
          error: null,
          requestId: "search-github",
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("preserves acknowledged same-seq revisions in the generated timeline decoder", () => {
    const envelope = { type: "session", message: { type: "fetch_agent_timeline_response", payload: {
      requestId: "revised", agentId: "agent", agent: null, direction: "after", projection: "projected",
      epoch: "epoch", reset: false, staleCursor: false, gap: false, contentVersion: 9, hasMoreRevisions: true,
      window: { minSeq: 1, maxSeq: 42, nextSeq: 43 }, startCursor: null,
      endCursor: { epoch: "epoch", seq: 42, contentVersion: 9 }, hasOlder: true, hasNewer: true,
      entries: [], revisedEntries: [{ provider: "omp", timestamp: "2026-11-04T00:00:00.000Z",
        seqStart: 1, seqEnd: 1, sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }], collapsed: [],
        item: { type: "tool_call", callId: "write", revision: 4, name: "write", status: "completed",
          error: null, detail: { type: "unknown", input: "saved", output: "done" } } }], error: null,
    } } };
    expect(GeneratedWSOutboundMessageSchema.safeParse(envelope)).toEqual({ success: true, data: envelope });
  });

  it("decodes retained helper resources and rejects invalid handle counts", () => {
    const resource = { id: "helper:1", kind: "helper", ownerSessionId: "session", ownerAgentId: "agent",
      state: "running", retentionReasons: ["completion pending"], liveHandles: 1, releasable: false };
    const envelope = { type: "session", message: { type: "agent_runtime_resources_response",
      payload: { requestId: "resources", agentId: "agent", resources: [resource], error: null } } };
    expect(GeneratedWSOutboundMessageSchema.safeParse(envelope)).toEqual({ success: true, data: envelope });
    expect(GeneratedWSOutboundMessageSchema.safeParse({ ...envelope, message: { ...envelope.message,
      payload: { ...envelope.message.payload, resources: [{ ...resource, liveHandles: -1 }] } } }).success).toBe(false);
  });
});
