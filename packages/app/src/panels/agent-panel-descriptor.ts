import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { getProviderIcon } from "@/components/provider-icons";
import { resolveAgentTabPrimaryLabel } from "@/components/sidebar/sidebar-workspace-title";
import type { PanelDescriptor, PanelDescriptorContext } from "@/panels/panel-registry";
import {
  selectAgentTurnPresentation,
  useSessionStore,
  type Agent,
  type SessionState,
} from "@/stores/session-store";
import { pickWorkspacePrimaryAgentId } from "@/subagents/policies";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";
import {
  normalizeWorkspaceOpaqueId,
  resolveWorkspaceMapKeyByIdentity,
} from "@/utils/workspace-identity";

function formatProviderLabel(provider: Agent["provider"]): string {
  if (!provider) {
    return "Agent";
  }
  return provider
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function resolveAgentTabStatus(
  session: SessionState,
  agent: Agent,
): PanelDescriptor["statusBucket"] {
  const ownBucket = deriveSidebarStateBucket({
    status: selectAgentTurnPresentation(session, agent.id).isActive ? "running" : agent.status,
    pendingPermissionCount: agent.pendingPermissions.length,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
  });
  if (agent.archivedAt || agent.parentAgentId || ownBucket === "needs_input") return ownBucket;

  // The live directory follows Workers even when only the lead's background tab is mounted.
  // The managed label points to the lead even for Workers delegated by another Worker.
  let bucket = ownBucket;
  for (const worker of session.agents.values()) {
    if (worker.archivedAt || worker.labels[TEAM_WORKER_LABEL] !== agent.id) continue;
    if (worker.pendingPermissions.length > 0) return "needs_input";
    if (
      bucket !== "running" &&
      bucket !== "failed" &&
      (worker.status === "running" || selectAgentTurnPresentation(session, worker.id).isActive)
    ) {
      bucket = "running";
    }
  }
  return bucket;
}

export function useAgentPanelDescriptor(
  target: { kind: "agent"; agentId: string },
  context: PanelDescriptorContext,
): PanelDescriptor {
  const { t } = useTranslation();
  const descriptorState = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[context.serverId];
      const agent =
        session?.agents.get(target.agentId) ?? session?.agentDetails.get(target.agentId);
      if (!session || !agent) {
        return {
          provider: "codex" as const,
          title: null,
          isPrimaryAgent: false,
          workspaceName: null,
          statusBucket: null,
        };
      }
      const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
      const isPrimaryAgent = Boolean(
        workspaceId &&
        pickWorkspacePrimaryAgentId(
          [...session.agentDetails.values(), ...session.agents.values()],
          workspaceId,
        ) === target.agentId,
      );
      const workspaceKey = isPrimaryAgent
        ? resolveWorkspaceMapKeyByIdentity({
            workspaces: session.workspaces,
            workspaceId,
          })
        : null;
      const workspace = workspaceKey ? session.workspaces.get(workspaceKey) : null;
      return {
        provider: agent.provider,
        title: agent.title ?? null,
        isPrimaryAgent,
        workspaceName: workspace?.title ?? workspace?.name ?? null,
        statusBucket: resolveAgentTabStatus(session, agent),
      };
    }),
  );
  const provider = descriptorState.provider;
  const label = resolveAgentTabPrimaryLabel({
    agentTitle: descriptorState.title,
    isPrimaryAgent: descriptorState.isPrimaryAgent,
    workspaceLabel: descriptorState.workspaceName,
    newConversationLabel: t("newWorkspace.title"),
  });
  const icon = getProviderIcon(provider);

  return {
    label: label ?? "",
    subtitle: `${formatProviderLabel(provider)} agent`,
    tooltip: label ?? `${formatProviderLabel(provider)} agent`,
    titleState: label ? "ready" : "loading",
    icon,
    statusBucket: descriptorState.statusBucket,
  };
}
