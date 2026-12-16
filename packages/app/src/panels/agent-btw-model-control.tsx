import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { RotateCcw } from "lucide-react-native";
import { useShallow } from "zustand/shallow";
import type {
  AgentModelDefinition,
  AgentProvider,
  AgentSelectOption,
  ProviderSnapshotEntry,
} from "@omp-desktop/protocol/agent-types";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { ModelSettingsPanel } from "@/composer/agent-controls/model-settings-panel";
import { resolveAgentModelSelection } from "@/composer/agent-controls/utils";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import {
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { resolveProviderDefinition } from "@/utils/provider-definitions";

const OMP_PROVIDER: AgentProvider = "omp";
const EMPTY_PROVIDER_ENTRIES: ProviderSnapshotEntry[] = [];
const MODEL_TOOLBAR = { showCaret: true } as const;
const ThemedRotateCcw = withUnistyles(RotateCcw);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export interface AgentBtwAskOptions {
  modelId?: string;
  thinkingOptionId?: string;
}

interface BtwAgentModelSlice {
  runtimeModelId: string | null;
  configuredModelId: string | null;
  explicitThinkingOptionId: string | null;
}

type BtwModelOverride = { mode: "inherit" } | { mode: "override"; modelId: string } | null;

function selectBtwAgentModelSlice(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): BtwAgentModelSlice {
  const session = state.sessions[serverId];
  const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId) ?? null;
  return {
    runtimeModelId: agent?.runtimeInfo?.model ?? null,
    configuredModelId: agent?.model ?? null,
    explicitThinkingOptionId:
      agent?.runtimeInfo?.thinkingOptionId ?? agent?.thinkingOptionId ?? null,
  };
}

function buildBtwModelSelectorProviders(
  snapshotEntries: ProviderSnapshotEntry[],
  models: AgentModelDefinition[] | null,
): ProviderSelectorProvider[] {
  const ompEntry = snapshotEntries.find((entry) => entry.provider === OMP_PROVIDER) ?? null;
  if (ompEntry) {
    return buildSelectableProviderSelectorProviders([ompEntry]);
  }
  const definition = resolveProviderDefinition(OMP_PROVIDER, snapshotEntries);
  const modelsByProvider = new Map<string, AgentModelDefinition[]>();
  if (models) {
    modelsByProvider.set(OMP_PROVIDER, models);
  }
  return buildProviderSelectorProviders({
    providerDefinitions: definition ? [definition] : [],
    modelsByProvider,
  });
}

function resolveAvailableDefaultModelId(
  configuredDefaultModelId: string | null,
  models: AgentModelDefinition[] | null,
): string | null {
  if (!configuredDefaultModelId) return null;
  if (
    models &&
    models.length > 0 &&
    !models.some((model) => model.id === configuredDefaultModelId)
  ) {
    return null;
  }
  return configuredDefaultModelId;
}

function resolveRequestedBtwModelId(input: {
  modelOverride: BtwModelOverride;
  configuredDefaultModelId: string | null;
  mainModelId: string | null;
}): string | null {
  if (input.modelOverride?.mode === "override") {
    return input.modelOverride.modelId;
  }
  if (input.modelOverride?.mode === "inherit") {
    return input.mainModelId;
  }
  return input.configuredDefaultModelId ?? input.mainModelId;
}

function resolveThinkingBadgeLabel(
  activeThinkingId: string | null,
  thinkingOptions: readonly AgentSelectOption[],
): string | null {
  if (!activeThinkingId) return null;
  const match = thinkingOptions.find((option) => option.id === activeThinkingId);
  return formatThinkingOptionLabel(match ?? { id: activeThinkingId });
}

function buildBtwAskOptions(input: {
  isFollowingMainModel: boolean;
  isFollowingMainThinking: boolean;
  activeModelId: string | null;
  thinkingOverride: string | null;
  activeThinkingId: string | null;
}): AgentBtwAskOptions | undefined {
  if (input.isFollowingMainModel && input.isFollowingMainThinking) {
    return undefined;
  }
  const options: AgentBtwAskOptions = {};
  if (!input.isFollowingMainModel && input.activeModelId) {
    options.modelId = input.activeModelId;
  }
  const shouldIncludeThinking = input.thinkingOverride !== null || !input.isFollowingMainModel;
  if (shouldIncludeThinking && input.activeThinkingId) {
    options.thinkingOptionId = input.activeThinkingId;
  }
  return options.modelId !== undefined || options.thinkingOptionId !== undefined
    ? options
    : undefined;
}

function deriveBtwModelSelection(input: {
  models: AgentModelDefinition[] | null;
  slice: BtwAgentModelSlice;
  configuredDefaultModelId: string | null;
  modelOverride: BtwModelOverride;
  thinkingOverride: string | null;
}) {
  const mainSelection = resolveAgentModelSelection({
    models: input.models,
    runtimeModelId: input.slice.runtimeModelId,
    configuredModelId: input.slice.configuredModelId,
    explicitThinkingOptionId: input.slice.explicitThinkingOptionId,
  });
  const availableDefaultModelId = resolveAvailableDefaultModelId(
    input.configuredDefaultModelId,
    input.models,
  );
  const requestedModelId = resolveRequestedBtwModelId({
    modelOverride: input.modelOverride,
    configuredDefaultModelId: availableDefaultModelId,
    mainModelId: mainSelection.activeModelId,
  });
  const isFollowingMainModel =
    !requestedModelId || requestedModelId === mainSelection.activeModelId;
  const fallbackMainThinkingId =
    mainSelection.selectedThinkingId ?? input.slice.explicitThinkingOptionId;
  const explicitThinking =
    input.thinkingOverride ?? (isFollowingMainModel ? fallbackMainThinkingId : undefined);

  const effectiveSelection = resolveAgentModelSelection({
    models: input.models,
    runtimeModelId: requestedModelId,
    configuredModelId: requestedModelId,
    explicitThinkingOptionId: explicitThinking,
  });
  const fallbackThinking = isFollowingMainModel ? input.slice.explicitThinkingOptionId : null;
  const activeThinkingId = effectiveSelection.selectedModel
    ? effectiveSelection.selectedThinkingId
    : (input.thinkingOverride ?? fallbackThinking);
  const isFollowingMainThinking =
    isFollowingMainModel &&
    (input.thinkingOverride === null || activeThinkingId === fallbackMainThinkingId);
  const thinkingOptions: AgentSelectOption[] = effectiveSelection.thinkingOptions ?? [];

  return {
    mainModelId: mainSelection.activeModelId,
    fallbackMainThinkingId,
    isFollowingMainModel,
    activeModelId: effectiveSelection.activeModelId,
    thinkingOptions,
    activeThinkingId,
    thinkingLabel: resolveThinkingBadgeLabel(activeThinkingId, thinkingOptions),
    isOverridden: !isFollowingMainModel || !isFollowingMainThinking,
    askOptions: buildBtwAskOptions({
      isFollowingMainModel,
      isFollowingMainThinking,
      activeModelId: effectiveSelection.activeModelId,
      thinkingOverride: input.thinkingOverride,
      activeThinkingId,
    }),
  };
}

export interface AgentBtwModelSelectionState {
  providers: ProviderSelectorProvider[];
  activeModelId: string | null;
  thinkingOptions: AgentSelectOption[];
  activeThinkingId: string | null;
  thinkingLabel: string | null;
  isLoading: boolean;
  isRetryingProvider: boolean;
  isOverridden: boolean;
  askOptions: AgentBtwAskOptions | undefined;
  onSelectModel: (provider: AgentProvider, modelId: string) => void;
  onSelectThinking: (thinkingOptionId: string) => void;
  onFollowConversation: () => void;
  onOpen: () => void;
  onRetryProvider: (provider: AgentProvider) => void;
}

export function useAgentBtwModelSelection({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): AgentBtwModelSelectionState {
  const slice = useSessionStore(
    useShallow((state) => selectBtwAgentModelSlice(state, serverId, agentId)),
  );
  const { config: daemonConfig } = useDaemonConfig(serverId);
  const snapshot = useProvidersSnapshot(serverId);
  const { refresh, refetchIfStale } = snapshot;

  const snapshotEntries = snapshot.entries ?? EMPTY_PROVIDER_ENTRIES;
  const ompEntry = useMemo(
    () => snapshotEntries.find((entry) => entry.provider === OMP_PROVIDER) ?? null,
    [snapshotEntries],
  );
  const models = useMemo(
    () => filterSelectableModels(ompEntry?.models ?? null),
    [ompEntry?.models],
  );
  const providers = useMemo(
    () => buildBtwModelSelectorProviders(snapshotEntries, models),
    [models, snapshotEntries],
  );

  const quickAskEntry = daemonConfig?.quickAsk?.providers?.[0];
  const configuredDefaultModelId =
    quickAskEntry?.provider === OMP_PROVIDER && quickAskEntry.model ? quickAskEntry.model : null;

  const [modelOverride, setModelOverride] = useState<BtwModelOverride>(null);
  const [thinkingOverride, setThinkingOverride] = useState<string | null>(null);

  const derived = useMemo(
    () =>
      deriveBtwModelSelection({
        models,
        slice,
        configuredDefaultModelId,
        modelOverride,
        thinkingOverride,
      }),
    [configuredDefaultModelId, modelOverride, models, slice, thinkingOverride],
  );

  const onSelectModel = useCallback(
    (_provider: AgentProvider, modelId: string) => {
      setModelOverride(
        modelId === derived.mainModelId ? { mode: "inherit" } : { mode: "override", modelId },
      );
      setThinkingOverride(null);
    },
    [derived.mainModelId],
  );

  const onSelectThinking = useCallback(
    (thinkingOptionId: string) => {
      const matchesMain =
        derived.isFollowingMainModel && thinkingOptionId === derived.fallbackMainThinkingId;
      setThinkingOverride(matchesMain ? null : thinkingOptionId);
    },
    [derived.fallbackMainThinkingId, derived.isFollowingMainModel],
  );

  const onFollowConversation = useCallback(() => {
    setModelOverride({ mode: "inherit" });
    setThinkingOverride(null);
  }, []);

  const onOpen = useCallback(() => {
    refetchIfStale(OMP_PROVIDER);
  }, [refetchIfStale]);

  const onRetryProvider = useCallback(
    (provider: AgentProvider) => {
      void refresh([provider]);
    },
    [refresh],
  );

  const isLoading =
    (snapshot.isLoading || ompEntry?.status === "loading") && (!models || models.length === 0);

  return {
    providers,
    activeModelId: derived.activeModelId,
    thinkingOptions: derived.thinkingOptions,
    activeThinkingId: derived.activeThinkingId,
    thinkingLabel: derived.thinkingLabel,
    isLoading,
    isRetryingProvider: snapshot.isRefreshing,
    isOverridden: derived.isOverridden,
    askOptions: derived.askOptions,
    onSelectModel,
    onSelectThinking,
    onFollowConversation,
    onOpen,
    onRetryProvider,
  };
}

function BtwModelSelectorFooter({
  thinkingOptions,
  activeThinkingId,
  onSelectThinking,
  isOverridden,
  onFollowConversation,
  disabled,
}: {
  thinkingOptions: AgentSelectOption[];
  activeThinkingId: string | null;
  onSelectThinking: (thinkingOptionId: string) => void;
  isOverridden: boolean;
  onFollowConversation: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const showThinking = thinkingOptions.length > 1;
  const followButtonStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.followButton,
      hovered && !disabled && styles.followButtonHovered,
      pressed && !disabled && styles.followButtonPressed,
      disabled && styles.disabledOpacity,
    ],
    [disabled],
  );
  if (!showThinking && !isOverridden) {
    return null;
  }
  return (
    <View style={styles.footer}>
      {showThinking ? (
        <ModelSettingsPanel
          thinkingOptions={thinkingOptions}
          selectedThinkingOptionId={activeThinkingId ?? undefined}
          onSelectThinkingOption={onSelectThinking}
          fastMode={null}
          disabled={disabled}
        />
      ) : null}
      {isOverridden ? (
        <View style={styles.followRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("agentBtw.followConversation")}
            onPress={onFollowConversation}
            disabled={disabled}
            style={followButtonStyle}
            testID="agent-btw-follow-conversation"
          >
            <ThemedRotateCcw size={13} uniProps={mutedIconMapping} />
            <View style={styles.followTextGroup}>
              <Text style={styles.followTitle}>{t("agentBtw.followConversation")}</Text>
              <Text style={styles.followHint}>{t("agentBtw.followConversationHint")}</Text>
            </View>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function AgentBtwModelControl({
  selection,
  disabled,
}: {
  selection: AgentBtwModelSelectionState;
  disabled: boolean;
}) {
  const {
    providers,
    activeModelId,
    thinkingOptions,
    activeThinkingId,
    thinkingLabel,
    isLoading,
    isRetryingProvider,
    isOverridden,
    onSelectModel,
    onSelectThinking,
    onFollowConversation,
    onOpen,
    onRetryProvider,
  } = selection;

  const hasFooter = thinkingOptions.length > 1 || isOverridden;
  const triggerAccessory = useMemo(
    () =>
      thinkingLabel ? (
        <Text style={styles.thinkingAccessory} testID="agent-btw-thinking-label">
          {thinkingLabel}
        </Text>
      ) : null,
    [thinkingLabel],
  );

  const footer = useMemo(
    () =>
      hasFooter ? (
        <BtwModelSelectorFooter
          thinkingOptions={thinkingOptions}
          activeThinkingId={activeThinkingId}
          onSelectThinking={onSelectThinking}
          isOverridden={isOverridden}
          onFollowConversation={onFollowConversation}
          disabled={disabled}
        />
      ) : undefined,
    [
      activeThinkingId,
      disabled,
      hasFooter,
      isOverridden,
      onFollowConversation,
      onSelectThinking,
      thinkingOptions,
    ],
  );

  return (
    <View style={styles.container} testID="agent-btw-model-control">
      <CombinedModelSelector
        providers={providers}
        selectedProvider={OMP_PROVIDER}
        selectedModel={activeModelId ?? ""}
        selectionDetail={thinkingLabel ?? undefined}
        onSelect={onSelectModel}
        browseProviders={false}
        isLoading={isLoading}
        disabled={disabled}
        onOpen={onOpen}
        onRetryProvider={onRetryProvider}
        isRetryingProvider={isRetryingProvider}
        desktopPlacement="top-start"
        desktopMinWidth={360}
        toolbar={MODEL_TOOLBAR}
        triggerAccessory={triggerAccessory}
        footer={footer}
        dismissOnSelect={false}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexShrink: 1,
    minWidth: 0,
  },
  thinkingAccessory: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  footer: {
    flexShrink: 0,
  },
  followRow: {
    borderTopWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
  },
  followButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    borderRadius: theme.borderRadius.md,
  },
  followButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  followButtonPressed: {
    backgroundColor: theme.colors.surface3,
  },
  followTextGroup: {
    flex: 1,
    minWidth: 0,
  },
  followTitle: {
    color: theme.colors.foreground,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: theme.fontWeight.medium,
  },
  followHint: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 1,
  },
  disabledOpacity: {
    opacity: 0.5,
  },
}));
