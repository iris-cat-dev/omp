import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineAttachmentSource,
  defineRpc,
  PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES,
  PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
  PLUGIN_RESOLVED_IMAGE_MAX_COUNT,
  PluginAttachmentResolveSchema,
  PluginFileAttachmentChunkSchema,
  PluginFileAttachmentReadSchema,
  PluginResolvedAttachmentBundleSchema,
} from "./index.js";
import { createElement, memo } from "react";
import {
  callPluginRpc,
  readPluginAttachmentBytes,
  readPluginAttachmentFile,
  resolvePluginAttachmentItem,
  searchPluginAttachments,
} from "./host.js";
import type { OmpApi, OmpAgent, OmpTeamWatch } from "@omp-desktop/client";
import { createActivationScope } from "./activation.js";
import { createPluginOmpApi } from "./omp-api.js";
import type { PluginInstallation } from "./runtime-contracts.js";

const contract = defineRpc({
  name: "increment",
  input: z.unknown().pipe(z.object({ value: z.number() })),
  output: z.object({ value: z.number() }),
});

describe("plugin RPC contracts", () => {
  it("validates input before invoking the daemon", async () => {
    let invocations = 0;
    const invoke = async () => {
      invocations += 1;
      return { value: 2 };
    };

    await expect(callPluginRpc(contract, invoke, { value: "wrong" })).rejects.toBeInstanceOf(
      z.ZodError,
    );
    expect(invocations).toBe(0);
  });

  it("validates output before resolving", async () => {
    const invoke = async () => ({ value: "wrong" });

    await expect(callPluginRpc(contract, invoke, { value: 1 })).rejects.toBeInstanceOf(z.ZodError);
  });

  it("returns parsed output for a valid invocation", async () => {
    const invoke = async (method: string, input: unknown) => ({
      value: method === "increment" && typeof input === "object" ? 2 : 0,
    });

    await expect(callPluginRpc(contract, invoke, { value: 1 })).resolves.toEqual({ value: 2 });
  });
});

describe("plugin attachment sources", () => {
  const search = defineRpc({
    name: "issues.search",
    input: z.object({ query: z.string() }),
    output: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          identifier: z.string(),
          title: z.string(),
          subtitle: z.string().optional(),
          url: z.string(),
          text: z.string(),
          resourceType: z.string(),
        }),
      ),
    }),
  });

  it("searches through the declared RPC and validates the standard result", async () => {
    const source = defineAttachmentSource({
      id: "issues",
      title: "Issue",
      icon: "CircleDot",
      pickerTitle: "Attach issue",
      searchPlaceholder: "Search",
      search,
    });

    const payload = await searchPluginAttachments(
      source,
      async (method, input) => ({
        items: [
          {
            id: "issue-1",
            identifier: `${method}:${String(Reflect.get(input as object, "query"))}`,
            title: "Plugin attachments",
            url: "https://example.com/issues/1",
            text: "Issue snapshot",
            resourceType: "issue",
          },
        ],
      }),
      "ENG-123",
    );

    expect(payload.items[0]?.identifier).toBe("issues.search:ENG-123");
  });

  it("rejects a malformed standard search result", async () => {
    const source = defineAttachmentSource({
      id: "issues",
      title: "Issue",
      icon: "CircleDot",
      pickerTitle: "Attach issue",
      searchPlaceholder: "Search",
      search,
    });

    await expect(
      searchPluginAttachments(source, async () => ({ items: [{ id: "issue-1" }] }), "issue"),
    ).rejects.toBeInstanceOf(z.ZodError);
  });

  it("rejects resolveAttachment calls on legacy sources that do not declare resolveAttachment", async () => {
    const legacySource = defineAttachmentSource({
      id: "issues",
      title: "Issue",
      icon: "CircleDot",
      pickerTitle: "Attach issue",
      searchPlaceholder: "Search",
      search,
    });
    const invoke = vi.fn();

    await expect(resolvePluginAttachmentItem(legacySource, invoke, "issue-1")).rejects.toThrow(
      "Plugin attachment resolution is unavailable.",
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it("resolves an attachment bundle with quotedText, images, warnings, and rawFile", async () => {
    const resolveAttachment = defineRpc({
      name: "records.resolve",
      input: PluginAttachmentResolveSchema,
      output: PluginResolvedAttachmentBundleSchema,
    });
    const readFile = defineRpc({
      name: "records.read",
      input: PluginFileAttachmentReadSchema,
      output: PluginFileAttachmentChunkSchema,
    });
    const source = defineAttachmentSource({
      id: "chat-records",
      title: "Chat records",
      icon: "Archive",
      pickerTitle: "Attach chat record",
      searchPlaceholder: "Search",
      search,
      readFile,
      resolveAttachment,
    });

    const bundle = await resolvePluginAttachmentItem(
      source,
      async (method, input) => {
        expect(method).toBe("records.resolve");
        expect(input).toEqual({ id: "record-1" });
        return {
          title: "工单排查记录",
          subtitle: "2026-12-28 · 3 条消息",
          quotedText: {
            text: "用户反馈登录页二维码未显示",
            label: "聊天正文",
          },
          images: [
            {
              id: "img-1",
              fileName: "screenshot.png",
              mimeType: "image/png",
              size: 128,
              width: 640,
              height: 480,
              label: "截图 1",
              defaultSelected: true,
            },
          ],
          warnings: [{ level: "info", message: "已跳过 1 个语音消息" }],
          rawFile: {
            kind: "file",
            id: "raw-zip-1",
            identifier: "ZIP",
            title: "工单排查记录.zip",
            fileName: "工单排查记录.zip",
            mimeType: "application/zip",
            size: 1024,
          },
        };
      },
      "record-1",
    );

    expect(bundle.title).toBe("工单排查记录");
    expect(bundle.quotedText?.text).toBe("用户反馈登录页二维码未显示");
    expect(bundle.images).toHaveLength(1);
    expect(bundle.images[0]?.mimeType).toBe("image/png");
    expect(bundle.rawFile?.fileName).toBe("工单排查记录.zip");
  });

  it("rejects resolved bundles that exceed image count, byte size, or violate schema", async () => {
    const resolveAttachment = defineRpc({
      name: "records.resolve",
      input: z.object({ id: z.string() }),
      output: z.unknown(),
    });
    const source = defineAttachmentSource({
      id: "chat-records",
      title: "Chat records",
      icon: "Archive",
      pickerTitle: "Attach chat record",
      searchPlaceholder: "Search",
      search,
      resolveAttachment,
    });

    const makeImage = (index: number) => ({
      id: `img-${index}`,
      fileName: `img-${index}.png`,
      mimeType: "image/png",
      size: 16,
    });

    const tooManyImages = Array.from({ length: PLUGIN_RESOLVED_IMAGE_MAX_COUNT + 1 }, (_, i) =>
      makeImage(i),
    );
    await expect(
      resolvePluginAttachmentItem(
        source,
        async () => ({
          title: "Too many images",
          images: tooManyImages,
        }),
        "rec-over-count",
      ),
    ).rejects.toBeInstanceOf(z.ZodError);

    await expect(
      resolvePluginAttachmentItem(
        source,
        async () => ({
          title: "Oversized image",
          images: [
            {
              id: "img-big",
              fileName: "huge.png",
              mimeType: "image/png",
              size: PLUGIN_RESOLVED_IMAGE_MAX_BYTES + 1,
            },
          ],
        }),
        "rec-over-bytes",
      ),
    ).rejects.toBeInstanceOf(z.ZodError);

    await expect(
      resolvePluginAttachmentItem(
        source,
        async () => ({
          title: "Unsupported mime",
          images: [
            {
              id: "img-svg",
              fileName: "vector.svg",
              mimeType: "image/svg+xml",
              size: 100,
            },
          ],
        }),
        "rec-bad-mime",
      ),
    ).rejects.toBeInstanceOf(z.ZodError);

    await expect(
      resolvePluginAttachmentItem(
        source,
        async () => ({
          title: "",
          images: [],
        }),
        "rec-empty-title",
      ),
    ).rejects.toBeInstanceOf(z.ZodError);

    await expect(
      resolvePluginAttachmentItem(
        source,
        async () => ({
          title: "Duplicate image IDs",
          images: [makeImage(1), makeImage(1)],
        }),
        "rec-duplicate-image-id",
      ),
    ).rejects.toBeInstanceOf(z.ZodError);
  });

  it("reads chunked bytes for resolved image assets and enforces image size limit", async () => {
    const readFile = defineRpc({
      name: "records.read",
      input: PluginFileAttachmentReadSchema,
      output: PluginFileAttachmentChunkSchema,
    });
    const source = defineAttachmentSource({
      id: "chat-records",
      title: "Chat records",
      icon: "Archive",
      pickerTitle: "Attach chat record",
      searchPlaceholder: "Search",
      search,
      readFile,
    });

    const totalSize = PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES + 3;
    const expected = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i++) expected[i] = i % 251;
    const offsets: number[] = [];

    const readBytes = await readPluginAttachmentFile(
      source,
      async (method, rawInput) => {
        expect(method).toBe("records.read");
        const input = rawInput as { id: string; offset: number; size: number };
        offsets.push(input.offset);
        const end = Math.min(input.offset + PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES, totalSize);
        const slice = expected.subarray(input.offset, end);
        return { data: Buffer.from(slice).toString("base64") };
      },
      {
        id: "img-chunked",
        fileName: "chunked.png",
        mimeType: "image/png",
        size: totalSize,
      },
      new AbortController().signal,
      50 * 1024 * 1024,
    );

    expect(offsets).toEqual([0, PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES]);
    expect(readBytes).toEqual(expected);

    await expect(
      readPluginAttachmentFile(
        source,
        async () => ({ data: "" }),
        {
          id: "img-too-big",
          fileName: "too-big.png",
          mimeType: "image/png",
          size: PLUGIN_RESOLVED_IMAGE_MAX_BYTES + 1,
        },
        new AbortController().signal,
        50 * 1024 * 1024,
      ),
    ).rejects.toThrow("Plugin file exceeds the attachment size limit.");

    const directBytes = await readPluginAttachmentBytes(
      source,
      async () => ({ data: Buffer.from([1, 2, 3, 4]).toString("base64") }),
      { id: "direct-1", size: 4 },
      new AbortController().signal,
      PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
    );
    expect(directBytes).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});

describe("controlled agent observer cleanup", () => {
  const installation: PluginInstallation = {
    id: "observer",
    packageId: "observer",
    owner: "daemon",
    version: "1.0.0",
    generation: 1,
    enabled: true,
    declaredCapabilities: ["agents.events"],
    grantedCapabilities: ["agents.events"],
  };

  it("releases a subscription acquired after activation was revoked", async () => {
    const scope = createActivationScope(1);
    const unsubscribe = vi.fn();
    let complete!: (value: { unsubscribe: () => void }) => void;
    const pending = new Promise<{ unsubscribe: () => void }>((resolve) => {
      complete = resolve;
    });
    const api = { agents: { ref: () => ({ observe: () => pending }) } } as unknown as OmpApi;
    const controlled = createPluginOmpApi(api, installation, scope, { mode: "active" });
    const observation = controlled.agents.ref({} as OmpAgent).observe(() => {});
    await scope.dispose();
    complete({ unsubscribe });
    await expect(observation).rejects.toThrow("generation is no longer active");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("keeps only an owned release callable after abort", async () => {
    const scope = createActivationScope(1);
    const unsubscribe = vi.fn();
    const api = {
      agents: { ref: () => ({ observe: async () => ({ unsubscribe, snapshot: {} }) }) },
    } as unknown as OmpApi;
    const controlled = createPluginOmpApi(api, installation, scope, { mode: "active" });
    const observation = await controlled.agents.ref({} as OmpAgent).observe(() => {});
    await scope.dispose();
    await observation.unsubscribe();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(() => observation.snapshot).toThrow("generation is no longer active");
  });
});

it("does not expose agent configuration to an event-only plugin", () => {
  const scope = createActivationScope(1);
  const installation: PluginInstallation = {
    id: "observer",
    packageId: "observer",
    owner: "daemon",
    version: "1.0.0",
    generation: 1,
    enabled: true,
    declaredCapabilities: ["agents.events"],
    grantedCapabilities: ["agents.events"],
  };
  const api = {
    agents: {
      ref: () => ({
        configuration: () => {
          throw new Error("Agent configuration was exposed");
        },
      }),
    },
  } as unknown as OmpApi;
  const controlled = createPluginOmpApi(api, installation, scope, { mode: "active" });
  expect(() => controlled.agents.ref({} as OmpAgent).configuration()).toThrow(
    "Plugin capability is not granted: agents.configuration",
  );
});

it("requires declared and granted image generation access, including for legacy plugins", async () => {
  const scope = createActivationScope(1);
  const installation: PluginInstallation = {
    id: "canvas",
    packageId: "canvas",
    owner: "desktop",
    version: "1.0.0",
    generation: 1,
    enabled: true,
    declaredCapabilities: ["agents.events"],
    grantedCapabilities: ["agents.events"],
  };
  const generate = vi.fn<OmpApi["images"]["generate"]>().mockResolvedValue({
    data: "aGVsbG8=",
    mimeType: "image/webp",
  });
  const api = { images: { generate } } as unknown as OmpApi;
  const input = { prompt: "Draw an island", images: [] };
  const eventOnly = createPluginOmpApi(api, installation, scope, { mode: "active", legacy: true });
  expect(() => eventOnly.images.generate(input)).toThrow(
    "Plugin capability is not granted: images.generate",
  );
  const declared = { ...installation, declaredCapabilities: ["agents.events", "images.generate"] };
  const notGranted = createPluginOmpApi(api, declared, scope, { mode: "active" });
  expect(() => notGranted.images.generate(input)).toThrow(
    "Plugin capability is not granted: images.generate",
  );
  const approved = { ...declared, grantedCapabilities: declared.declaredCapabilities };
  const manage = createPluginOmpApi(api, approved, scope, { mode: "manage" });
  expect(() => manage.images.generate(input)).toThrow("unavailable in management mode");
  expect(generate).not.toHaveBeenCalled();

  const active = createPluginOmpApi(api, approved, scope, { mode: "active" });
  const caller = new AbortController();
  await expect(active.images.generate(input, { signal: caller.signal })).resolves.toEqual({
    data: "aGVsbG8=",
    mimeType: "image/webp",
  });
  const signal = generate.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  await scope.dispose();
  expect(signal?.aborted).toBe(true);
  expect(caller.signal.aborted).toBe(false);
});

it.each([false, true])(
  "requires an active workspace.files declaration and grant (legacy=%s)",
  async (legacy) => {
    const scope = createActivationScope(1);
    const installation: PluginInstallation = {
      id: "canvas",
      packageId: "canvas",
      owner: "desktop",
      version: "1.0.0",
      generation: 1,
      enabled: true,
      declaredCapabilities: ["workspace.files"],
      grantedCapabilities: ["workspace.files"],
    };
    const workspaceFiles = {
      list: vi.fn().mockResolvedValue([]),
      read: vi.fn().mockResolvedValue(null),
      mkdir: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(true),
      write: vi.fn().mockResolvedValue({ status: "written", modifiedAt: "now", size: 2 }),
    };
    const api = { workspaceFiles } as unknown as OmpApi;
    const target = {
      workspaceId: "workspace-1",
      scope: "project",
      path: "canvases/diagram.canva.json",
    } as const;
    const writes = { ...target, content: "{}" };
    function calls(files: OmpApi["workspaceFiles"]) {
      return [
        () => files.list(target),
        () => files.read(target),
        () => files.mkdir(target),
        () => files.create(writes),
        () => files.write({ ...writes, expectedModifiedAt: "before" }),
      ];
    }

    for (const partial of [{ declaredCapabilities: [] }, { grantedCapabilities: [] }]) {
      const denied = createPluginOmpApi(api, { ...installation, ...partial }, scope, {
        mode: "active",
        legacy,
      });
      for (const call of calls(denied.workspaceFiles)) {
        expect(call).toThrow("Plugin capability is not granted: workspace.files");
      }
    }
    const managed = createPluginOmpApi(api, installation, scope, { mode: "manage", legacy });
    for (const call of calls(managed.workspaceFiles)) {
      expect(call).toThrow("Workspace file operations are unavailable in management mode");
    }
    for (const method of Object.values(workspaceFiles)) expect(method).not.toHaveBeenCalled();

    const approved = createPluginOmpApi(api, installation, scope, { mode: "active", legacy });
    await Promise.all(calls(approved.workspaceFiles).map((call) => call()));
    for (const method of Object.values(workspaceFiles)) expect(method).toHaveBeenCalledTimes(1);
  },
);

it("keeps provider model data usable by React without proxying frozen element types", async () => {
  const scope = createActivationScope(1);
  const installation: PluginInstallation = {
    id: "models",
    packageId: "models",
    owner: "daemon",
    version: "1.0.0",
    generation: 1,
    enabled: true,
    declaredCapabilities: ["agents.events"],
    grantedCapabilities: ["agents.events"],
  };
  const api = {
    providers: { listModels: async () => ({ models: [{ id: "codex-mini" }] }) },
  } as unknown as OmpApi;
  const controlled = createPluginOmpApi(api, installation, scope, { mode: "active" });
  const Label = memo(({ id }: { id: string }) => createElement("span", null, id));
  const models = await controlled.providers.listModels("codex");
  const elements = models.models.map((model) => createElement(Label, { id: model.id }));
  expect(elements[0].type).toBe(Label);
  await scope.dispose();
  expect(() => controlled.providers.listModels("codex")).toThrow("generation is no longer active");
});

it("limits disabled Desktop authoring to newly created workspaces and preserves capability checks", async () => {
  const scope = createActivationScope(1);
  const installation: PluginInstallation = {
    id: "authoring",
    packageId: "authoring",
    owner: "desktop",
    version: "1.0.0",
    generation: 1,
    enabled: false,
    declaredCapabilities: ["agents.events", "agents.create"],
    grantedCapabilities: ["agents.events", "agents.create"],
  };
  const workspace = {
    id: "new-workspace",
    agents: { create: async () => ({ id: "new-agent" }) },
    archive() {
      throw new Error("Existing workspace mutation reached the host");
    },
  };
  const api = {
    workspaces: {
      create: async () => workspace,
      ref() {
        throw new Error("Existing workspace reached the host");
      },
    },
    agents: {
      create() {
        throw new Error("Unplaced agent creation reached the host");
      },
    },
  } as unknown as OmpApi;
  const managed = createPluginOmpApi(api, installation, scope, { mode: "manage" });
  const created = await managed.workspaces.create({
    source: { kind: "directory", path: "/tmp/authoring" },
  });
  await created.agents.create({ config: { provider: "codex/test" } });
  expect(() => created.archive()).toThrow("Agent operations are unavailable in management mode");
  expect(() => managed.workspaces.ref("existing")).toThrow(
    "Agent operations are unavailable in management mode",
  );
  expect(() => managed.agents.create({ config: { provider: "codex/test" }, cwd: "/tmp" })).toThrow(
    "Agent operations are unavailable in management mode",
  );
  const unapproved = createPluginOmpApi(
    api,
    { ...installation, grantedCapabilities: ["agents.events"] },
    scope,
    { mode: "manage" },
  );
  expect(() =>
    unapproved.workspaces.create({ source: { kind: "directory", path: "/tmp/authoring" } }),
  ).toThrow("Plugin capability is not granted: agents.create");
  const daemon = createPluginOmpApi(api, { ...installation, owner: "daemon" }, scope, {
    mode: "manage",
  });
  expect(() =>
    daemon.workspaces.create({ source: { kind: "directory", path: "/tmp/authoring" } }),
  ).toThrow("Agent operations are unavailable in management mode");
  await scope.dispose();
  expect(() => created.agents.create({ config: { provider: "codex/test" } })).toThrow(
    "Plugin generation is no longer active",
  );
});

const teamInstallation: PluginInstallation = {
  id: "team-observer",
  packageId: "team-observer",
  owner: "desktop",
  version: "1.0.0",
  generation: 1,
  enabled: true,
  declaredCapabilities: ["agents.events"],
  grantedCapabilities: ["agents.events"],
};

it.each([false, true])(
  "requires declared and granted team capabilities (legacy: %s)",
  async (legacy) => {
    const scope = createActivationScope(1);
    const leadId = "11111111-1111-4111-8111-111111111111";
    const api = {
      teams: {
        get: async () => null,
        setNote: async () => undefined,
      },
    } as unknown as OmpApi;
    const options = { mode: "active", legacy } as const;
    const eventsOnly = createPluginOmpApi(api, teamInstallation, scope, options);
    await expect(eventsOnly.teams.get(leadId)).resolves.toBeNull();
    expect(() => eventsOnly.teams.setNote(leadId, { key: "k", value: "v" })).toThrow(
      /agents.prompt/,
    );

    const promptOnly = createPluginOmpApi(
      api,
      {
        ...teamInstallation,
        declaredCapabilities: ["agents.events", "agents.prompt"],
        grantedCapabilities: ["agents.prompt"],
      },
      scope,
      options,
    );
    expect(() => promptOnly.teams.get(leadId)).toThrow(/agents.events/);
    await promptOnly.teams.setNote(leadId, { key: "k", value: "v" });

    const undeclared = createPluginOmpApi(
      api,
      { ...teamInstallation, declaredCapabilities: [] },
      scope,
      options,
    );
    expect(() => undeclared.teams.get(leadId)).toThrow(/agents.events/);
    await scope.dispose();
  },
);

it("releases team watches acquired before or after activation disposal", async () => {
  const inTime = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const tooLate = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const { promise: pending, resolve: complete } = Promise.withResolvers<OmpTeamWatch>();
  const api = {
    teams: {
      watch: vi
        .fn<OmpApi["teams"]["watch"]>()
        .mockResolvedValueOnce({ view: null, unsubscribe: inTime })
        .mockReturnValueOnce(pending),
    },
  } as unknown as OmpApi;
  const scope = createActivationScope(1);
  const omp = createPluginOmpApi(api, teamInstallation, scope, { mode: "active" });
  const lease = await omp.teams.watch("11111111-1111-4111-8111-111111111111");
  const lateLease = omp.teams.watch("22222222-2222-4222-8222-222222222222");

  await scope.dispose();
  expect(inTime).toHaveBeenCalledTimes(1);
  await lease.unsubscribe();
  expect(inTime).toHaveBeenCalledTimes(1);
  complete({ view: null, unsubscribe: tooLate });
  await expect(lateLease).rejects.toThrow(/generation is no longer active/);
  expect(tooLate).toHaveBeenCalledTimes(1);
});
