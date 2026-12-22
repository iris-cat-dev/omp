/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonClient, FetchAgentResult } from "@omp-desktop/client/internal/daemon-client";
import HostAgentReadyRoute from "@/app/h/[serverId]/agent/[agentId]";
import { useSessionStore } from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";

const route = vi.hoisted(() => ({
  params: { serverId: "host", agentId: "archived" },
  client: { fetchAgent: vi.fn() },
  connectionStatus: "online",
  navigate: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: route.replace }),
  useLocalSearchParams: () => route.params,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostRuntimeSnapshot: () => ({
    client: route.client,
    clientGeneration: 1,
    connectionStatus: route.connectionStatus,
  }),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("@/navigation/agent-route-resolution-view", () => ({
  AgentRouteResolutionView: ({ resolution }: { resolution: { kind: string } }) => resolution.kind,
}));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: route.navigate }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));

const { serverId, agentId } = route.params;
const archived: FetchAgentResult["agent"] = {
  id: agentId,
  provider: "omp",
  cwd: "/repo",
  workspaceId: "workspace",
  model: null,
  createdAt: "2026-11-05T00:00:00.000Z",
  updatedAt: "2026-11-05T00:00:00.000Z",
  archivedAt: "2026-11-06T00:00:00.000Z",
  lastUserMessageAt: null,
  status: "idle",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
  },
  currentModeId: null,
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  title: "Archived conversation",
  labels: {},
};
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("React", React);
  queryClient = new QueryClient();
  route.params.agentId = agentId;
  route.connectionStatus = "online";
  const client = route.client as unknown as DaemonClient;
  useSessionStore.getState().initializeSession(serverId, client, 1);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useSessionStore.getState().clearSession(serverId);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function page() {
  return (
    <QueryClientProvider client={queryClient}>
      <HostAgentReadyRoute />
    </QueryClientProvider>
  );
}

it("opens detail-only cache entries offline, including a second URL in the same workspace", () => {
  route.connectionStatus = "offline";
  const agent = normalizeAgentSnapshot(archived, serverId);
  useSessionStore.getState().setAgentDetails(serverId, new Map([
    [agentId, agent],
    ["next", { ...agent, id: "next" }],
  ]));
  const mounted = render(page());
  expect(route.navigate).toHaveBeenCalledWith({ serverId, agentId, workspaceId: "workspace" });
  route.params.agentId = "next";
  mounted.rerender(page());
  expect(route.navigate).toHaveBeenLastCalledWith({
    serverId,
    agentId: "next",
    workspaceId: "workspace",
  });
  expect(route.client.fetchAgent).not.toHaveBeenCalled();
});

it.each([true, false])("retains fetched metadata for the panel (modern: %s)", async (modern) => {
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: modern ? "0.2.6" : "0.1.96",
    features: { workspaceMultiplicity: modern },
  });
  const workspaceId = modern ? "workspace" : "/repo";
  route.client.fetchAgent.mockResolvedValue({
    agent: { ...archived, workspaceId: modern ? workspaceId : undefined },
    project: null,
  });
  render(page());
  await waitFor(() =>
    expect(route.navigate).toHaveBeenCalledWith({ serverId, agentId, workspaceId }),
  );
  const session = useSessionStore.getState().sessions[serverId]!;
  expect(session.agentDetails.get(agentId)).toMatchObject({ id: agentId, workspaceId });
  expect(session.agents.has(agentId)).toBe(false);
  expect(route.replace).not.toHaveBeenCalled();
});

it.each([{ workspaceId: undefined }, { id: "different" }])(
  "does not guess ownership or report not found for invalid metadata %o",
  async (override) => {
    useSessionStore.getState().updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "0.2.6",
      features: { workspaceMultiplicity: true },
    });
    route.client.fetchAgent.mockResolvedValue({
      agent: { ...archived, ...override },
      project: null,
    });
    const mounted = render(page());
    await mounted.findByText("lookupError");
    expect(useSessionStore.getState().sessions[serverId]!.agentDetails.size).toBe(0);
    expect(route.navigate).not.toHaveBeenCalled();
    expect(route.replace).not.toHaveBeenCalled();
  },
);

it("keeps the missing-agent redirect for an authoritative null result", async () => {
  route.client.fetchAgent.mockResolvedValue(null);
  render(page());
  await waitFor(() => expect(route.replace).toHaveBeenCalledTimes(1));
  expect(route.navigate).not.toHaveBeenCalled();
});
