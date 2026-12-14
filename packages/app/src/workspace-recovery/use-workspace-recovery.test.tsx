/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import React, { type PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveWorkspaceRouteState } from "@/screens/workspace/workspace-route-state";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceRecovery } from "./use-workspace-recovery";

const { client } = vi.hoisted(() => ({
  client: { inspectWorkspaceRecovery: vi.fn(), restoreWorkspace: vi.fn(), refreshAgent: vi.fn() },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => true,
}));

const serverId = "host";
const agentId = "agent";
const workspace: WorkspaceDescriptor = {
  id: "workspace",
  projectId: "project",
  projectDisplayName: "Project",
  projectRootPath: "/repo",
  workspaceDirectory: "/repo",
  projectKind: "git",
  workspaceKind: "local_checkout",
  name: "main",
  status: "running",
  diffStat: null,
  scripts: [],
  archivingAt: null,
  statusEnteredAt: null,
};
const archivedAt = new Date("2026-12-01T00:00:00Z");
const agent = { id: agentId, workspaceId: workspace.id, archivedAt } as Agent;
let queryClient: QueryClient;

function QueryWrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function mountRecovery(open: string | null) {
  return renderHook(
    () => {
      const descriptor = useSessionStore((state) =>
        state.sessions[serverId]?.workspaces.get(workspace.id),
      );
      const recovery = useWorkspaceRecovery({
        serverId,
        workspaceId: workspace.id,
        agentId: open,
        enabled: open !== null && !descriptor,
      });
      return {
        restore: recovery.restore,
        route: resolveWorkspaceRouteState({
          hostName: "Host",
          connectionStatus: "online",
          lastError: null,
          hasHydratedWorkspaces: true,
          workspace: descriptor ?? null,
          recovery: recovery.state,
        }),
      };
    },
    { wrapper: QueryWrapper },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  queryClient = new QueryClient();
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: "Host",
    version: "test",
    features: { workspaceRecovery: true },
  });
  store.setAgentDetails(serverId, new Map([[agentId, agent]]));
  client.restoreWorkspace.mockImplementation(async () => {
    store.setWorkspaces(serverId, new Map([[workspace.id, workspace]]));
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useSessionStore.getState().clearSession(serverId);
});

async function startRecovery(action: "unarchive" | "restore") {
  client.inspectWorkspaceRecovery.mockResolvedValue({
    kind: "recoverable",
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    action,
    branch: "main",
  });
  const original = mountRecovery(agentId);
  await waitFor(() => expect(original.result.current.route.kind).toBe("archived"));
  act(() => {
    original.result.current.restore();
  });
  await waitFor(() => expect(client.refreshAgent).toHaveBeenCalledWith(agentId));
  original.unmount();
  return mountRecovery(null);
}

function publishUnarchivedAgent() {
  useSessionStore
    .getState()
    .setAgentDetails(serverId, new Map([[agentId, { ...agent, archivedAt: null }]]));
}

it.each(["unarchive", "restore"] as const)(
  "does not reopen the archived conversation during %s until the agent update arrives, even after remount",
  async (action) => {
    const refresh = Promise.withResolvers<void>();
    client.refreshAgent.mockReturnValue(refresh.promise);
    const reopened = await startRecovery(action);
    try {
      expect(reopened.result.current.route).toEqual({ kind: "agentRecovery", error: null });
      act(() => {
        reopened.result.current.restore();
      });
      expect(client.refreshAgent).toHaveBeenCalledTimes(1);
      await act(async () => refresh.resolve());
      expect(reopened.result.current.route).toEqual({ kind: "agentRecovery", error: null });
    } finally {
      await act(async () => {
        refresh.resolve();
        publishUnarchivedAgent();
      });
    }
    await waitFor(() => expect(reopened.result.current.route.kind).toBe("ready"));
  },
);

it("shows the agent failure after the workspace is visible and retries just that agent", async () => {
  const refresh = Promise.withResolvers<void>();
  client.refreshAgent.mockReturnValueOnce(refresh.promise).mockImplementationOnce(async () => {
    publishUnarchivedAgent();
  });
  const reopened = await startRecovery("unarchive");
  await act(async () => refresh.reject(new Error("Provider resume failed")));
  await waitFor(() =>
    expect(reopened.result.current.route).toMatchObject({
      kind: "agentRecovery",
      error: "Provider resume failed",
    }),
  );
  act(() => {
    reopened.result.current.restore();
  });
  await waitFor(() => expect(reopened.result.current.route.kind).toBe("ready"));
  expect(client.restoreWorkspace).toHaveBeenCalledTimes(1);
  expect(client.refreshAgent.mock.calls).toEqual([[agentId], [agentId]]);
});
