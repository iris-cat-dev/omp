// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineRpc,
  PluginAttachmentResolveSchema,
  PluginFileAttachmentChunkSchema,
  PluginFileAttachmentReadSchema,
  PluginResolvedAttachmentBundleSchema,
  type PluginResolvedAttachmentBundle,
} from "@omp-desktop/plugin";
import { createActivationScope } from "@omp-desktop/plugin/host";
import type {
  AttachmentMetadata,
  ExternalTextComposerAttachment,
  UserComposerAttachment,
} from "@/attachments/types";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { setupPluginClient } from "./context";
import { pluginClientRegistry, type PluginClientInstance } from "./registry";
import {
  ExternalTextAttachmentFrame,
  ExternalTextAttachmentPill,
  usePluginAttachmentPicker,
} from "./attachments";

const { mockPersistAttachmentFromBytes, mockDeleteAttachments } = vi.hoisted(() => ({
  mockPersistAttachmentFromBytes: vi.fn(),
  mockDeleteAttachments: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBytes: (...args: unknown[]) => mockPersistAttachmentFromBytes(...args),
  deleteAttachments: (...args: unknown[]) => mockDeleteAttachments(...args),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Text: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ScrollView: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Pressable: ({
    children,
    onPress,
    testID,
    disabled,
    accessibilityRole,
    accessibilityState,
  }: {
    children: React.ReactNode;
    onPress?: () => void;
    testID?: string;
    disabled?: boolean;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean };
  }) => (
    <button
      type="button"
      data-testid={testID}
      role={accessibilityRole === "checkbox" ? "checkbox" : undefined}
      aria-checked={
        accessibilityRole === "checkbox" ? Boolean(accessibilityState?.checked) : undefined
      }
      onClick={onPress}
      disabled={disabled}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  useUnistyles: () => ({ theme: { colors: { foregroundMuted: "gray" } } }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./icons", () => ({ resolvePluginIcon: () => () => <svg /> }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => {
    throw new Error("The attachment picker does not acquire an OMP session");
  },
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    header,
    footer,
  }: {
    visible: boolean;
    children: React.ReactNode;
    header?: {
      title?: string;
      subtitle?: React.ReactNode;
      back?: { onPress: () => void; label?: string };
      search?: { onChange: (value: string) => void; testID?: string };
    };
    footer?: React.ReactNode;
  }) => {
    const onChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => header?.search?.onChange(event.target.value),
      [header],
    );
    return visible ? (
      <div>
        {header?.back ? (
          <button type="button" data-testid="sheet-header-back" onClick={header.back.onPress}>
            {header.back.label ?? "back"}
          </button>
        ) : null}
        {header?.title ? <h2>{header.title}</h2> : null}
        {header?.subtitle}
        {header?.search ? <input data-testid={header.search.testID} onChange={onChange} /> : null}
        {children}
        {footer}
      </div>
    ) : null;
  },
}));
vi.mock("@/components/attachment-pill", () => ({
  AttachmentPill: ({
    children,
    onOpen,
    openAccessibilityLabel,
  }: {
    children: React.ReactNode;
    onOpen: () => void;
    openAccessibilityLabel: string;
  }) => (
    <button type="button" aria-label={openAccessibilityLabel} onClick={onOpen}>
      {children}
    </button>
  ),
  AttachmentFrame: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  AttachmentLabel: ({ title }: { title: string }) => <span>{title}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    loading,
    testID,
  }: {
    children: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled || loading} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: () => {
    throw new Error("This scenario does not open external URLs");
  },
}));

const instances: PluginClientInstance[] = [];
const textOnlyDraft = {
  modelId: "text",
  models: [
    { id: "text", provider: "omp" as const, label: "Text", metadata: { supportsImages: false } },
  ],
};
const liveModel = { provider: "omp", modelId: "current" };
const resource = {
  id: "42",
  identifier: "DOC-42",
  title: "Saved source document",
  url: "https://example.com/42",
  text: "Complete source text\nStill readable after uninstall.",
  resourceType: "document",
};
const search = defineRpc({
  name: "search",
  input: z.object({ query: z.string() }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        identifier: z.string(),
        title: z.string(),
        url: z.string(),
        text: z.string(),
        resourceType: z.string(),
      }),
    ),
  }),
});
const unavailable = (): never => {
  throw new Error("Unexpected host API access");
};
async function install(hostId: string, owner: "desktop" | "daemon", title: string) {
  const instance = await setupPluginClient({
    activationSource: owner,
    hostId,
    installation: {
      id: "same-name",
      packageId: "fixture",
      owner,
      version: "1.0.0",
      generation: 1,
      enabled: true,
      declaredCapabilities: [],
      grantedCapabilities: [],
    },
    mode: "active",
    format: "package",
    scope: createActivationScope(1),
    services: {
      getOmp: unavailable,
      storage: { get: async () => unavailable(), patch: async () => unavailable() },
      secrets: {
        configured: async () => unavailable(),
        set: async () => unavailable(),
        delete: async () => unavailable(),
      },
      native: { invoke: async () => unavailable(), subscribe: unavailable },
      invoke: async (method) => {
        if (method !== "search") throw new Error("Unknown fixture RPC");
        return { items: [resource] };
      },
    },
    setup(ctx) {
      ctx.addAttachmentSource({
        id: "source",
        title,
        icon: "Paperclip",
        pickerTitle: title,
        searchPlaceholder: "Search",
        search,
      });
    },
  });
  if (!instance) throw new Error("Attachment fixture activation was cancelled");
  instances.push(instance);
  pluginClientRegistry.replace(instance);
  return instance;
}
function Picker({
  hostId,
  draftId,
  model,
  onAttach,
  onAttachBatch,
  onAttachFile,
}: {
  hostId: string;
  draftId?: string;
  model?: Parameters<typeof usePluginAttachmentPicker>[0]["model"];
  onAttach: (attachment: ExternalTextComposerAttachment) => void;
  onAttachBatch?: (attachments: UserComposerAttachment[]) => void;
  onAttachFile?: Parameters<typeof usePluginAttachmentPicker>[0]["onAttachFile"];
}) {
  const { menuItems, picker } = usePluginAttachmentPicker({
    hostId,
    draftId,
    disabled: false,
    model,
    onAttach,
    onAttachBatch,
    onAttachFile,
  });
  return (
    <>
      {menuItems.map((item) => (
        <button type="button" key={item.id} onClick={item.onSelect}>
          {item.label}
        </button>
      ))}
      {picker}
    </>
  );
}
afterEach(async () => {
  cleanup();
  mockPersistAttachmentFromBytes.mockReset();
  mockDeleteAttachments.mockClear();
  await Promise.all(
    instances.splice(0).map(async (instance) => {
      pluginClientRegistry.remove(instance.key, instance.scope);
      await instance.scope.dispose();
    }),
  );
});

describe("external attachment source ownership", () => {
  it("offers this device's sources with only the selected daemon's sources", async () => {
    await install("desktop", "desktop", "Local source");
    await install("host-a", "daemon", "Host A source");
    await install("host-b", "daemon", "Host B source");
    const onAttach = vi.fn();
    const view = render(<Picker hostId="host-b" onAttach={onAttach} />);
    expect(screen.getByRole("button", { name: "Local source" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Host B source" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Host A source" })).toBeNull();
    view.rerender(<Picker hostId="host-a" onAttach={onAttach} />);
    expect(screen.getByRole("button", { name: "Local source" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Host A source" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Host B source" })).toBeNull();
  });
  it("keeps local snapshot identity across host switches and reads it after source removal", async () => {
    const local = await install("desktop", "desktop", "Local source");
    await install("desktop", "daemon", "Daemon named desktop");
    const onAttach = vi.fn<(attachment: ExternalTextComposerAttachment) => void>();
    const view = render(<Picker hostId="desktop" onAttach={onAttach} />);
    fireEvent.click(screen.getByRole("button", { name: "Local source" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-42"));
    await waitFor(() => expect(onAttach).toHaveBeenCalledTimes(1));
    const saved = onAttach.mock.calls[0][0];
    expect(JSON.parse(saved.id)).toEqual(["desktop", "desktop", "same-name", "source", "42"]);
    expect(saved.text).toBe(resource.text);
    view.rerender(<Picker hostId="host-b" onAttach={onAttach} />);
    fireEvent.click(screen.getByRole("button", { name: "Local source" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-42"));
    expect(onAttach.mock.calls[1][0].id).toBe(saved.id);
    view.unmount();
    pluginClientRegistry.remove(local.key, local.scope);
    await local.scope.dispose();
    const draft = render(
      <ExternalTextAttachmentPill
        attachment={saved}
        index={0}
        disabled={false}
        onRemove={unavailable}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: resource.title }));
    expect(screen.getByText(/Complete source text.*Still readable after uninstall\./)).toBeTruthy();
    draft.unmount();
    render(
      <ExternalTextAttachmentFrame
        title={saved.title}
        text={saved.text}
        externalResource={saved.externalResource}
      >
        <span>{saved.title}</span>
      </ExternalTextAttachmentFrame>,
    );
    fireEvent.click(screen.getByRole("button", { name: resource.title }));
    expect(screen.getByText(/Complete source text.*Still readable after uninstall\./)).toBeTruthy();
  });
});

describe("local file attachments", () => {
  const zip = {
    kind: "file",
    id: "archive",
    identifier: "Today",
    title: "工单.zip",
    fileName: "工单.zip",
    size: 5,
    mimeType: "application/zip",
  };
  const readFile = defineRpc({
    name: "read-file",
    input: z.object({ id: z.string(), offset: z.number(), size: z.number() }),
    output: z.object({ data: z.string() }),
  });
  const list = defineRpc({
    name: "archive-list",
    input: z.object({ query: z.string() }),
    output: z.object({ items: z.array(z.unknown()) }),
  });
  async function installZipSource(load: () => Promise<{ data: string }>, id = zip.id) {
    const instance = await setupPluginClient({
      activationSource: "desktop",
      hostId: "desktop",
      installation: {
        id: "zip",
        packageId: "zip",
        owner: "desktop",
        version: "1.0.0",
        generation: 1,
        enabled: true,
        declaredCapabilities: [],
        grantedCapabilities: [],
      },
      mode: "active",
      format: "package",
      scope: createActivationScope(1),
      services: {
        getOmp: unavailable,
        storage: { get: async () => unavailable(), patch: async () => unavailable() },
        secrets: {
          configured: async () => unavailable(),
          set: async () => unavailable(),
          delete: async () => unavailable(),
        },
        native: { invoke: async () => unavailable(), subscribe: unavailable },
        invoke: async (method) => {
          if (method === "archive-list") return { items: [{ ...zip, id }] };
          if (method === "read-file") return load();
          throw new Error(`Unknown fixture RPC: ${method}`);
        },
      },
      setup(ctx) {
        ctx.addAttachmentSource({
          id: "zip",
          title: "聊天记录",
          icon: "Archive",
          pickerTitle: "聊天记录",
          searchPlaceholder: "Search",
          search: list,
          readFile,
        });
      },
    });
    if (!instance) throw new Error("Attachment fixture activation was cancelled");
    instances.push(instance);
    pluginClientRegistry.replace(instance);
  }

  it("opens only the selected archive and refuses incomplete bytes", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ data: "UEsDBA==" })
      .mockResolvedValueOnce({ data: "UEsDBP8=" });
    await installZipSource(load);
    const onAttachFile = vi.fn(async () => {});
    render(
      <Picker hostId="host-a" draftId="a" onAttach={unavailable} onAttachFile={onAttachFile} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "聊天记录" }));
    const item = await screen.findByTestId("plugin-attachment-result-archive");
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(item);
    expect(await screen.findByText("Plugin file is incomplete.")).toBeTruthy();
    expect(onAttachFile).not.toHaveBeenCalled();
    fireEvent.click(item);
    await waitFor(() =>
      expect(onAttachFile).toHaveBeenCalledWith(
        {
          fileName: "工单.zip",
          mimeType: "application/zip",
          bytes: new Uint8Array([0x50, 0x4b, 3, 4, 255]),
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it("lets a legacy file source use an empty string as its default file ID", async () => {
    await installZipSource(async () => ({ data: "UEsDBP8=" }), "");
    const onAttachFile = vi.fn(async () => {});
    render(<Picker hostId="host-a" onAttach={unavailable} onAttachFile={onAttachFile} />);
    fireEvent.click(screen.getByRole("button", { name: "聊天记录" }));
    fireEvent.click(await screen.findByRole("button", { name: /工单\.zip/ }));
    await waitFor(() =>
      expect(onAttachFile).toHaveBeenCalledWith(
        expect.objectContaining({ bytes: new Uint8Array([0x50, 0x4b, 3, 4, 255]) }),
        expect.any(AbortSignal),
      ),
    );
  });

  it("does not attach a delayed read to a different conversation on the same host", async () => {
    const { promise, resolve } = Promise.withResolvers<{ data: string }>();
    const load = vi.fn(() => promise);
    await installZipSource(load);
    const onAttachFile = vi.fn(async () => {});
    const view = render(
      <Picker hostId="host-a" draftId="a" onAttach={unavailable} onAttachFile={onAttachFile} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "聊天记录" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-archive"));
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    view.rerender(
      <Picker hostId="host-a" draftId="b" onAttach={unavailable} onAttachFile={onAttachFile} />,
    );
    await act(async () => {
      resolve({ data: "UEsDBP8=" });
    });
    expect(onAttachFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId("plugin-attachment-result-archive")).toBeNull();
  });
});

describe("resolved attachment bundle preview and atomic draft staging", () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff]);
  const recordItem = {
    kind: "file" as const,
    id: "record-1",
    identifier: "Today",
    title: "群聊报错.zip",
    fileName: "群聊报错.zip",
    size: zipBytes.byteLength,
    mimeType: "application/zip",
  };
  const resolvedBundle: PluginResolvedAttachmentBundle = {
    title: "群聊报错记录",
    subtitle: "2026-12-28 · 2 张图片",
    quotedText: {
      text: "用户反馈点击按钮后白屏",
      label: "聊天正文",
    },
    images: [
      {
        id: "img-1",
        fileName: "shot-1.png",
        mimeType: "image/png",
        size: pngBytes.byteLength,
        width: 1280,
        height: 720,
        label: "截图 1",
        defaultSelected: true,
      },
      {
        id: "img-2",
        fileName: "shot-2.jpg",
        mimeType: "image/jpeg",
        size: jpegBytes.byteLength,
        width: 800,
        height: 600,
        defaultSelected: true,
      },
    ],
    warnings: [{ level: "info", message: "已忽略 1 条语音消息" }],
    rawFile: recordItem,
  };

  const list = defineRpc({
    name: "records.list",
    input: z.object({ query: z.string() }),
    output: z.object({ items: z.array(z.unknown()) }),
  });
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

  async function installResolvableSource(options: {
    owner?: "desktop" | "daemon";
    hostId?: string;
    title?: string;
    generation?: number;
    listImpl?: (query: string) => Promise<{ items: unknown[] }>;
    resolveImpl: (id: string) => Promise<PluginResolvedAttachmentBundle>;
    readImpl: (input: { id: string; offset: number; size: number }) => Promise<{ data: string }>;
  }) {
    const owner = options.owner ?? "desktop";
    const hostId = options.hostId ?? "desktop";
    const title = options.title ?? "聊天记录解析";
    const generation = options.generation ?? 1;
    const instance = await setupPluginClient({
      activationSource: owner,
      hostId,
      installation: {
        id: `resolver-${owner}-${hostId}`,
        packageId: "resolver",
        owner,
        version: "1.0.0",
        generation,
        enabled: true,
        declaredCapabilities: [],
        grantedCapabilities: [],
      },
      mode: "active",
      format: "package",
      scope: createActivationScope(generation),
      services: {
        getOmp: unavailable,
        storage: { get: async () => unavailable(), patch: async () => unavailable() },
        secrets: {
          configured: async () => unavailable(),
          set: async () => unavailable(),
          delete: async () => unavailable(),
        },
        native: { invoke: async () => unavailable(), subscribe: unavailable },
        invoke: async (method, input) => {
          if (method === "records.list") {
            return options.listImpl
              ? options.listImpl((input as { query: string }).query)
              : { items: [recordItem] };
          }
          if (method === "records.resolve") {
            return options.resolveImpl((input as { id: string }).id);
          }
          if (method === "records.read") {
            return options.readImpl(input as { id: string; offset: number; size: number });
          }
          throw new Error(`Unknown fixture RPC: ${method}`);
        },
      },
      setup(ctx) {
        ctx.addAttachmentSource({
          id: "chat-records",
          title,
          icon: "Archive",
          pickerTitle: title,
          searchPlaceholder: "Search",
          search: list,
          readFile,
          resolveAttachment,
        });
      },
    });
    if (!instance) throw new Error("Resolver fixture activation was cancelled");
    instances.push(instance);
    pluginClientRegistry.replace(instance);
    return instance;
  }

  it("opens preview without uploading, shows vision warning, and atomically writes quoted_content + images to draft", async () => {
    const readCalls: string[] = [];
    await installResolvableSource({
      resolveImpl: async () => resolvedBundle,
      readImpl: async ({ id }) => {
        readCalls.push(id);
        const data =
          id === "img-1"
            ? Buffer.from(pngBytes).toString("base64")
            : Buffer.from(jpegBytes).toString("base64");
        return { data };
      },
    });

    let persistSeq = 0;
    mockPersistAttachmentFromBytes.mockImplementation(
      async (input: {
        bytes: Uint8Array;
        mimeType: string;
        fileName: string;
      }): Promise<AttachmentMetadata> => ({
        id: `persisted-${++persistSeq}`,
        mimeType: input.mimeType,
        storageType: "desktop-file",
        storageKey: `/tmp/desktop-attachments/persisted-${persistSeq}`,
        fileName: input.fileName,
        byteSize: input.bytes.byteLength,
        createdAt: 1_700_000_000_000,
      }),
    );

    const onAttachBatch = vi.fn();
    const onAttachFile = vi.fn(async () => {});
    render(
      <Picker
        hostId="host-a"
        draftId="draft-1"
        model={textOnlyDraft}
        onAttach={unavailable}
        onAttachBatch={onAttachBatch}
        onAttachFile={onAttachFile}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "聊天记录解析" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));

    expect(await screen.findByTestId("plugin-attachment-resolved-preview")).toBeTruthy();
    expect(screen.getByText("用户反馈点击按钮后白屏")).toBeTruthy();
    expect(screen.getByText("已忽略 1 条语音消息")).toBeTruthy();
    expect(screen.getByText("plugins.attachments.modelMayNotSupportImages")).toBeTruthy();
    expect(readCalls).toEqual([]);
    expect(onAttachFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("plugin-attachment-preview-confirm"));

    await waitFor(() => expect(onAttachBatch).toHaveBeenCalledTimes(1));
    expect(readCalls).toEqual(["img-1", "img-2"]);
    expect(onAttachFile).not.toHaveBeenCalled();
    expect(mockDeleteAttachments).not.toHaveBeenCalled();
    const committed = onAttachBatch.mock.calls[0][0] as UserComposerAttachment[];
    expect(committed).toHaveLength(3);
    expect(committed[0]).toMatchObject({
      kind: "quoted_content",
      text: "用户反馈点击按钮后白屏",
    });
    expect(committed[1]).toMatchObject({
      kind: "image",
      metadata: { id: "persisted-1", fileName: "shot-1.png", mimeType: "image/png" },
    });
    expect(committed[2]).toMatchObject({
      kind: "image",
      metadata: { id: "persisted-2", fileName: "shot-2.jpg", mimeType: "image/jpeg" },
    });
  });

  it("updates the live image warning when the selected host's model capability changes", async () => {
    await installResolvableSource({
      resolveImpl: async () => resolvedBundle,
      readImpl: unavailable,
    });
    const client = new QueryClient();
    const update = (hostId: string, supportsImages: boolean) =>
      client.setQueryData(providersSnapshotQueryKey(hostId), {
        entries: [{ provider: "omp", models: [{ id: "current", metadata: { supportsImages } }] }],
      });
    update("host-a", false);
    update("host-b", true);
    render(
      <QueryClientProvider client={client}>
        <Picker
          hostId="host-a"
          model={liveModel}
          onAttach={unavailable}
          onAttachBatch={unavailable}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "聊天记录解析" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));
    const warning = "plugins.attachments.modelMayNotSupportImages";
    expect(await screen.findByText(warning)).toBeTruthy();
    update("host-a", true);
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
    expect(screen.getByText("已忽略 1 条语音消息")).toBeTruthy();
  });

  it("cleans up temporary persisted images and keeps draft unchanged on failure or conversation switch", async () => {
    const firstPersisted: AttachmentMetadata = {
      id: "temp-1",
      mimeType: "image/png",
      storageType: "desktop-file",
      storageKey: "/tmp/desktop-attachments/temp-1",
      fileName: "shot-1.png",
      byteSize: pngBytes.byteLength,
      createdAt: 1_700_000_000_000,
    };
    mockPersistAttachmentFromBytes.mockResolvedValue(firstPersisted);

    const { promise: secondImageRead, resolve: finishSecondRead } = Promise.withResolvers<{
      data: string;
    }>();
    let failMode: "corrupt" | "hang" = "corrupt";
    await installResolvableSource({
      resolveImpl: async () => resolvedBundle,
      readImpl: async ({ id }) => {
        if (id === "img-1") return { data: Buffer.from(pngBytes).toString("base64") };
        if (failMode === "corrupt") {
          return { data: Buffer.from("not-a-jpeg").toString("base64") };
        }
        return secondImageRead;
      },
    });

    const onAttachBatch = vi.fn();
    const view = render(
      <Picker
        hostId="host-a"
        draftId="draft-1"
        onAttach={unavailable}
        onAttachBatch={onAttachBatch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "聊天记录解析" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));
    await screen.findByTestId("plugin-attachment-preview-confirm");

    // 1. Corrupt second image rejects and rolls back first image
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-confirm"));
    await waitFor(() => expect(mockDeleteAttachments).toHaveBeenCalledWith([firstPersisted]));
    expect(onAttachBatch).not.toHaveBeenCalled();

    // 2. Switching draft mid-commit aborts and rolls back first image
    mockDeleteAttachments.mockClear();
    failMode = "hang";
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-confirm"));
    await waitFor(() => expect(mockPersistAttachmentFromBytes).toHaveBeenCalledTimes(2));
    view.rerender(
      <Picker
        hostId="host-a"
        draftId="draft-2"
        onAttach={unavailable}
        onAttachBatch={onAttachBatch}
      />,
    );
    await act(async () => {
      finishSecondRead({ data: Buffer.from(jpegBytes).toString("base64") });
    });
    await waitFor(() => expect(mockDeleteAttachments).toHaveBeenCalledWith([firstPersisted]));
    expect(onAttachBatch).not.toHaveBeenCalled();
  });

  it("supports explicit rawFile fallback attachment and blocks daemon resolveAttachment sources", async () => {
    await installResolvableSource({
      owner: "desktop",
      hostId: "desktop",
      title: "本地解析源",
      resolveImpl: async () => resolvedBundle,
      readImpl: async ({ id }) => {
        expect(id).toBe("record-1");
        return { data: Buffer.from(zipBytes).toString("base64") };
      },
    });
    await installResolvableSource({
      owner: "daemon",
      hostId: "host-a",
      title: "远程非法解析源",
      resolveImpl: async () => resolvedBundle,
      readImpl: async () => ({ data: Buffer.from(zipBytes).toString("base64") }),
    });

    const onAttachBatch = vi.fn();
    const onAttachFile = vi.fn(async () => {});
    render(
      <Picker
        hostId="host-a"
        draftId="draft-1"
        onAttach={unavailable}
        onAttachBatch={onAttachBatch}
        onAttachFile={onAttachFile}
      />,
    );

    expect(screen.queryByRole("button", { name: "远程非法解析源" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "本地解析源" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));
    fireEvent.click(await screen.findByTestId("plugin-attachment-preview-attach-raw"));

    await waitFor(() =>
      expect(onAttachFile).toHaveBeenCalledWith(
        {
          fileName: "群聊报错.zip",
          mimeType: "application/zip",
          bytes: zipBytes,
        },
        expect.any(AbortSignal),
      ),
    );
    expect(onAttachBatch).not.toHaveBeenCalled();
  });

  it("supports resolve retry, image selection toggles, and returning to search", async () => {
    let attempts = 0;
    await installResolvableSource({
      resolveImpl: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("ZIP 解压失败");
        return resolvedBundle;
      },
      readImpl: async () => ({ data: Buffer.from(pngBytes).toString("base64") }),
    });

    const onAttachBatch = vi.fn();
    render(
      <Picker
        hostId="host-a"
        draftId="draft-1"
        onAttach={unavailable}
        onAttachBatch={onAttachBatch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "聊天记录解析" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));

    expect(await screen.findByText("ZIP 解压失败")).toBeTruthy();
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-retry"));
    expect(await screen.findByTestId("plugin-attachment-preview-image-img-1")).toBeTruthy();

    // Deselect all images: quotedText still allows committing
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-deselect-all"));
    expect(
      screen.getByTestId("plugin-attachment-preview-image-img-1").getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen.getByTestId("plugin-attachment-preview-image-img-2").getAttribute("aria-checked"),
    ).toBe("false");

    // Select all images back
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-select-all"));
    expect(
      screen.getByTestId("plugin-attachment-preview-image-img-1").getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByTestId("plugin-attachment-preview-image-img-2").getAttribute("aria-checked"),
    ).toBe("true");

    // Back returns to search list
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-back"));
    expect(screen.queryByTestId("plugin-attachment-resolved-preview")).toBeNull();
    expect(screen.getByTestId("plugin-attachment-result-record-1")).toBeTruthy();
  });

  it("clears search query when returning from preview and resets preview when plugin reloads", async () => {
    const queries: string[] = [];
    const gen1 = await installResolvableSource({
      generation: 1,
      listImpl: async (query) => {
        queries.push(query);
        return { items: [recordItem] };
      },
      resolveImpl: async () => ({
        ...resolvedBundle,
        warnings: [
          { level: "info", message: "重复提示" },
          { level: "info", message: "重复提示" },
        ],
      }),
      readImpl: async () => ({ data: Buffer.from(pngBytes).toString("base64") }),
    });

    const onAttachBatch = vi.fn();
    render(
      <Picker
        hostId="host-a"
        draftId="draft-1"
        onAttach={unavailable}
        onAttachBatch={onAttachBatch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "聊天记录解析" }));
    await screen.findByTestId("plugin-attachment-result-record-1");
    fireEvent.change(screen.getByTestId("plugin-attachment-search"), {
      target: { value: "工单" },
    });
    await waitFor(() => expect(queries).toContain("工单"));

    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));
    expect(await screen.findByTestId("plugin-attachment-resolved-preview")).toBeTruthy();
    expect(screen.getAllByText("重复提示")).toHaveLength(2);

    // Back clears query so search box and results stay in sync
    queries.length = 0;
    fireEvent.click(screen.getByTestId("plugin-attachment-preview-back"));
    expect(screen.queryByTestId("plugin-attachment-resolved-preview")).toBeNull();
    await waitFor(() => expect(queries).toContain(""));

    // Re-enter preview, then reload the plugin to generation 2 -> preview resets
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-record-1"));
    expect(await screen.findByTestId("plugin-attachment-resolved-preview")).toBeTruthy();

    await act(async () => {
      pluginClientRegistry.remove(gen1.key, gen1.scope);
      await gen1.scope.dispose();
      await installResolvableSource({
        generation: 2,
        resolveImpl: async () => resolvedBundle,
        readImpl: async () => ({ data: Buffer.from(pngBytes).toString("base64") }),
      });
    });

    await waitFor(() =>
      expect(screen.queryByTestId("plugin-attachment-resolved-preview")).toBeNull(),
    );
    expect(onAttachBatch).not.toHaveBeenCalled();
  });
});
