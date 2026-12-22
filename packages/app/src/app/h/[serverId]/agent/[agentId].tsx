import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { useFetchQuery } from "@/data/query";
import { i18n } from "@/i18n/i18next";
import {
  readCachedAgentWorkspaceId,
  resolveAgentRoute,
  type AgentRouteLookup,
} from "@/navigation/agent-route-resolution";
import { AgentRouteResolutionView } from "@/navigation/agent-route-resolution-view";
import { useSessionStore } from "@/stores/session-store";
import { getHostRuntimeStore, useHostRuntimeSnapshot, useHosts } from "@/runtime/host-runtime";
import { buildHostRootRoute, buildSettingsHostRoute } from "@/utils/host-routes";
import { toErrorMessage } from "@/utils/error-messages";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { storeFetchedAgentDetail } from "@/utils/store-fetched-agent-detail";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";
import { shouldUseLegacyDaemonWorkspaceDirectory } from "@/workspace/legacy-daemon-workspaces";

export default function HostAgentReadyRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <HostAgentReadyRouteContent />
    </HostRouteBootstrapBoundary>
  );
}

function HostAgentReadyRouteContent() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    serverId?: string;
    agentId?: string;
  }>();
  const handledNavigationRef = useRef<string | null>(null);
  const serverId = typeof params.serverId === "string" ? params.serverId : "";
  const agentId = typeof params.agentId === "string" ? params.agentId : "";
  const hosts = useHosts();
  const runtimeSnapshot = useHostRuntimeSnapshot(serverId);
  const client = runtimeSnapshot?.client ?? null;
  const connectionStatus = runtimeSnapshot?.connectionStatus ?? "connecting";
  const hostName = hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
  const agentWorkspaceId = useSessionStore((state) => {
    if (!serverId || !agentId) {
      return null;
    }
    return readCachedAgentWorkspaceId(state.sessions[serverId], agentId);
  });
  const shouldLookupAgent = Boolean(
    serverId && agentId && client && connectionStatus === "online" && !agentWorkspaceId,
  );
  const lookupQuery = useFetchQuery({
    queryKey: ["agentRouteResolution", serverId, agentId, runtimeSnapshot?.clientGeneration ?? 0],
    queryFn: async ({ signal }) => {
      if (!client) {
        throw new Error("Target host client is unavailable");
      }
      const result = await client.fetchAgent({ agentId });
      signal.throwIfAborted();
      const session = useSessionStore.getState().sessions[serverId];
      if (
        session?.client !== client ||
        session.clientGeneration !== runtimeSnapshot?.clientGeneration
      ) {
        throw new Error("Target host client changed");
      }
      const cachedWorkspaceId = readCachedAgentWorkspaceId(session, agentId);
      if (cachedWorkspaceId) return cachedWorkspaceId;
      if (!result) return null;
      if (result.agent.id !== agentId) {
        throw new Error("Target host returned a different agent");
      }
      // Only legacy daemons assign ownership by cwd. A missing modern workspace ID
      // is a lookup failure, not proof that the agent is gone.
      if (
        !normalizeWorkspaceOpaqueId(result.agent.workspaceId) &&
        !shouldUseLegacyDaemonWorkspaceDirectory(session.serverInfo)
      ) {
        throw new Error(i18n.t("workspace.route.recovery.unavailableTitle"));
      }
      const agent = storeFetchedAgentDetail({ serverId, result });
      const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
      if (!workspaceId) {
        throw new Error(i18n.t("workspace.route.recovery.unavailableTitle"));
      }
      return workspaceId;
    },
    enabled: shouldLookupAgent,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  const lookup = useMemo<AgentRouteLookup>(() => {
    if (!shouldLookupAgent) {
      return { kind: "idle" };
    }
    if (lookupQuery.isFetching) {
      return { kind: "fetching" };
    }
    if (lookupQuery.isError) {
      return { kind: "failed", error: toErrorMessage(lookupQuery.error) };
    }
    if (lookupQuery.isSuccess) {
      return { kind: "found", workspaceId: lookupQuery.data };
    }
    return { kind: "fetching" };
  }, [
    lookupQuery.data,
    lookupQuery.error,
    lookupQuery.isError,
    lookupQuery.isFetching,
    lookupQuery.isSuccess,
    shouldLookupAgent,
  ]);
  const resolution = resolveAgentRoute({
    serverId,
    agentId,
    cachedWorkspaceId: agentWorkspaceId,
    connectionStatus,
    lookup,
  });

  useEffect(() => {
    let navigationKey: string | null = null;
    if (resolution.kind === "invalid") {
      navigationKey = "invalid";
    } else if (resolution.kind === "resolved") {
      navigationKey = JSON.stringify([serverId, agentId, resolution.workspaceId]);
    } else if (resolution.kind === "notFound") {
      navigationKey = JSON.stringify([serverId, agentId, null]);
    }
    if (!navigationKey || handledNavigationRef.current === navigationKey) {
      return;
    }
    handledNavigationRef.current = navigationKey;

    if (resolution.kind === "resolved") {
      navigateToAgent({ serverId, agentId, workspaceId: resolution.workspaceId });
      return;
    }
    router.replace(resolution.kind === "invalid" ? ("/" as Href) : buildHostRootRoute(serverId));
  }, [agentId, resolution, router, serverId]);

  const handleRetry = useCallback(() => {
    if (resolution.kind === "lookupError") {
      void lookupQuery.refetch();
      return;
    }
    if (serverId) {
      void getHostRuntimeStore().runProbeCycleNow(serverId);
    }
  }, [lookupQuery, resolution.kind, serverId]);
  const handleManageHost = useCallback(() => {
    if (serverId) {
      router.push(buildSettingsHostRoute(serverId));
    }
  }, [router, serverId]);
  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(serverId ? buildHostRootRoute(serverId) : ("/" as Href));
  }, [router, serverId]);

  if (
    resolution.kind === "waitingForHost" ||
    resolution.kind === "fetchingAgent" ||
    resolution.kind === "lookupError"
  ) {
    // Agent URLs intentionally omit workspaceId. Keep this route mounted while the target host
    // reconnects, then resolve the workspace from the authoritative agent record.
    return (
      <AgentRouteResolutionView
        resolution={resolution}
        hostName={hostName}
        lastHostError={runtimeSnapshot?.lastError ?? null}
        onRetry={handleRetry}
        onManageHost={handleManageHost}
        onBack={handleBack}
      />
    );
  }

  return null;
}
