import { expect, it, vi } from "vitest";
import type { DaemonEvent } from "@omp-desktop/client/internal/daemon-client";
import type { AgentModelDefinition } from "@omp-desktop/protocol/agent-types";
import type { LocalModel } from "@omp-desktop/protocol/local-models";
import type { HostRuntimeStore } from "./host-runtime";
import {
  getLocalModelBridgeRuntime,
  mountLocalModelBridgeRuntime,
} from "./local-model-bridge-runtime";

vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: () => true,
  getDesktopDaemonStatus: async () => ({ serverId: "local" }),
}));

it("refreshes same-ID model capabilities, but not matching or reordered snapshots", async () => {
  let models: LocalModel[] = [
    { provider: "test", id: "one", api: "test", contextWindow: 128_000 },
    { provider: "test", id: "two", api: "test" },
  ];
  type OnSnapshot = (event: Extract<DaemonEvent, { type: "providers_snapshot_update" }>) => void;
  let onSnapshot: OnSnapshot | undefined;
  const local = {
    supportsLocalModelBridge: () => true,
    subscribe: () => () => {},
    on: (_type: string, listener: OnSnapshot) => {
      onSnapshot = listener;
      return () => {};
    },
    openLocalModelSource: async () => ({ models }),
    closeLocalModelSource: vi.fn(async () => {}),
  };
  let advertised: LocalModel[] = [];
  const remote = {
    supportsLocalModelBridge: () => true,
    subscribe: () => () => {},
    attachLocalModels: async (next: LocalModel[]) => {
      advertised = next;
    },
  };
  mountLocalModelBridgeRuntime({
    subscribeAll: () => () => {},
    subscribeHostList: () => () => {},
    getHosts: () => [{ serverId: "local" }, { serverId: "remote", modelSource: "local" }],
    getSnapshot: (id: string) => ({
      client: id === "local" ? local : remote,
      connectionStatus: "online",
      clientGeneration: 1,
      connectionEpoch: 1,
    }),
  } as unknown as HostRuntimeStore);
  const publish = (catalog: readonly LocalModel[]) => {
    const definitions: AgentModelDefinition[] = catalog.map((model) => ({
      provider: "omp",
      id: `${model.provider}/${model.id}`,
      label: model.name ?? model.id,
      contextWindowMaxTokens: model.contextWindow,
      metadata: { supportsImages: model.input?.includes("image") === true },
    }));
    onSnapshot!({
      type: "providers_snapshot_update",
      payload: {
        generatedAt: new Date(0).toISOString(),
        entries: [{ provider: "omp", enabled: true, status: "ready", models: definitions }],
      },
    });
  };
  await vi.waitFor(() => expect(advertised[0]?.contextWindow).toBe(128_000));
  models = [{ ...models[0]!, contextWindow: 64_000 }, models[1]!];
  publish(models);
  await vi.waitFor(() => expect(advertised[0]?.contextWindow).toBe(64_000));
  local.closeLocalModelSource.mockClear();

  publish(models.toReversed());
  await Promise.resolve();
  expect(local.closeLocalModelSource).not.toHaveBeenCalled();
  expect(getLocalModelBridgeRuntime().controller.getStatus("remote")?.status).toBe("ready");

  models = [{ ...models[0]!, contextWindow: 32_000, input: ["text", "image"] }, models[1]!];
  publish(models);
  await vi.waitFor(() =>
    expect(advertised[0]).toMatchObject({
      contextWindow: 32_000,
      input: ["text", "image"],
    }),
  );
});
