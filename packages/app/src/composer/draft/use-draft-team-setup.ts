import { useCallback, useMemo } from "react";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  TEAM_SETUP_FEATURE_ID,
  TeamSetupSchema,
  type TeamSetup,
} from "@omp-desktop/protocol/agent-team";
import type { AgentInputDraft } from "@/composer/draft/input-draft";
import { WORKFLOW_MODE_FEATURE_ID } from "@/hooks/feature-preferences";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { resolveTeamQuotaTargets } from "@/provider-usage/team-targets";
import { useHostFeature } from "@/runtime/host-features";
import type { TeamModelSelectionValue } from "@/team/team-model-dropdown";
import type { DraftTeamSetup } from "@/team/team-setup-form";

export function useDraftTeamSetup({
  composer,
  client,
  serverId,
  ready,
  eligible,
  onOpenWorkbenchSetup,
}: {
  composer: AgentInputDraft["composerState"];
  client: DaemonClient | null;
  serverId: string;
  ready: boolean;
  eligible: boolean;
  onOpenWorkbenchSetup?: () => void;
}) {
  const supported = useHostFeature(serverId, "ompTeamWorkflow");
  const externalWorkersSupported = useHostFeature(serverId, "ompTeamExternalWorkers");
  const leadProvider = composer?.selectedProvider;
  const onSetFeature = composer?.agentControls.onSetFeature;
  const enabled = eligible && supported;
  const selected = enabled && composer?.featureValues?.[WORKFLOW_MODE_FEATURE_ID] === "team";
  const setupValue = selected ? composer?.featureValues?.[TEAM_SETUP_FEATURE_ID] : undefined;
  const entries = selected ? composer?.allProviderEntries : undefined;
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(entries, { forNewConversation: true }),
    [entries],
  );
  const leadModelId = composer?.effectiveModelId || null;
  const leadThinkingOptionId = composer?.effectiveThinkingOptionId || null;
  const setProviderAndModel = composer?.setProviderAndModelFromUser;
  const setThinkingOption = composer?.setThinkingOptionFromUser;
  const onSelectLeadModel = useCallback(
    (selection: TeamModelSelectionValue) => {
      setProviderAndModel?.(selection.provider, selection.modelId ?? "");
      if (selection.provider === "antigravity" && selection.thinkingOptionId) {
        setThinkingOption?.(selection.thinkingOptionId);
      }
    },
    [setProviderAndModel, setThinkingOption],
  );
  const source = useMemo<DraftTeamSetup | undefined>(() => {
    if (!enabled || !onSetFeature || (leadProvider !== "omp" && leadProvider !== "antigravity")) {
      return undefined;
    }
    const setup = TeamSetupSchema.safeParse(setupValue).data;
    const antigravity = entries?.find((entry) => entry.provider === "antigravity");
    const models = antigravity?.models;
    const antigravityThinkingOptions = new Map<string, string>();
    for (const model of models ?? []) {
      for (const option of model.thinkingOptions ?? []) {
        if (!antigravityThinkingOptions.has(option.id)) {
          antigravityThinkingOptions.set(option.id, option.label);
        }
      }
    }
    return {
      client,
      serverId,
      ready,
      setup,
      onApply: (next: TeamSetup) => onSetFeature(TEAM_SETUP_FEATURE_ID, next),
      onOpenWorkbenchSetup,
      leadProvider,
      leadModelId,
      leadThinkingOptionId,
      leadName: setup?.leadName ?? null,
      onSelectLeadModel,
      antigravityModelOptions: models
        ?.filter((model) => model.isSelectable !== false)
        .map(({ id, label }) => ({ id, label })),
      antigravityThinkingOptions:
        antigravityThinkingOptions.size > 0
          ? Array.from(antigravityThinkingOptions, ([id, label]) => ({ id, label }))
          : undefined,
      antigravityAvailable: Boolean(
        antigravity?.enabled && antigravity.status === "ready" && models?.length,
      ),
      externalWorkersSupported,
      quotaProviders: providers,
    };
  }, [
    client,
    enabled,
    entries,
    externalWorkersSupported,
    leadModelId,
    leadProvider,
    leadThinkingOptionId,
    onOpenWorkbenchSetup,
    onSelectLeadModel,
    onSetFeature,
    providers,
    ready,
    serverId,
    setupValue,
  ]);
  const quotaTargets = useMemo(
    () => (selected && source ? resolveTeamQuotaTargets(source) : undefined),
    [selected, source],
  );
  return { source, selected: Boolean(source && selected), providers, quotaTargets };
}
