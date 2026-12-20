import { describe, expect, it, vi } from "vitest";
import type { PluginLocalModelBridgeDecision } from "@omp-desktop/plugin";
import type { DaemonEvent, DaemonEventHandler } from "@omp-desktop/client/internal/daemon-client";
import type { LocalModel, LocalModelInferenceRequest } from "@omp-desktop/protocol/local-models";
import { LocalModelBridgeController, type LocalModelBridgeClient } from "./local-model-bridge";
import { LocalModelBridgePolicyRegistry } from "./local-model-bridge-policy";

class BridgeClient implements LocalModelBridgeClient {
  listeners = new Set<DaemonEventHandler>();
  models: LocalModel[] = [{ provider: "test", id: "model", api: "openai-responses" }];
  openLocalModelSource = vi.fn(async () => ({ models: this.models }));
  closeLocalModelSource = vi.fn(async () => undefined);
  requestLocalModel = vi.fn<LocalModelBridgeClient["requestLocalModel"]>();
  cancelLocalModel = vi.fn<LocalModelBridgeClient["cancelLocalModel"]>();
  attachLocalModels = vi.fn<LocalModelBridgeClient["attachLocalModels"]>(async () => undefined);
  detachLocalModels = vi.fn(async () => undefined);
  sendLocalModelFrame = vi.fn<LocalModelBridgeClient["sendLocalModelFrame"]>();
  subscribe(handler: DaemonEventHandler) {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
  emit(event: DaemonEvent) {
    for (const listener of this.listeners) listener(event);
  }
}

const body: LocalModelInferenceRequest = {
  modelId: "test/model",
  context: { messages: [] },
  stream: true,
};

function selectSource(
  controller: LocalModelBridgeController,
  serverId: string,
  modelSource: "local" | "remote" = "local",
) {
  controller.setProfile(serverId, { serverId, modelSource });
}

describe("local model bridge lifecycle", () => {
  it("leaves an unselected host's model ownership unchanged until explicitly selected", async () => {
    const controller = new LocalModelBridgeController();
    const local = new BridgeClient();
    const remote = new BridgeClient();
    controller.setProfile("paired", { serverId: "paired" });
    const source = { client: local, generation: "1" };
    const connections = new Map([["paired", { client: remote, generation: "1" }]]);
    controller.reconcile(source, connections);
    expect(controller.getStatus("paired")?.status).toBe("remote");
    expect(local.openLocalModelSource).not.toHaveBeenCalled();
    expect(remote.attachLocalModels).not.toHaveBeenCalled();
    expect(remote.detachLocalModels).not.toHaveBeenCalled();
    selectSource(controller, "paired");
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("paired")?.status).toBe("ready"));
    selectSource(controller, "paired", "remote");
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("paired")?.status).toBe("remote"));
    expect(remote.detachLocalModels).toHaveBeenCalledTimes(1);
  });

  it("namespaces same request IDs across arbitrary hosts using local models", async () => {
    const controller = new LocalModelBridgeController();
    const local = new BridgeClient();
    const first = new BridgeClient();
    const second = new BridgeClient();
    selectSource(controller, "first");
    selectSource(controller, "second");
    first.attachLocalModels.mockImplementation(async () => {
      first.emit({ type: "local_model_request", requestId: "shared", body });
    });
    controller.reconcile(
      { client: local, generation: "1" },
      new Map([
        ["first", { client: first, generation: "1" }],
        ["second", { client: second, generation: "1" }],
      ]),
    );
    await vi.waitFor(() => expect(controller.getStatus("second")?.status).toBe("ready"));
    second.emit({ type: "local_model_request", requestId: "shared", body });
    expect(local.openLocalModelSource).toHaveBeenCalledTimes(1);
    const firstId = local.requestLocalModel.mock.calls[0]![0];
    const secondId = local.requestLocalModel.mock.calls[1]![0];
    expect(firstId).not.toBe(secondId);
    local.emit({
      type: "local_model_frame",
      requestId: secondId,
      frame: { type: "chunk", data: "second only" },
    });
    expect(first.sendLocalModelFrame).not.toHaveBeenCalled();
    expect(second.sendLocalModelFrame).toHaveBeenCalledWith("shared", {
      type: "chunk",
      data: "second only",
    });
    first.emit({ type: "local_model_cancel", requestId: "shared" });
    expect(local.cancelLocalModel).toHaveBeenCalledWith(firstId);
    expect(local.cancelLocalModel).not.toHaveBeenCalledWith(secondId);
  });

  it("cancels disconnected requests, ignores stale frames, and never detaches on source loss", async () => {
    const controller = new LocalModelBridgeController();
    const local = new BridgeClient();
    const remote = new BridgeClient();
    selectSource(controller, "remote");
    const connections = new Map([["remote", { client: remote, generation: "1" }]]);
    controller.reconcile({ client: local, generation: "1" }, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    remote.emit({ type: "local_model_request", requestId: "pending", body });
    const localId = local.requestLocalModel.mock.calls[0]![0];
    controller.reconcile(null, connections);
    expect(local.cancelLocalModel).toHaveBeenCalledWith(localId);
    expect(remote.detachLocalModels).not.toHaveBeenCalled();
    expect(controller.getStatus("remote")?.status).toBe("error");
    remote.sendLocalModelFrame.mockClear();
    local.emit({
      type: "local_model_frame",
      requestId: localId,
      frame: { type: "chunk", data: "stale" },
    });
    expect(remote.sendLocalModelFrame).not.toHaveBeenCalled();
    remote.emit({ type: "local_model_request", requestId: "offline", body });
    expect(remote.sendLocalModelFrame).toHaveBeenCalledWith(
      "offline",
      expect.objectContaining({ type: "error" }),
    );
    local.models = [{ provider: "new", id: "current", api: "openai-responses" }];
    controller.reconcile({ client: local, generation: "2" }, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    expect(remote.attachLocalModels).toHaveBeenLastCalledWith(local.models);
  });

  it("cancels only the disconnected host and detaches only when remote source is explicit", async () => {
    const controller = new LocalModelBridgeController();
    const local = new BridgeClient();
    const first = new BridgeClient();
    const second = new BridgeClient();
    selectSource(controller, "first");
    selectSource(controller, "second");
    const source = { client: local, generation: "1" };
    const secondConnection = { client: second, generation: "1" };
    controller.reconcile(
      source,
      new Map([
        ["first", { client: first, generation: "1" }],
        ["second", secondConnection],
      ]),
    );
    await vi.waitFor(() => expect(controller.getStatus("second")?.status).toBe("ready"));
    first.emit({ type: "local_model_request", requestId: "first", body });
    second.emit({ type: "local_model_request", requestId: "second", body });
    const firstId = local.requestLocalModel.mock.calls[0]![0];
    const secondId = local.requestLocalModel.mock.calls[1]![0];
    controller.reconcile(source, new Map([["second", secondConnection]]));
    expect(local.cancelLocalModel).toHaveBeenCalledWith(firstId);
    expect(local.cancelLocalModel).not.toHaveBeenCalledWith(secondId);
    expect(local.closeLocalModelSource).not.toHaveBeenCalled();
    selectSource(controller, "second", "remote");
    controller.reconcile(source, new Map([["second", secondConnection]]));
    await vi.waitFor(() => expect(second.detachLocalModels).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(controller.getStatus("second")?.status).toBe("remote"));
    expect(local.closeLocalModelSource).toHaveBeenCalledTimes(1);
  });

  it("does not attach stale source-open results after switching to remote models", async () => {
    const controller = new LocalModelBridgeController();
    const local = new BridgeClient();
    const remote = new BridgeClient();
    const sourceOpen = Promise.withResolvers<{ models: LocalModel[] }>();
    local.openLocalModelSource.mockImplementation(() => sourceOpen.promise);
    selectSource(controller, "remote");
    const connections = new Map([["remote", { client: remote, generation: "1" }]]);
    controller.reconcile({ client: local, generation: "1" }, connections);
    await vi.waitFor(() => expect(local.openLocalModelSource).toHaveBeenCalled());
    selectSource(controller, "remote", "remote");
    controller.reconcile({ client: local, generation: "1" }, connections);
    sourceOpen.resolve({ models: local.models });
    await vi.waitFor(() => expect(remote.detachLocalModels).toHaveBeenCalled());
    expect(remote.attachLocalModels).toHaveBeenCalledExactlyOnceWith([]);
  });

  it("keeps explicit remote source usable on old daemons without bridge capability", async () => {
    const controller = new LocalModelBridgeController();
    const remote = new BridgeClient();
    selectSource(controller, "remote", "remote");
    controller.reconcile(
      null,
      new Map([["remote", { client: remote, generation: "1", supportsLocalModels: false }]]),
    );
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("remote"));
    expect(remote.attachLocalModels).not.toHaveBeenCalled();
    expect(remote.detachLocalModels).not.toHaveBeenCalled();
  });
});

function bridgeFixture() {
  const registry = new LocalModelBridgePolicyRegistry({
    getItem: () => null,
    setItem: () => undefined,
  });
  const controller = new LocalModelBridgeController(registry);
  const local = new BridgeClient();
  const remote = new BridgeClient();
  const source = { client: local, generation: "1" };
  const connections = new Map([["remote", { client: remote, generation: "1" }]]);
  controller.setProfile("remote", { serverId: "remote", label: "Office", modelSource: "local" });
  return { registry, controller, local, remote, source, connections };
}

describe("local model bridge admission", () => {
  it("clears the old catalog on lock and restores it when the policy returns", async () => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    const unaffected = new BridgeClient();
    selectSource(controller, "other");
    connections.set("other", { client: unaffected, generation: "1" });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    registry.setProtectionState({ protectedServerIds: ["remote"] });
    await vi.waitFor(() =>
      expect(controller.getStatus("remote")).toMatchObject({
        status: "error",
        modelCount: 0,
        error: expect.any(String),
      }),
    );
    expect(remote.attachLocalModels).toHaveBeenLastCalledWith([]);
    expect(unaffected.attachLocalModels).toHaveBeenCalledExactlyOnceWith(local.models);
    const message = controller.getStatus("remote")!.error;
    remote.emit({ type: "local_model_request", requestId: "locked", body });
    expect(remote.sendLocalModelFrame.mock.calls).toEqual([
      ["locked", { type: "headers", status: 403, contentType: "application/json; charset=utf-8" }],
      [
        "locked",
        {
          type: "chunk",
          data: JSON.stringify({ error: { type: "local_model_policy_denied", message } }),
        },
      ],
      ["locked", { type: "end" }],
    ]);
    expect(local.requestLocalModel).not.toHaveBeenCalled();
    const release = registry.registerPolicy({ id: "guard", filterModels: ({ models }) => models });
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    expect(remote.attachLocalModels).toHaveBeenLastCalledWith(local.models);
    await release();
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("error"));
    expect(remote.attachLocalModels).toHaveBeenLastCalledWith([]);
    expect(remote.detachLocalModels).not.toHaveBeenCalled();
  });

  it("attaches only the capabilities and limits advertised by the policy", async () => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    const model = local.models[0]!;
    local.models = [
      {
        ...model,
        serviceTiers: ["fast", "ultrafast"],
        thinking: { efforts: ["low", "high"] },
        maxTokens: 8192,
        input: ["text", "image"],
        reasoning: true,
      },
    ];
    registry.registerPolicy({
      id: "guard",
      filterModels: ({ models }) =>
        models.map((item) => {
          delete item.serviceTiers;
          item.thinking!.efforts = ["low"];
          item.maxTokens = 256;
          item.input = ["text"];
          item.reasoning = false;
          return item;
        }),
    });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    expect(remote.attachLocalModels).toHaveBeenCalledExactlyOnceWith([
      {
        ...model,
        thinking: { efforts: ["low"] },
        maxTokens: 256,
        input: ["text"],
        reasoning: false,
      },
    ]);
    expect(local.models[0]?.thinking?.efforts).toEqual(["low", "high"]);
    expect(local.models[0]?.serviceTiers).toEqual(["fast", "ultrafast"]);
  });

  it("distinguishes policy-filtered empty catalogs from empty sources and observes changes", async () => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    let changed!: () => void;
    let visible = false;
    registry.registerPolicy({
      id: "models",
      subscribe(listener) {
        changed = listener;
        return () => {
          visible = false;
        };
      },
      filterModels: ({ models, serverId, hostLabel }) =>
        visible && serverId === "remote" && hostLabel === "Office" ? models : [],
    });
    controller.reconcile(source, connections);
    await vi.waitFor(() =>
      expect(controller.getStatus("remote")).toMatchObject({
        status: "ready",
        modelCount: 0,
        error: null,
      }),
    );
    expect(remote.attachLocalModels).toHaveBeenCalledExactlyOnceWith([]);
    remote.emit({ type: "local_model_request", requestId: "hidden", body });
    await vi.waitFor(() =>
      expect(remote.sendLocalModelFrame).toHaveBeenCalledWith(
        "hidden",
        expect.objectContaining({ type: "headers", status: 403 }),
      ),
    );
    expect(local.requestLocalModel).not.toHaveBeenCalled();
    visible = true;
    changed();
    await vi.waitFor(() => expect(remote.attachLocalModels).toHaveBeenLastCalledWith(local.models));
    local.models = [];
    controller.reconcile({ ...source, generation: "2" }, connections);
    await vi.waitFor(() =>
      expect(controller.getStatus("remote")).toMatchObject({
        status: "error",
        modelCount: 0,
      }),
    );
    expect(remote.attachLocalModels).toHaveBeenLastCalledWith([]);
  });

  it("preempts a stale async catalog filter when a protected host loses its policy", async () => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    registry.setProtectionState({ defaultProtectAll: true });
    const evaluated = vi.spyOn(registry, "evaluateCatalog");
    const delayed = Promise.withResolvers<LocalModel[]>();
    const filterModels = vi.fn(() => delayed.promise);
    const release = registry.registerPolicy({ id: "pending", filterModels });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(filterModels).toHaveBeenCalled());
    await release();
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("error"));
    delayed.resolve(local.models);
    await evaluated.mock.results[0]!.value;
    expect(controller.getStatus("remote")?.status).toBe("error");
    expect(remote.attachLocalModels).toHaveBeenCalledExactlyOnceWith([]);
  });

  it.each(["remote_cancel", "host_disconnect", "source_disconnect", "policy_replaced"])(
    "prevents dispatch and releases exactly once after %s during admission",
    async (reason) => {
      const { controller, registry, remote, local, source, connections } = bridgeFixture();
      const delayed = Promise.withResolvers<PluginLocalModelBridgeDecision>();
      const authorizeRequest = vi.fn(() => delayed.promise);
      const onCancel = vi.fn();
      const release = registry.registerPolicy({ id: "guard", authorizeRequest });
      controller.reconcile(source, connections);
      await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
      remote.emit({ type: "local_model_request", requestId: "waiting", body });
      remote.emit({ type: "local_model_request", requestId: "waiting", body });
      expect(authorizeRequest).toHaveBeenCalledTimes(1);
      if (reason === "remote_cancel")
        remote.emit({ type: "local_model_cancel", requestId: "waiting" });
      if (reason === "host_disconnect") controller.reconcile(source, new Map());
      if (reason === "source_disconnect") controller.reconcile(null, connections);
      if (reason === "policy_replaced") await release();
      delayed.resolve({ allowed: true, onCancel });
      await vi.waitFor(() =>
        expect(onCancel).toHaveBeenCalledExactlyOnceWith(reason, { dispatched: false }),
      );
      expect(local.requestLocalModel).not.toHaveBeenCalled();
      expect(local.cancelLocalModel).not.toHaveBeenCalled();
      if (reason === "remote_cancel") expect(remote.sendLocalModelFrame).not.toHaveBeenCalled();
    },
  );

  it("forwards a validated rewrite, accounts for frames, and ignores cancels after end", async () => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    const onFrame = vi.fn();
    const onCancel = vi.fn();
    const request = { ...body, options: { maxTokens: 12 } };
    registry.registerPolicy({
      id: "quota",
      authorizeRequest: ({ advertisedModels, hostLabel }) =>
        hostLabel === "Office" && advertisedModels[0]?.id === "model"
          ? { allowed: true, request: { ...request, extra: "strip" }, onFrame, onCancel }
          : { allowed: false, message: "Invalid context" },
    });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    remote.emit({ type: "local_model_request", requestId: "active", body });
    await vi.waitFor(() =>
      expect(local.requestLocalModel).toHaveBeenCalledExactlyOnceWith(expect.any(String), request),
    );
    const localId = local.requestLocalModel.mock.calls[0]![0];
    const chunk = { type: "chunk", data: "data: text" } as const;
    local.emit({ type: "local_model_frame", requestId: localId, frame: chunk });
    local.emit({ type: "local_model_frame", requestId: localId, frame: { type: "end" } });
    remote.emit({ type: "local_model_cancel", requestId: "active" });
    local.emit({ type: "local_model_frame", requestId: localId, frame: chunk });
    expect(onFrame.mock.calls).toEqual([[chunk], [{ type: "end" }]]);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it.each([
    "remote_cancel",
    "source_disconnect",
    "host_disconnect",
    "request_error",
    "policy_replaced",
  ])("settles in-flight reservations once on %s", async (reason) => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    const onCancel = vi.fn();
    const onFrame = vi.fn();
    const release = registry.registerPolicy({
      id: "quota",
      authorizeRequest: () => ({ allowed: true, onCancel, onFrame }),
    });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    remote.emit({ type: "local_model_request", requestId: "active", body });
    await vi.waitFor(() => expect(local.requestLocalModel).toHaveBeenCalledTimes(1));
    const localId = local.requestLocalModel.mock.calls[0]![0];
    const frame = { type: "error", message: "upstream failure" } as const;
    if (reason === "request_error")
      local.emit({ type: "local_model_frame", requestId: localId, frame });
    if (reason === "host_disconnect") controller.reconcile(source, new Map());
    if (reason === "source_disconnect") controller.reconcile(null, connections);
    if (reason === "policy_replaced") await release();
    remote.emit({ type: "local_model_cancel", requestId: "active" });
    local.emit({ type: "local_model_frame", requestId: localId, frame });
    expect(onCancel).toHaveBeenCalledExactlyOnceWith(reason, { dispatched: true });
    expect(onFrame.mock.calls).toEqual(reason === "request_error" ? [[frame]] : []);
  });

  it.each(["", "test/hidden"])("releases invalid or hidden rewrites (%s)", async (modelId) => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    const onCancel = vi.fn();
    registry.registerPolicy({
      id: "invalid",
      authorizeRequest: () => ({
        allowed: true,
        request: { ...body, modelId },
        onCancel,
      }),
    });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    remote.emit({ type: "local_model_request", requestId: "invalid", body });
    await vi.waitFor(() =>
      expect(onCancel).toHaveBeenCalledExactlyOnceWith("request_error", { dispatched: false }),
    );
    expect(local.requestLocalModel).not.toHaveBeenCalled();
    expect(remote.sendLocalModelFrame).toHaveBeenCalledWith(
      "invalid",
      expect.objectContaining({ status: 403 }),
    );
  });

  it("releases without charging when dispatch throws synchronously", async () => {
    const { controller, registry, remote, local, source, connections } = bridgeFixture();
    const onCancel = vi.fn();
    registry.registerPolicy({ id: "quota", authorizeRequest: () => ({ allowed: true, onCancel }) });
    local.requestLocalModel.mockImplementationOnce(() => {
      throw new Error("source closed");
    });
    controller.reconcile(source, connections);
    await vi.waitFor(() => expect(controller.getStatus("remote")?.status).toBe("ready"));
    remote.emit({ type: "local_model_request", requestId: "failed", body });
    await vi.waitFor(() =>
      expect(onCancel).toHaveBeenCalledExactlyOnceWith("request_error", { dispatched: false }),
    );
    remote.emit({ type: "local_model_cancel", requestId: "failed" });
    expect(local.cancelLocalModel).not.toHaveBeenCalled();
  });

  it("shares the raw catalog on demand without closing a newly attached source", async () => {
    const { controller, registry, local, source, connections } = bridgeFixture();
    const opening = Promise.withResolvers<{ models: LocalModel[] }>();
    local.openLocalModelSource.mockReturnValueOnce(opening.promise);
    controller.reconcile(source, new Map());
    const beforeAttach = controller.getLocalCatalog();
    registry.registerPolicy({ id: "hidden", filterModels: () => [] });
    controller.reconcile(source, connections);
    opening.resolve({ models: local.models });
    const snapshot = await beforeAttach;
    snapshot[0]!.id = "tampered";
    expect((await controller.getLocalCatalog())[0]?.id).toBe("model");
    expect(local.openLocalModelSource).toHaveBeenCalledTimes(1);
    expect(local.closeLocalModelSource).not.toHaveBeenCalled();
    controller.reconcile(source, new Map());
    expect(local.closeLocalModelSource).toHaveBeenCalledTimes(1);
    expect(await controller.getLocalCatalog()).toEqual(local.models);
    expect(local.closeLocalModelSource).toHaveBeenCalledTimes(2);
  });
});
