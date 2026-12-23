import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  View,
  Text,
  Pressable,
  Keyboard,
  useWindowDimensions,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { Settings2 } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import type { DraftTeamCapabilityNotice } from "@/hooks/use-draft-agent-features";
import { getAgentFeatureIcon, getAgentFeatureOptionIcon } from "@/agent-controls/icons";
import {
  formatAgentFeatureLabel,
  formatAgentFeatureOptionLabel,
  formatThinkingOptionLabel,
} from "@/agent-controls/labels";
import { FAST_MODE_FEATURE_ID, type FastModeTier } from "@/agent-controls/policy";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import {
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  getAllProviderModelRows,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { useSessionStore } from "@/stores/session-store";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { resolveProviderDefinition } from "@/utils/provider-definitions";
import { mergeProviderPreferences, useFormPreferences } from "@/hooks/use-form-preferences";
import { shouldPersistAgentFeatureValue } from "@/create-agent-preferences/preferences";
import {
  hasSelectedTeamWorkflowOption,
  hasTeamWorkflowOption,
  resolveWorkflowFeatures,
  WORKFLOW_LOCALE_FEATURE_ID,
  WORKFLOW_MODE_FEATURE_ID,
} from "@/hooks/feature-preferences";
import { useHostFeature } from "@/runtime/host-features";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import {
  TeamSetupControl,
  type DraftTeamSetup,
  type LiveTeamSetup,
  type TeamSetupSource,
} from "@/team/team-setup-form";
import { resolveTeamQuotaTargets, type TeamQuotaTarget } from "@/provider-usage/team-targets";
import type { SupportedLocale } from "@/i18n/locales";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import {
  AgentModeControl,
  useLiveAgentModeControl,
  type AgentModeControlValue,
} from "@/composer/agent-controls/mode-control";
import { groupOmpModelsByProviderNamespace } from "@/composer/agent-controls/model-sheet-flow";
import {
  formatOmpAccountSelectionLabel,
  resolveOmpAccountControlLabels,
} from "@/components/omp-provider-accounts";
import {
  useOmpAccountQuota,
  type OmpAccountQuotaDisplayAccount,
} from "@/hooks/use-omp-account-quota";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type {
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  AgentProvider,
} from "@omp-desktop/protocol/agent-types";
import type { AgentProviderDefinition } from "@omp-desktop/protocol/provider-manifest";
import {
  getFastModeTier,
  getFeatureHighlightColor,
  getFeatureTooltip,
  getAgentControlHintKey,
  isComposerFeatureVisible,
  resolveAgentModelSelection,
  resolveLiveAntigravityModels,
} from "@/composer/agent-controls/utils";
import { useIsCompactFormFactor } from "@/constants/layout";
import { readMeasuredWidth } from "@/hooks/use-container-width";
import { useToast } from "@/contexts/toast-context";
import { toErrorMessage } from "@/utils/error-messages";
import { showProviderNoticeToast } from "@/utils/provider-notice-toast";
import {
  useAgentControlCommandCenterActions,
  type AgentControlCommandCenterSource,
} from "@/command-center/agent-control-registration";
import { useActiveAgentControlRegistration } from "@/command-center/provider";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { isIPadWeb, isNative } from "@/constants/platform";
import {
  resolveComposerControlDensity,
  resolveComposerControlPresentation,
  resolveComposerToolbarGlyphSize,
  type ComposerControlDensity,
  type ComposerControlPresentation,
} from "@/composer/agent-controls/layout";
import { ComposerControlLayoutProvider } from "@/composer/agent-controls/layout-context";
import { ComposerToolbarGlyph } from "@/composer/agent-controls/glyph";
import { AgentControlTrigger } from "@/composer/agent-controls/control";
import { CompactModelSheet } from "@/composer/agent-controls/model-sheet";
import { ModelSettingsPanel } from "@/composer/agent-controls/model-settings-panel";
import { partitionModelFeatures } from "@/composer/agent-controls/utils";
import { ModelContextWindowControl } from "@/composer/agent-controls/model-context-window-control";
import type { ModelUsageHistoryProps } from "@/components/model-usage-history";
import type { ModelUsageSelection } from "@/stores/model-usage-store";
import { useModelUsageHistory } from "@/composer/agent-controls/use-model-usage-history";

const OMP_OAUTH_ACCOUNT_FEATURE_ID = "oauth_account_credential";

interface AgentControlOption {
  id: string;
  label: string;
}
type OmpWorkflowQuotaDisplayAccount = OmpAccountQuotaDisplayAccount;
function formatFeatureOptionLabel(
  featureId: string,
  option: AgentControlOption,
  oauthAccounts: readonly OmpWorkflowQuotaDisplayAccount[] = [],
): string {
  if (featureId === OMP_OAUTH_ACCOUNT_FEATURE_ID) {
    const account = oauthAccounts.find((candidate) => String(candidate.credentialId) === option.id);
    if (account) {
      return formatOmpAccountSelectionLabel({
        note: account.note,
        identityKey: account.identityKey,
        fallback: option.label,
      });
    }
  }
  return formatAgentFeatureOptionLabel(featureId, option);
}

type AgentControlSelector = "provider" | "mode" | "model" | `feature-${string}`;

interface ControlledAgentControlsProps {
  provider: string;
  providerOptions?: AgentControlOption[];
  selectedProviderId?: string;
  onSelectProvider?: (providerId: string) => void;
  modelOptions?: AgentControlOption[];
  selectedModelId?: string;
  onSelectModel?: (modelId: string) => void | Promise<void>;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void | Promise<void>;
  thinkingOptions?: AgentControlOption[];
  selectedThinkingOptionId?: string;
  onSelectThinkingOption?: (thinkingOptionId: string) => void;
  onApplyModelConfiguration?: (selection: ModelUsageSelection) => Promise<void>;
  disabled?: boolean;
  accountSelectionDisabled?: boolean;
  isModelLoading?: boolean;
  modelSelectorProviders?: ProviderSelectorProvider[];
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  featureMetadataStatus?: "loading" | "error" | "ready";
  teamCapabilityNotice?: DraftTeamCapabilityNotice;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  workflowQuotaAccounts?: OmpWorkflowQuotaDisplayAccount[];
  isRetryingModelProvider?: boolean;
  modeControl?: AgentModeControlValue | null;
  modelSelectorServerId?: string | null;
  isCompactLayout?: boolean;
  teamSetup?: TeamSetupSource;
  teamSetupKey?: string;
  teamLeadRunning?: boolean;
}

export interface DraftAgentControlsProps {
  providerDefinitions: AgentProviderDefinition[];
  selectedProvider: AgentProvider | null;
  modeOptions: AgentMode[];
  selectedMode: string;
  onSelectMode: (modeId: string) => void;
  models: AgentModelDefinition[];
  selectedModel: string;
  onSelectModel: (modelId: string) => void;
  isModelLoading: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  isAllModelsLoading: boolean;
  onSelectProviderAndModel: (provider: AgentProvider, modelId: string) => void;
  thinkingOptions: NonNullable<AgentModelDefinition["thinkingOptions"]>;
  selectedThinkingOptionId: string;
  onSelectThinkingOption: (thinkingOptionId: string) => void;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  featureMetadataStatus?: "loading" | "error" | "ready";
  onEnsureFeatureMetadata?: () => void;
  teamCapabilityNotice?: DraftTeamCapabilityNotice;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider?: boolean;
  disabled?: boolean;
  modelSelectorServerId?: string | null;
  isCompactLayout?: boolean;
  teamSetup?: DraftTeamSetup;
  teamQuotaTargets?: readonly TeamQuotaTarget[];
}

interface AgentControlsProps {
  agentId: string;
  serverId: string;
  onDropdownClose?: () => void;
  isCompactLayout?: boolean;
  teamSetup?: LiveTeamSetup;
}

function AgentControlCommandCenterRegistration({
  sourceId,
  enabled,
  controls,
}: {
  sourceId: string;
  enabled: boolean;
  controls: AgentControlCommandCenterSource;
}) {
  const { isActiveComposer } = useComposerKeyboardScope();
  useAgentControlCommandCenterActions({
    sourceId,
    enabled: enabled && isActiveComposer,
    controls,
  });
  return null;
}

function findOptionLabel(
  options: AgentControlOption[] | undefined,
  selectedId: string | undefined,
  fallback: string,
) {
  if (!options || options.length === 0) {
    return fallback;
  }
  const selected = options.find((option) => option.id === selectedId);
  return selected?.label ?? fallback;
}

function toCommandCenterModes(modeControl: AgentModeControlValue | null) {
  if (!modeControl) return undefined;
  return {
    options: modeControl.modeOptions,
    selectedId: modeControl.selectedModeId,
    select: modeControl.onSelectMode,
  };
}

function getFeatureIconColor(
  featureId: string,
  enabled: boolean,
  palette: {
    blue: { 400: string };
    green: { 400: string };
    yellow: { 400: string };
  },
  foregroundMuted: string,
): string {
  if (!enabled) {
    return foregroundMuted;
  }

  switch (getFeatureHighlightColor(featureId)) {
    case "blue":
      return palette.blue[400];
    case "green":
      return palette.green[400];
    case "yellow":
      return palette.yellow[400];
    default:
      return foregroundMuted;
  }
}

type ActiveSheet = "features" | null;

function resolveHasAnyControl({
  providerOptions,
  canSelectModel,
  thinkingOptions,
  features,
  hasMode,
}: {
  providerOptions: AgentControlOption[] | undefined;
  canSelectModel: boolean;
  thinkingOptions: AgentControlOption[] | undefined;
  features: AgentFeature[] | undefined;
  hasMode: boolean;
}) {
  return (
    Boolean(providerOptions?.length) ||
    canSelectModel ||
    Boolean(thinkingOptions?.length) ||
    Boolean(features?.length) ||
    hasMode
  );
}

function toComboboxOptions(options: AgentControlOption[] | undefined): ComboboxOption[] {
  return (options ?? []).map((o) => ({ id: o.id, label: o.label }));
}

function toThinkingControlOptions(options: AgentControlOption[] | undefined): AgentControlOption[] {
  return (options ?? []).map((option) => ({
    id: option.id,
    label: formatThinkingOptionLabel(option),
  }));
}

function buildFallbackModelSelectorProviders(
  provider: string,
  modelOptions: AgentControlOption[] | undefined,
): ProviderSelectorProvider[] {
  if (!modelOptions || modelOptions.length === 0) {
    return [];
  }
  return [
    {
      id: provider,
      label: provider,
      modelSelection: {
        kind: "models",
        rows: modelOptions.map((option) => ({
          favoriteKey: `${provider}:${option.id}`,
          provider,
          providerLabel: provider,
          modelId: option.id,
          modelLabel: option.label,
        })),
      },
    },
  ];
}

function makeBadgePressableStyle(
  baseStyle: StyleProp<ViewStyle>,
  disabledStyle: StyleProp<ViewStyle>,
  disabled: boolean,
  isOpen: boolean,
) {
  return ({ pressed, hovered }: PressableStateCallbackType) => [
    baseStyle,
    hovered && styles.modeBadgeHovered,
    (pressed || isOpen) && styles.modeBadgePressed,
    disabled && disabledStyle,
  ];
}

async function pickSheetModel({
  nextProviderId,
  modelId,
  currentProvider,
  onSelectProviderAndModel,
  onSelectProvider,
  onSelectModel,
}: {
  nextProviderId: string;
  modelId: string;
  currentProvider: string;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void | Promise<void>;
  onSelectProvider?: (providerId: string) => void;
  onSelectModel?: (modelId: string) => void | Promise<void>;
}): Promise<void> {
  if (onSelectProviderAndModel) {
    await onSelectProviderAndModel(nextProviderId, modelId);
    if (nextProviderId === currentProvider) await onSelectModel?.(modelId);
    return;
  }
  if (nextProviderId !== currentProvider) {
    onSelectProvider?.(nextProviderId);
  }
  await onSelectModel?.(modelId);
}

async function pickDesktopModel({
  nextProviderId,
  modelId,
  currentProvider,
  onSelectModel,
  onSelectProviderAndModel,
}: {
  nextProviderId: string;
  modelId: string;
  currentProvider: string;
  onSelectModel?: (modelId: string) => void | Promise<void>;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void | Promise<void>;
}): Promise<void> {
  if (onSelectProviderAndModel) {
    await onSelectProviderAndModel(nextProviderId, modelId);
    if (nextProviderId === currentProvider) await onSelectModel?.(modelId);
    return;
  }
  if (nextProviderId === currentProvider) {
    await onSelectModel?.(modelId);
  }
}

type AgentControlsSlice = {
  provider: string;
  cwd: string | null;
  runtimeModelId: string | null;
  runtimeThinkingOptionId: string | null;
  model: string | null | undefined;
  features: AgentFeature[] | undefined;
  thinkingOptionId: string | null | undefined;
  status: string;
  hasActiveTurn: boolean;
  lastUsage: unknown;
  canLeadTeam: boolean;
} | null;

function selectAgentControlsSlice(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): AgentControlsSlice {
  const session = state.sessions[serverId];
  const currentAgent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId) ?? null;
  if (!currentAgent) {
    return null;
  }
  return {
    provider: currentAgent.provider,
    cwd: currentAgent.cwd,
    runtimeModelId: currentAgent.runtimeInfo?.model ?? null,
    runtimeThinkingOptionId: currentAgent.runtimeInfo?.thinkingOptionId ?? null,
    model: currentAgent.model,
    features: currentAgent.features,
    thinkingOptionId: currentAgent.thinkingOptionId,
    status: currentAgent.status,
    hasActiveTurn: Boolean(currentAgent.activeTurn),
    lastUsage: currentAgent.lastUsage,
    canLeadTeam: Boolean(
      currentAgent.workspaceId &&
      !currentAgent.archivedAt &&
      !currentAgent.parentAgentId &&
      !currentAgent.labels?.[TEAM_WORKER_LABEL],
    ),
  };
}

function resolveSnapshotSelectedEntry(
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"],
  agentProvider: string | undefined,
) {
  if (!snapshotEntries || !agentProvider) {
    return null;
  }
  return snapshotEntries.find((e) => e.provider === agentProvider) ?? null;
}

function buildAgentProviderDefinitions(
  agentProvider: string | undefined,
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"],
): AgentProviderDefinition[] {
  const definition = agentProvider
    ? resolveProviderDefinition(agentProvider, snapshotEntries)
    : undefined;
  return definition ? [definition] : [];
}

function buildAgentProviderModels(
  agentProvider: string | undefined,
  models: AgentModelDefinition[] | null,
): Map<string, AgentModelDefinition[]> {
  const map = new Map<string, AgentModelDefinition[]>();
  if (agentProvider && models) {
    map.set(agentProvider, models);
  }
  return map;
}

function buildOpenChangeHandler(
  selector: AgentControlSelector,
  setOpenSelector: (next: AgentControlSelector | null) => void,
  onDropdownClose?: () => void,
) {
  return (nextOpen: boolean) => {
    setOpenSelector(nextOpen ? selector : null);
    if (!nextOpen) {
      onDropdownClose?.();
    }
  };
}

// This component resolves responsive presentation across provider, model, mode, and feature controls.
// eslint-disable-next-line complexity
function ControlledAgentControls({
  provider,
  providerOptions,
  selectedProviderId,
  onSelectProvider,
  modelOptions,
  selectedModelId,
  onSelectModel,
  onSelectProviderAndModel,
  thinkingOptions,
  selectedThinkingOptionId,
  onSelectThinkingOption,
  onApplyModelConfiguration,
  disabled = false,
  accountSelectionDisabled = false,
  isModelLoading = false,
  modelSelectorProviders,
  features,
  onSetFeature,
  featureMetadataStatus,
  teamCapabilityNotice,
  onDropdownClose: restoreComposerFocus,
  onModelSelectorOpen,
  onRetryModelProvider,
  isRetryingModelProvider = false,
  modeControl,
  modelSelectorServerId = null,
  isCompactLayout,
  workflowQuotaAccounts,
  teamSetup,
  teamSetupKey,
  teamLeadRunning,
}: ControlledAgentControlsProps) {
  const { t } = useTranslation();
  const isCompactFormFactor = useIsCompactFormFactor();
  const isCompact = isCompactLayout ?? isCompactFormFactor;
  const canSelectModel = Boolean(onSelectModel);
  const useCompactModelSheet = isCompact && canSelectModel;
  // Changing a setting on a compact screen should not reopen the software keyboard.
  const onDropdownClose = isCompact || isIPadWeb() ? undefined : restoreComposerFocus;
  const { fontScale } = useWindowDimensions();
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null);
  const [openSelector, setOpenSelector] = useState<AgentControlSelector | null>(null);
  const [modelSelectionPending, setModelSelectionPending] = useState(false);
  const [modelSettingsPending, setModelSettingsPending] = useState(false);
  const [modelSelectorOpen, setModelSelectorOpen] = useState(false);
  const initialDensity: ComposerControlDensity = isCompact ? "tight" : "full";
  const [density, setDensity] = useState<ComposerControlDensity>(initialDensity);
  const densityRef = useRef<ComposerControlDensity>(initialDensity);
  const availableWidthRef = useRef(0);

  useEffect(() => {
    if (accountSelectionDisabled && openSelector === `feature-${OMP_OAUTH_ACCOUNT_FEATURE_ID}`) {
      setOpenSelector(null);
    }
  }, [accountSelectionDisabled, openSelector]);

  const providerAnchorRef = useRef<View>(null);

  const canSelectProvider = Boolean(
    onSelectProvider && providerOptions && providerOptions.length > 0,
  );
  const canSelectThinking = Boolean(
    onSelectThinkingOption && thinkingOptions && thinkingOptions.length > 1,
  );

  const displayProvider = findOptionLabel(
    providerOptions,
    selectedProviderId,
    t("agentControls.provider.fallback"),
  );
  const formattedThinkingOptions = useMemo(
    () => toThinkingControlOptions(thinkingOptions),
    [thinkingOptions],
  );
  const displayThinking = findOptionLabel(
    formattedThinkingOptions,
    selectedThinkingOptionId,
    formattedThinkingOptions[0]?.label ?? t("agentControls.thinking.unknown"),
  );
  const partitionedFeatures = useMemo(() => partitionModelFeatures(features), [features]);
  const compactWorkflow = isCompact
    ? partitionedFeatures.remaining.find(
        (feature) => feature.id === WORKFLOW_MODE_FEATURE_ID && isComposerFeatureVisible(feature),
      )
    : undefined;
  const remainingFeatures = useMemo(
    () =>
      compactWorkflow
        ? partitionedFeatures.remaining.filter((feature) => feature !== compactWorkflow)
        : partitionedFeatures.remaining,
    [compactWorkflow, partitionedFeatures.remaining],
  );
  const teamSetupLabel =
    teamSetup && features?.some(hasSelectedTeamWorkflowOption) ? t("teamSetup.title") : undefined;

  const hasAnyControl = resolveHasAnyControl({
    providerOptions,
    canSelectModel,
    thinkingOptions,
    features,
    hasMode: modeControl !== null && modeControl !== undefined,
  });
  const featureControls = useMemo(
    () =>
      remainingFeatures.map((feature) => {
        if (feature.type === "toggle") return { type: "toggle" as const };
        const selectedOption = feature.options.find((option) => option.id === feature.value);
        return {
          type: "select" as const,
          label: selectedOption
            ? formatFeatureOptionLabel(feature.id, selectedOption, workflowQuotaAccounts)
            : formatAgentFeatureLabel(feature),
        };
      }),
    [remainingFeatures, workflowQuotaAccounts],
  );
  const controlPresence = useMemo(
    () => ({
      hasModel: canSelectModel,
      hasThinking: false,
      hasMode: !useCompactModelSheet && modeControl !== null && modeControl !== undefined,
      features: useCompactModelSheet ? [] : featureControls,
      teamSetupLabel,
      fontScale,
    }),
    [canSelectModel, featureControls, fontScale, modeControl, teamSetupLabel, useCompactModelSheet],
  );
  const presentation = useMemo(() => resolveComposerControlPresentation(density), [density]);
  const layoutContextValue = useMemo(
    () => ({
      glyphSize: resolveComposerToolbarGlyphSize(isNative ? "native" : "web"),
      presentation,
    }),
    [presentation],
  );

  const updateDensityForWidth = useCallback(
    (availableWidth: number) => {
      const nextDensity = resolveComposerControlDensity({
        availableWidth,
        currentDensity: densityRef.current,
        controls: controlPresence,
      });
      if (nextDensity === densityRef.current) return;
      densityRef.current = nextDensity;
      setDensity(nextDensity);
    },
    [controlPresence],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const availableWidth = readMeasuredWidth(event);
      if (availableWidth === null) return;
      availableWidthRef.current = availableWidth;
      updateDensityForWidth(availableWidth);
    },
    [updateDensityForWidth],
  );

  useEffect(() => {
    if (availableWidthRef.current > 0) {
      updateDensityForWidth(availableWidthRef.current);
    }
  }, [updateDensityForWidth]);

  const comboboxProviderOptions = useMemo<ComboboxOption[]>(
    () => toComboboxOptions(providerOptions),
    [providerOptions],
  );
  const fallbackModelSelectorProviders = useMemo(
    () => buildFallbackModelSelectorProviders(provider, modelOptions),
    [modelOptions, provider],
  );
  const rawModelSelectorProviders = modelSelectorProviders ?? fallbackModelSelectorProviders;
  const effectiveModelSelectorProviders = useMemo(
    () => groupOmpModelsByProviderNamespace(rawModelSelectorProviders),
    [rawModelSelectorProviders],
  );
  const choosingFirstProvider = !provider && Boolean(onSelectProviderAndModel);
  const modelDisabled =
    disabled ||
    (!provider && (!choosingFirstProvider || effectiveModelSelectorProviders.length === 0));
  const normalizedSelectedModelId = selectedModelId ?? "";
  const selectedModelRow = getAllProviderModelRows(effectiveModelSelectorProviders).find(
    (row) => row.modelId === normalizedSelectedModelId,
  );
  const selectedContextWindowMaxTokens = selectedModelRow?.contextWindowMaxTokens;

  const handleOpenChange = useCallback(
    (selector: AgentControlSelector) =>
      buildOpenChangeHandler(selector, setOpenSelector, onDropdownClose),
    [onDropdownClose],
  );
  const handleModelSelectorOpened = useCallback(() => {
    setModelSelectorOpen(true);
    onModelSelectorOpen?.();
  }, [onModelSelectorOpen]);
  const handleModelSelectorClosed = useCallback(() => {
    setModelSelectorOpen(false);
    onDropdownClose?.();
  }, [onDropdownClose]);
  const handleSheetOpenChange = useCallback(
    (selector: AgentControlSelector) => (nextOpen: boolean) => {
      setOpenSelector(nextOpen ? selector : null);
    },
    [],
  );

  const handleProviderPress = useCallback(() => {
    handleOpenChange("provider")(openSelector !== "provider");
  }, [handleOpenChange, openSelector]);

  const handleProviderOpenChange = useMemo(() => handleOpenChange("provider"), [handleOpenChange]);

  const handleProviderSelect = useCallback(
    (id: string) => onSelectProvider?.(id),
    [onSelectProvider],
  );

  const selectHistoryModel = useCallback(
    (nextProviderId: string, modelId: string) =>
      pickDesktopModel({
        nextProviderId,
        modelId,
        currentProvider: provider,
        onSelectModel,
        onSelectProviderAndModel,
      }),
    [onSelectModel, onSelectProviderAndModel, provider],
  );
  const { history, restoring, markModelSelection, markSettingsChange } = useModelUsageHistory({
    serverId: modelSelectorServerId,
    provider,
    modelId: normalizedSelectedModelId,
    thinkingOptionId: selectedThinkingOptionId,
    thinkingOptions,
    fastMode: partitionedFeatures.fastMode,
    metadataStatus: featureMetadataStatus,
    open: modelSelectorOpen,
    pending: modelSelectionPending || modelSettingsPending || isModelLoading,
    disabled,
    onSelectModel: selectHistoryModel,
    onSelectThinkingOption,
    onSetFeature,
    onApplyConfiguration: onApplyModelConfiguration,
  });
  const handleThinkingSelect = useCallback(
    async (id: string) => {
      markSettingsChange();
      setModelSettingsPending(true);
      try {
        await onSelectThinkingOption?.(id);
      } finally {
        setModelSettingsPending(false);
      }
    },
    [markSettingsChange, onSelectThinkingOption],
  );
  const handleModelFeatureChange = useCallback(
    async (id: string, value: unknown) => {
      markSettingsChange();
      setModelSettingsPending(true);
      try {
        await onSetFeature?.(id, value);
      } finally {
        setModelSettingsPending(false);
      }
    },
    [markSettingsChange, onSetFeature],
  );
  const handleDesktopModelSelect = useCallback(
    async (nextProviderId: string, modelId: string) => {
      markModelSelection(nextProviderId, modelId);
      setModelSelectionPending(true);
      try {
        await pickDesktopModel({
          nextProviderId,
          modelId,
          currentProvider: provider,
          onSelectModel,
          onSelectProviderAndModel,
        });
      } finally {
        setModelSelectionPending(false);
      }
    },
    [markModelSelection, onSelectModel, onSelectProviderAndModel, provider],
  );

  const providerPressableStyle = useMemo(
    () =>
      makeBadgePressableStyle(
        styles.modeBadge,
        styles.disabledBadge,
        disabled || !canSelectProvider,
        openSelector === "provider",
      ),
    [canSelectProvider, disabled, openSelector],
  );

  const handleOpenSheet = useCallback((sheet: Exclude<ActiveSheet, null>) => {
    Keyboard.dismiss();
    setActiveSheet(sheet);
  }, []);

  const handleCloseSheet = useCallback(() => {
    setActiveSheet(null);
    if (!isCompact) onDropdownClose?.();
  }, [isCompact, onDropdownClose]);

  const handleSheetModelSelect = useCallback(
    async (nextProviderId: string, modelId: string) => {
      markModelSelection(nextProviderId, modelId);
      setModelSelectionPending(true);
      try {
        await pickSheetModel({
          nextProviderId,
          modelId,
          currentProvider: provider,
          onSelectProviderAndModel,
          onSelectProvider,
          onSelectModel,
        });
      } finally {
        setModelSelectionPending(false);
      }
    },
    [markModelSelection, onSelectModel, onSelectProvider, onSelectProviderAndModel, provider],
  );
  const showContextControl = provider === "omp" || selectedContextWindowMaxTokens !== undefined;
  const hasModelSettings =
    featureMetadataStatus !== undefined ||
    canSelectThinking ||
    partitionedFeatures.fastMode !== null ||
    (showContextControl && normalizedSelectedModelId.length > 0);
  /* Memoized panels are intentionally passed through the shared model-selector shell. */
  /* eslint-disable react-perf/jsx-no-jsx-as-prop */
  const desktopModelSettings = hasModelSettings ? (
    <ModelSettingsPanel
      thinkingOptions={formattedThinkingOptions}
      selectedThinkingOptionId={selectedThinkingOptionId}
      onSelectThinkingOption={handleThinkingSelect}
      fastMode={partitionedFeatures.fastMode}
      featureMetadataStatus={featureMetadataStatus}
      onSetFeature={handleModelFeatureChange}
      contextControl={
        showContextControl ? (
          <ModelContextWindowControl
            serverId={modelSelectorServerId}
            provider={provider}
            modelId={normalizedSelectedModelId}
            catalogContextWindowMaxTokens={selectedContextWindowMaxTokens}
            enabled={modelSelectorOpen}
            disabled={disabled || modelSelectionPending || modelSettingsPending || restoring}
          />
        ) : null
      }
      disabled={disabled}
      pending={modelSelectionPending || modelSettingsPending || restoring}
    />
  ) : null;
  const compactModelSettings = hasModelSettings ? (
    <ModelSettingsPanel
      thinkingOptions={formattedThinkingOptions}
      selectedThinkingOptionId={selectedThinkingOptionId}
      onSelectThinkingOption={handleThinkingSelect}
      fastMode={partitionedFeatures.fastMode}
      featureMetadataStatus={featureMetadataStatus}
      onSetFeature={handleModelFeatureChange}
      contextControl={
        showContextControl ? (
          <ModelContextWindowControl
            serverId={modelSelectorServerId}
            provider={provider}
            modelId={normalizedSelectedModelId}
            catalogContextWindowMaxTokens={selectedContextWindowMaxTokens}
            enabled={modelSelectorOpen}
            disabled={disabled || modelSelectionPending || modelSettingsPending || restoring}
            compact
          />
        ) : null
      }
      disabled={disabled}
      pending={modelSelectionPending || modelSettingsPending || restoring}
      compact
    />
  ) : null;
  /* eslint-enable react-perf/jsx-no-jsx-as-prop */
  const workflowFooter = useMemo(
    () => (teamCapabilityNotice ? <TeamCapabilityFooter notice={teamCapabilityNotice} /> : null),
    [teamCapabilityNotice],
  );

  if (!hasAnyControl) {
    return null;
  }

  return (
    <ComposerControlLayoutProvider value={layoutContextValue}>
      <View style={styles.container} onLayout={handleLayout}>
        {!useCompactModelSheet ? (
          <DesktopAgentControlsContent
            provider={provider}
            providerOptions={providerOptions}
            selectedProviderId={selectedProviderId}
            selectedModelId={selectedModelId}
            features={remainingFeatures}
            onSetFeature={onSetFeature}
            onDropdownClose={handleModelSelectorClosed}
            onModelSelectorOpen={handleModelSelectorOpened}
            onRetryModelProvider={onRetryModelProvider}
            isRetryingModelProvider={isRetryingModelProvider}
            disabled={disabled}
            accountSelectionDisabled={accountSelectionDisabled}
            isModelLoading={isModelLoading}
            canSelectProvider={canSelectProvider}
            canSelectModel={canSelectModel}
            modelSelectorProviders={effectiveModelSelectorProviders}
            modelDisabled={modelDisabled}
            comboboxProviderOptions={comboboxProviderOptions}
            displayProvider={displayProvider}
            displayThinking={canSelectThinking ? displayThinking : null}
            fastModeTier={getFastModeTier(partitionedFeatures.fastMode)}
            modelSettings={desktopModelSettings}
            modelHistory={history}
            modelSelectorOpen={modelSelectorOpen}
            openSelector={openSelector}
            providerAnchorRef={providerAnchorRef}
            providerPressableStyle={providerPressableStyle}
            handleProviderPress={handleProviderPress}
            handleProviderSelect={handleProviderSelect}
            handleDesktopModelSelect={handleDesktopModelSelect}
            handleProviderOpenChange={handleProviderOpenChange}
            handleOpenChange={handleOpenChange}
            handleNestedOpenChange={handleSheetOpenChange}
            modeControl={modeControl}
            presentation={presentation}
            glyphSize={layoutContextValue.glyphSize}
            activeSheet={activeSheet}
            handleOpenSheet={handleOpenSheet}
            handleCloseSheet={handleCloseSheet}
            modelSelectorServerId={modelSelectorServerId}
            workflowQuotaAccounts={workflowQuotaAccounts}
            workflowFooter={workflowFooter}
          />
        ) : (
          <SheetAgentControlsContent
            provider={provider}
            selectedModelId={selectedModelId}
            features={remainingFeatures}
            oauthAccounts={workflowQuotaAccounts}
            onSetFeature={onSetFeature}
            onDropdownClose={handleModelSelectorClosed}
            onModelSelectorOpen={handleModelSelectorOpened}
            onRetryModelProvider={onRetryModelProvider}
            isRetryingModelProvider={isRetryingModelProvider}
            disabled={disabled}
            accountSelectionDisabled={accountSelectionDisabled}
            isModelLoading={isModelLoading}
            modelSelectorProviders={effectiveModelSelectorProviders}
            modelDisabled={modelDisabled}
            openSelector={openSelector}
            displayThinking={canSelectThinking ? displayThinking : null}
            fastModeTier={getFastModeTier(partitionedFeatures.fastMode)}
            modelSettings={compactModelSettings}
            modelHistory={history}
            handleSheetModelSelect={handleSheetModelSelect}
            handleOpenChange={handleSheetOpenChange}
            modeControl={modeControl}
            modelSelectorServerId={modelSelectorServerId}
            canSwitchProvider={choosingFirstProvider}
          />
        )}
        {compactWorkflow ? (
          <DesktopFeatureItem
            provider={provider}
            feature={compactWorkflow}
            disabled={disabled}
            openSelector={openSelector}
            handleOpenChange={handleOpenChange}
            onSetFeature={onSetFeature}
            footer={workflowFooter}
            compactToolbar
          />
        ) : null}
        {teamSetup && teamSetupLabel ? (
          <TeamSetupControl
            key={teamSetupKey}
            source={teamSetup}
            providers={rawModelSelectorProviders}
            running={teamLeadRunning}
            disabled={disabled}
            onOpenModels={onModelSelectorOpen}
            showLabel={isCompact || presentation.showTeamSetupLabel}
          />
        ) : null}
      </View>
    </ComposerControlLayoutProvider>
  );
}

interface DesktopAgentControlsContentProps {
  provider: string;
  providerOptions?: AgentControlOption[];
  selectedProviderId?: string;
  selectedModelId?: string;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider: boolean;
  disabled: boolean;
  accountSelectionDisabled: boolean;
  isModelLoading: boolean;
  canSelectProvider: boolean;
  canSelectModel: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  modelDisabled: boolean;
  comboboxProviderOptions: ComboboxOption[];
  displayProvider: string;
  displayThinking: string | null;
  fastModeTier: FastModeTier | null;
  modelSettings: ReactNode;
  modelHistory: ModelUsageHistoryProps;
  modelSelectorOpen: boolean;
  openSelector: AgentControlSelector | null;
  providerAnchorRef: RefObject<View | null>;
  providerPressableStyle: (state: PressableStateCallbackType) => StyleProp<ViewStyle>;
  handleProviderPress: () => void;
  handleProviderSelect: (id: string) => void;
  handleDesktopModelSelect: (providerId: string, modelId: string) => void | Promise<void>;
  handleProviderOpenChange: (open: boolean) => void;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  handleNestedOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  modeControl?: AgentModeControlValue | null;
  presentation: ComposerControlPresentation;
  glyphSize: number;
  activeSheet: ActiveSheet;
  handleOpenSheet: (sheet: Exclude<ActiveSheet, null>) => void;
  handleCloseSheet: () => void;
  modelSelectorServerId: string | null;
  workflowQuotaAccounts?: OmpWorkflowQuotaDisplayAccount[];
  workflowFooter?: ReactNode;
}

const DESKTOP_SEARCH_THRESHOLD = 6;

function DesktopAgentControlsContent(props: DesktopAgentControlsContentProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const {
    provider,
    providerOptions,
    selectedProviderId,
    selectedModelId,
    features,
    onSetFeature,
    onDropdownClose,
    onModelSelectorOpen,
    onRetryModelProvider,
    isRetryingModelProvider,
    disabled,
    accountSelectionDisabled,
    isModelLoading,
    canSelectProvider,
    canSelectModel,
    modelSelectorProviders,
    modelDisabled,
    comboboxProviderOptions,
    displayProvider,
    displayThinking,
    fastModeTier,
    modelSettings,
    modelHistory,
    modelSelectorOpen,
    openSelector,
    providerAnchorRef,
    providerPressableStyle,
    handleProviderPress,
    handleProviderSelect,
    handleDesktopModelSelect,
    handleProviderOpenChange,
    handleOpenChange,
    handleNestedOpenChange,
    modeControl,
    presentation,
    glyphSize,
    activeSheet,
    handleOpenSheet,
    handleCloseSheet,
    workflowQuotaAccounts,
    workflowFooter,
  } = props;
  const visibleFeatures = useMemo(() => features?.filter(isComposerFeatureVisible), [features]);
  const modelToolbar = useMemo(
    () => ({ showCaret: presentation.showCarets }),
    [presentation.showCarets],
  );
  const featuresSheetHeader = useMemo<SheetHeader>(
    () => ({ title: t("agentControls.features.title") }),
    [t],
  );
  const handleOpenFeatures = useCallback(() => handleOpenSheet("features"), [handleOpenSheet]);
  const fastModeLabel = fastModeTier
    ? formatAgentFeatureOptionLabel(FAST_MODE_FEATURE_ID, { id: fastModeTier })
    : null;
  const modelSelectionDetail = [displayThinking, fastModeLabel].filter(Boolean).join(" · ");
  const fastModeActive = fastModeTier === "on" || fastModeTier === "ultrafast";
  const fastModeColor = theme.colors.palette.yellow[400];
  const triggerAccessory = useMemo(
    () =>
      (displayThinking && presentation.showThinkingLabel) || fastModeActive ? (
        <DesktopModelTriggerAccessory
          thinkingLabel={displayThinking}
          showThinkingLabel={presentation.showThinkingLabel}
          fastModeTier={fastModeTier}
          fastModeLabel={fastModeLabel}
          fastModeColor={fastModeColor}
        />
      ) : null,
    [
      displayThinking,
      presentation.showThinkingLabel,
      fastModeActive,
      fastModeTier,
      fastModeLabel,
      fastModeColor,
    ],
  );
  return (
    <>
      {providerOptions && providerOptions.length > 1 ? (
        <>
          <ComboboxTrigger
            ref={providerAnchorRef}
            collapsable={false}
            disabled={disabled || !canSelectProvider}
            onPress={handleProviderPress}
            style={providerPressableStyle}
            accessibilityRole="button"
            accessibilityLabel={t("agentControls.provider.select")}
            testID="agent-provider-selector"
          >
            <Text style={styles.modeBadgeText}>{displayProvider}</Text>
          </ComboboxTrigger>
          <Combobox
            options={comboboxProviderOptions}
            value={selectedProviderId ?? ""}
            onSelect={handleProviderSelect}
            searchable={comboboxProviderOptions.length > DESKTOP_SEARCH_THRESHOLD}
            open={openSelector === "provider"}
            onOpenChange={handleProviderOpenChange}
            anchorRef={providerAnchorRef}
            desktopPlacement="top-start"
          />
        </>
      ) : null}

      {canSelectModel ? (
        <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger asChild triggerRefProp="ref">
            <View style={styles.modelControl}>
              <CombinedModelSelector
                providers={modelSelectorProviders}
                selectedProvider={provider}
                selectedModel={selectedModelId ?? ""}
                selectionDetail={modelSelectionDetail}
                onSelect={handleDesktopModelSelect}
                browseProviders={!provider}
                isLoading={isModelLoading}
                disabled={modelDisabled}
                onOpen={onModelSelectorOpen}
                onClose={onDropdownClose}
                onRetryProvider={onRetryModelProvider}
                isRetryingProvider={isRetryingModelProvider}
                desktopPlacement="top-start"
                desktopMinWidth={400}
                toolbar={modelToolbar}
                footer={modelSettings}
                history={modelHistory}
                triggerAccessory={triggerAccessory}
                dismissOnSelect={false}
                open={modelSelectorOpen}
              />
            </View>
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <Text style={styles.tooltipText}>{t(getAgentControlHintKey("model"))}</Text>
          </TooltipContent>
        </Tooltip>
      ) : null}

      {modeControl ? <AgentModeControl {...modeControl} onClose={onDropdownClose} /> : null}

      {presentation.aggregateFeatures && visibleFeatures?.length ? (
        <>
          <Pressable
            onPress={handleOpenFeatures}
            disabled={disabled}
            style={styles.modeIconBadge}
            accessibilityRole="button"
            accessibilityLabel={t("agentControls.features.open")}
            testID="agent-controls-features"
          >
            <ComposerToolbarGlyph size={glyphSize}>
              <Settings2 size={glyphSize} color={theme.colors.foregroundMuted} />
            </ComposerToolbarGlyph>
          </Pressable>
          <AdaptiveModalSheet
            header={featuresSheetHeader}
            visible={activeSheet === "features"}
            onClose={handleCloseSheet}
            testID="agent-features-sheet"
          >
            {visibleFeatures.map((feature) => (
              <SheetFeatureItem
                key={`feature-${feature.id}`}
                provider={provider}
                feature={feature}
                oauthAccounts={workflowQuotaAccounts}
                disabled={
                  disabled ||
                  (accountSelectionDisabled && feature.id === OMP_OAUTH_ACCOUNT_FEATURE_ID)
                }
                openSelector={openSelector}
                handleOpenChange={handleNestedOpenChange}
                onSetFeature={onSetFeature}
                footer={feature.id === WORKFLOW_MODE_FEATURE_ID ? workflowFooter : undefined}
              />
            ))}
          </AdaptiveModalSheet>
        </>
      ) : (
        visibleFeatures?.map((feature) => (
          <DesktopFeatureItem
            key={`feature-${feature.id}`}
            provider={provider}
            feature={feature}
            oauthAccounts={workflowQuotaAccounts}
            disabled={
              disabled || (accountSelectionDisabled && feature.id === OMP_OAUTH_ACCOUNT_FEATURE_ID)
            }
            openSelector={openSelector}
            handleOpenChange={handleOpenChange}
            onSetFeature={onSetFeature}
            onActionComplete={onDropdownClose}
            footer={feature.id === WORKFLOW_MODE_FEATURE_ID ? workflowFooter : undefined}
          />
        ))
      )}
    </>
  );
}

function DesktopModelTriggerAccessory({
  thinkingLabel,
  showThinkingLabel,
  fastModeTier,
  fastModeLabel,
  fastModeColor,
}: {
  thinkingLabel: string | null;
  showThinkingLabel: boolean;
  fastModeTier: FastModeTier | null;
  fastModeLabel: string | null;
  fastModeColor: string;
}) {
  const FastModeIcon =
    fastModeTier === "on" || fastModeTier === "ultrafast"
      ? getAgentFeatureOptionIcon(FAST_MODE_FEATURE_ID, fastModeTier, "zap")
      : null;
  return (
    <>
      {thinkingLabel && showThinkingLabel ? (
        <Text style={styles.modelAccessoryText}>{thinkingLabel}</Text>
      ) : null}
      {FastModeIcon ? (
        <FastModeIcon
          size={14}
          color={fastModeColor}
          accessibilityLabel={fastModeLabel ?? undefined}
        />
      ) : null}
    </>
  );
}

interface SheetAgentControlsContentProps {
  provider: string;
  selectedModelId?: string;
  features?: AgentFeature[];
  oauthAccounts?: OmpWorkflowQuotaDisplayAccount[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider: boolean;
  disabled: boolean;
  accountSelectionDisabled: boolean;
  isModelLoading: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  modelDisabled: boolean;
  openSelector: AgentControlSelector | null;
  displayThinking: string | null;
  fastModeTier: FastModeTier | null;
  modelSettings: ReactNode;
  modelHistory: ModelUsageHistoryProps;
  handleSheetModelSelect: (providerId: string, modelId: string) => void | Promise<void>;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  modeControl?: AgentModeControlValue | null;
  modelSelectorServerId: string | null;
  canSwitchProvider: boolean;
}

function SheetAgentControlsContent(props: SheetAgentControlsContentProps) {
  const {
    provider,
    selectedModelId,
    features,
    oauthAccounts,
    onSetFeature,
    onDropdownClose,
    onModelSelectorOpen,
    onRetryModelProvider,
    isRetryingModelProvider,
    disabled,
    accountSelectionDisabled,
    isModelLoading,
    modelSelectorProviders,
    modelDisabled,
    openSelector,
    displayThinking,
    fastModeTier,
    modelSettings,
    modelHistory,
    handleSheetModelSelect,
    handleOpenChange,
    modeControl,
    canSwitchProvider,
  } = props;
  const visibleFeatures = useMemo(() => features?.filter(isComposerFeatureVisible), [features]);

  const sheetControls = (
    <View style={styles.combinedSheetControls} testID="agent-controls-combined-sheet-controls">
      {modelSettings}
      {modeControl ? <AgentModeControl {...modeControl} surface="sheet" /> : null}
      {(visibleFeatures ?? []).map((feature) => (
        <SheetFeatureItem
          key={`feature-${feature.id}`}
          provider={provider}
          feature={feature}
          oauthAccounts={oauthAccounts}
          disabled={
            disabled || (accountSelectionDisabled && feature.id === OMP_OAUTH_ACCOUNT_FEATURE_ID)
          }
          openSelector={openSelector}
          handleOpenChange={handleOpenChange}
          onSetFeature={onSetFeature}
        />
      ))}
    </View>
  );

  return (
    <CompactModelSheet
      providers={modelSelectorProviders}
      selectedProvider={provider}
      selectedModel={selectedModelId ?? ""}
      thinkingLabel={displayThinking}
      fastModeTier={fastModeTier}
      onSelect={handleSheetModelSelect}
      history={modelHistory}
      isLoading={isModelLoading}
      disabled={modelDisabled}
      onOpen={onModelSelectorOpen}
      onClose={onDropdownClose}
      onRetryProvider={onRetryModelProvider}
      isRetryingProvider={isRetryingModelProvider}
      canSwitchProvider={canSwitchProvider}
    >
      {sheetControls}
    </CompactModelSheet>
  );
}

const WORKFLOW_OPTION_TRANSLATIONS = {
  standard: {
    label: "agentControls.features.workflow.standard",
    description: "agentControls.features.workflow.standardDescription",
  },
  chat: {
    label: "agentControls.features.workflow.chat",
    description: "agentControls.features.workflow.chatDescription",
  },
  plan: {
    label: "agentControls.features.workflow.plan",
    description: "agentControls.features.workflow.planDescription",
  },
  goal: {
    label: "agentControls.features.workflow.goal",
    description: "agentControls.features.workflow.goalDescription",
  },
  team: {
    label: "agentControls.features.workflow.team",
    description: "agentControls.features.workflow.teamDescription",
  },
} as const;

function getWorkflowOptionIconColor(
  featureId: string,
  optionId: unknown,
  colors: { accent: string; green: string; fallback: string | undefined },
): string | undefined {
  if (featureId !== "workflow_mode") return colors.fallback;
  if (optionId === "plan") return colors.accent;
  if (optionId === "chat") return colors.green;
  return colors.fallback;
}

function getWorkflowOptionTranslations(optionId: string) {
  return Object.hasOwn(WORKFLOW_OPTION_TRANSLATIONS, optionId)
    ? WORKFLOW_OPTION_TRANSLATIONS[optionId as keyof typeof WORKFLOW_OPTION_TRANSLATIONS]
    : undefined;
}

function FeatureSelectComboboxOption({
  provider,
  option,
  selected,
  active,
  onPress,
  featureId,
  featureIcon,
  iconColor,
}: {
  provider: string;
  option: ComboboxOption;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  featureId: string;
  featureIcon?: string;
  iconColor: string;
}) {
  const { t } = useTranslation();
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const workflowTranslations =
    featureId === WORKFLOW_MODE_FEATURE_ID ? getWorkflowOptionTranslations(option.id) : undefined;
  const handlePress = useCallback(() => {
    setTooltipOpen(false);
    onPress();
  }, [onPress]);
  const IconComponent = getAgentFeatureOptionIcon(featureId, option.id, featureIcon);
  const leadingSlot = useMemo(
    () => <IconComponent size={16} color={iconColor} />,
    [IconComponent, iconColor],
  );
  const item = (
    <ComboboxItem
      label={workflowTranslations ? t(workflowTranslations.label) : option.label}
      selected={selected}
      active={active}
      onPress={workflowTranslations ? handlePress : onPress}
      leadingSlot={leadingSlot}
      testID={workflowTranslations ? `agent-workflow-${option.id}` : undefined}
    />
  );
  if (!workflowTranslations) return item;

  return (
    <Tooltip
      open={tooltipOpen}
      onOpenChange={setTooltipOpen}
      delayDuration={0}
      enabledOnDesktop
      enabledOnMobile={false}
    >
      <TooltipTrigger asChild>
        {/* ComboboxItem does not forward hover events or refs; anchor the unchanged row in a View. */}
        <View collapsable={false}>{item}</View>
      </TooltipTrigger>
      <TooltipContent side="right" align="center" offset={8}>
        <Text style={styles.tooltipText}>
          {option.id === "standard" && provider !== "omp"
            ? t("agentControls.features.workflow.defaultDescription")
            : t(workflowTranslations.description)}
        </Text>
      </TooltipContent>
    </Tooltip>
  );
}

function TeamCapabilityFooter({ notice }: { notice: DraftTeamCapabilityNotice }) {
  const { t } = useTranslation();
  return (
    <View style={styles.workflowNotice}>
      <Text
        accessibilityLiveRegion="polite"
        style={styles.workflowNoticeText}
        testID="team-capability-notice"
      >
        {notice.status === "checking"
          ? t("agentControls.features.workflow.teamChecking")
          : t("agentControls.features.workflow.teamCheckFailed", { reason: notice.reason })}
      </Text>
      {notice.status === "error" && notice.retry ? (
        <Button variant="ghost" size="sm" onPress={notice.retry} testID="team-capability-retry">
          {t("common.actions.retry")}
        </Button>
      ) : null}
    </View>
  );
}

function DesktopFeatureItem({
  provider,
  feature,
  oauthAccounts,
  disabled,
  openSelector,
  handleOpenChange,
  onSetFeature,
  onActionComplete,
  footer,
  compactToolbar = false,
}: {
  provider: string;
  feature: AgentFeature;
  disabled: boolean;
  oauthAccounts?: readonly OmpWorkflowQuotaDisplayAccount[];
  openSelector: AgentControlSelector | null;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  onSetFeature?: (featureId: string, value: unknown) => void;
  onActionComplete?: () => void;
  footer?: ReactNode;
  compactToolbar?: boolean;
}) {
  const { theme } = useUnistyles();
  const featureSelector: AgentControlSelector = `feature-${feature.id}`;
  const featureAnchorRef = useRef<View>(null);
  const featureLabel = formatAgentFeatureLabel(feature);

  const handleFeatureOpenChange = useMemo(
    () => handleOpenChange(featureSelector),
    [handleOpenChange, featureSelector],
  );
  const handleSelectPress = useCallback(
    () => handleFeatureOpenChange(openSelector !== featureSelector),
    [featureSelector, handleFeatureOpenChange, openSelector],
  );

  const handleTogglePress = useCallback(() => {
    if (feature.type === "toggle") {
      onSetFeature?.(feature.id, !feature.value);
      onActionComplete?.();
    }
  }, [feature, onActionComplete, onSetFeature]);

  const handleSelectOption = useCallback(
    (optionId: string) => {
      onSetFeature?.(feature.id, optionId);
    },
    [feature.id, onSetFeature],
  );
  const comboboxOptions = useMemo<ComboboxOption[]>(
    () =>
      feature.type === "select"
        ? feature.options.map((option) => ({
            id: option.id,
            label: formatFeatureOptionLabel(feature.id, option, oauthAccounts),
          }))
        : [],
    [feature, oauthAccounts],
  );
  const renderSelectOption = useCallback(
    (args: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }): ReactElement => (
      <FeatureSelectComboboxOption
        provider={provider}
        option={args.option}
        selected={args.selected}
        active={args.active}
        onPress={args.onPress}
        featureId={feature.id}
        featureIcon={feature.icon}
        iconColor={
          (args.selected
            ? getWorkflowOptionIconColor(feature.id, args.option.id, {
                accent: theme.colors.accent,
                green: theme.colors.palette.green[400],
                fallback: theme.colors.foreground,
              })
            : theme.colors.foreground) ?? theme.colors.foreground
        }
      />
    ),
    [
      feature.icon,
      feature.id,
      provider,
      theme.colors.accent,
      theme.colors.foreground,
      theme.colors.palette.green,
    ],
  );

  if (feature.type === "toggle") {
    const FeatureIcon = getAgentFeatureIcon(feature.icon);
    return (
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild triggerRefProp="ref">
          <AgentControlTrigger
            icon={FeatureIcon}
            iconColor={getFeatureIconColor(
              feature.id,
              feature.value,
              theme.colors.palette,
              theme.colors.foregroundMuted,
            )}
            surface="toolbar"
            label={feature.label}
            showToolbarLabel={false}
            disabled={disabled}
            onPress={handleTogglePress}
            accessibilityLabel={getFeatureTooltip(feature)}
            testID={`agent-feature-${feature.id}`}
          />
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>{getFeatureTooltip(feature)}</Text>
        </TooltipContent>
      </Tooltip>
    );
  }

  if (feature.type === "select") {
    const FeatureIcon = getAgentFeatureOptionIcon(feature.id, feature.value, feature.icon);
    const selectedOption = feature.options.find((o) => o.id === feature.value);
    const selectedOptionValueLabel = selectedOption
      ? formatFeatureOptionLabel(feature.id, selectedOption, oauthAccounts)
      : null;
    const selectedOptionLabel = selectedOptionValueLabel ?? featureLabel;
    const accountControlLabels =
      feature.id === OMP_OAUTH_ACCOUNT_FEATURE_ID
        ? resolveOmpAccountControlLabels({
            featureLabel,
            accountLabel: selectedOptionValueLabel,
          })
        : null;
    const toolbarValueLabel = accountControlLabels?.buttonLabel ?? selectedOptionLabel;
    const tooltipLabel =
      accountControlLabels?.tooltipLabel ?? `${featureLabel}: ${selectedOptionLabel}`;
    return (
      <>
        <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger asChild triggerRefProp="ref">
            <AgentControlTrigger
              ref={featureAnchorRef}
              icon={FeatureIcon}
              iconColor={getWorkflowOptionIconColor(feature.id, feature.value, {
                accent: theme.colors.accent,
                green: theme.colors.palette.green[400],
                fallback: undefined,
              })}
              surface="toolbar"
              label={featureLabel}
              value={compactToolbar ? featureLabel : toolbarValueLabel}
              open={openSelector === featureSelector}
              disabled={disabled}
              onPress={handleSelectPress}
              accessibilityLabel={tooltipLabel}
              testID={`agent-feature-${feature.id}`}
            />
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <Text style={styles.tooltipText}>{tooltipLabel}</Text>
          </TooltipContent>
        </Tooltip>
        <Combobox
          options={comboboxOptions}
          value={String(feature.value)}
          onSelect={handleSelectOption}
          open={openSelector === featureSelector}
          onOpenChange={handleFeatureOpenChange}
          anchorRef={featureAnchorRef}
          title={featureLabel}
          presentation={compactToolbar ? "push" : undefined}
          desktopPlacement="top-start"
          searchable={false}
          renderOption={renderSelectOption}
          footer={footer}
        />
      </>
    );
  }

  return null;
}

function SheetFeatureItem({
  provider,
  feature,
  oauthAccounts,
  disabled,
  openSelector,
  handleOpenChange,
  onSetFeature,
  footer,
}: {
  provider: string;
  feature: AgentFeature;
  disabled: boolean;
  oauthAccounts?: readonly OmpWorkflowQuotaDisplayAccount[];
  openSelector: AgentControlSelector | null;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  onSetFeature?: (featureId: string, value: unknown) => void;
  footer?: ReactNode;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const featureLabel = formatAgentFeatureLabel(feature);
  const featureSelector: AgentControlSelector = `feature-${feature.id}`;
  const featureAnchorRef = useRef<View>(null);

  const handleFeatureOpenChange = useMemo(
    () => handleOpenChange(featureSelector),
    [handleOpenChange, featureSelector],
  );
  const handleSelectPress = useCallback(
    () => handleFeatureOpenChange(openSelector !== featureSelector),
    [featureSelector, handleFeatureOpenChange, openSelector],
  );
  const sheetHeader = useMemo<SheetHeader>(() => ({ title: featureLabel }), [featureLabel]);

  const handleSelectOption = useCallback(
    (optionId: string) => {
      onSetFeature?.(feature.id, feature.type === "toggle" ? optionId === "true" : optionId);
    },
    [feature.id, feature.type, onSetFeature],
  );
  const comboboxOptions = useMemo<ComboboxOption[]>(() => {
    if (feature.type === "select") {
      return feature.options.map((option) => ({
        id: option.id,
        label: formatFeatureOptionLabel(feature.id, option, oauthAccounts),
      }));
    }
    return [
      { id: "true", label: t("agentControls.features.on") },
      { id: "false", label: t("agentControls.features.off") },
    ];
  }, [feature, oauthAccounts, t]);
  const renderSelectOption = useCallback(
    (args: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }): ReactElement => (
      <FeatureSelectComboboxOption
        provider={provider}
        option={args.option}
        selected={args.selected}
        active={args.active}
        onPress={args.onPress}
        featureId={feature.id}
        featureIcon={feature.icon}
        iconColor={
          (args.selected
            ? getWorkflowOptionIconColor(feature.id, args.option.id, {
                accent: theme.colors.accent,
                green: theme.colors.palette.green[400],
                fallback: theme.colors.foreground,
              })
            : theme.colors.foreground) ?? theme.colors.foreground
        }
      />
    ),
    [
      feature.icon,
      feature.id,
      provider,
      theme.colors.accent,
      theme.colors.foreground,
      theme.colors.palette.green,
    ],
  );

  if (feature.type === "toggle") {
    const FeatureIcon = getAgentFeatureIcon(feature.icon);
    return (
      <>
        <AgentControlTrigger
          ref={featureAnchorRef}
          icon={FeatureIcon}
          iconColor={getFeatureIconColor(
            feature.id,
            feature.value,
            theme.colors.palette,
            theme.colors.foregroundMuted,
          )}
          surface="sheet"
          label={featureLabel}
          value={feature.value ? t("agentControls.features.on") : t("agentControls.features.off")}
          open={openSelector === featureSelector}
          disabled={disabled}
          onPress={handleSelectPress}
          accessibilityLabel={getFeatureTooltip(feature)}
          testID={`agent-feature-${feature.id}`}
        />
        <Combobox
          options={comboboxOptions}
          value={String(feature.value)}
          onSelect={handleSelectOption}
          open={openSelector === featureSelector}
          onOpenChange={handleFeatureOpenChange}
          anchorRef={featureAnchorRef}
          presentation="push"
          searchable={false}
          header={sheetHeader}
        />
      </>
    );
  }

  if (feature.type === "select") {
    const FeatureIcon = getAgentFeatureOptionIcon(feature.id, feature.value, feature.icon);
    const selectedOption = feature.options.find((o) => o.id === feature.value);
    const selectedOptionLabel = selectedOption
      ? formatFeatureOptionLabel(feature.id, selectedOption, oauthAccounts)
      : featureLabel;
    return (
      <>
        <AgentControlTrigger
          ref={featureAnchorRef}
          icon={FeatureIcon}
          iconColor={getWorkflowOptionIconColor(feature.id, feature.value, {
            accent: theme.colors.accent,
            green: theme.colors.palette.green[400],
            fallback: undefined,
          })}
          surface="sheet"
          label={featureLabel}
          value={selectedOptionLabel}
          open={openSelector === featureSelector}
          disabled={disabled}
          onPress={handleSelectPress}
          accessibilityLabel={`${featureLabel}: ${selectedOptionLabel}`}
          testID={`agent-feature-${feature.id}`}
        />
        <Combobox
          options={comboboxOptions}
          value={String(feature.value)}
          onSelect={handleSelectOption}
          open={openSelector === featureSelector}
          onOpenChange={handleFeatureOpenChange}
          anchorRef={featureAnchorRef}
          presentation="push"
          header={sheetHeader}
          searchable={false}
          renderOption={renderSelectOption}
          footer={footer}
        />
      </>
    );
  }

  return null;
}

// This component coordinates persisted and live agent-control state across all providers.
// eslint-disable-next-line complexity
export const AgentControls = memo(function AgentControls({
  agentId,
  serverId,
  onDropdownClose,
  isCompactLayout,
  teamSetup,
}: AgentControlsProps) {
  const { t, i18n } = useTranslation();
  const { updatePreferences } = useFormPreferences();
  const agent = useSessionStore(
    useShallow((state) => selectAgentControlsSlice(state, serverId, agentId)),
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const hostSupportsTeam = useHostFeature(serverId, "ompTeamWorkflow");
  const canUseTeam =
    (agent?.provider === "omp" || agent?.provider === "antigravity") &&
    agent.canLeadTeam &&
    hostSupportsTeam &&
    agent.features?.some(hasTeamWorkflowOption);
  const features = useMemo(
    () => resolveWorkflowFeatures(agent?.features, agent?.provider, canUseTeam),
    [agent?.features, agent?.provider, canUseTeam],
  );
  const supportsConfigApply = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentConfigApply === true,
  );
  const toast = useToast();
  const modeControl = useLiveAgentModeControl(serverId, agentId);
  const commandCenterModes = toCommandCenterModes(modeControl);

  const {
    entries: snapshotEntries,
    isLoading: snapshotIsLoading,
    isRefreshing: snapshotIsRefreshing,
    refresh: refreshSnapshot,
    refetchIfStale: refetchSnapshotIfStale,
  } = useProvidersSnapshot(serverId);

  const snapshotSelectedEntry = useMemo(
    () => resolveSnapshotSelectedEntry(snapshotEntries, agent?.provider),
    [snapshotEntries, agent?.provider],
  );

  const snapshotModels = useMemo(
    () => filterSelectableModels(snapshotSelectedEntry?.models ?? null),
    [snapshotSelectedEntry?.models],
  );
  const models = useMemo(
    () =>
      agent?.provider === "antigravity"
        ? resolveLiveAntigravityModels(snapshotModels, agent.features)
        : snapshotModels,
    [agent?.features, agent?.provider, snapshotModels],
  );
  const selectedProviderIsLoading =
    snapshotSelectedEntry?.status === "loading" && (!models || models.length === 0);

  const agentProviderDefinitions = useMemo(
    () => buildAgentProviderDefinitions(agent?.provider, snapshotEntries),
    [agent?.provider, snapshotEntries],
  );
  const controlProviderDefinitions = modeControl?.providerDefinitions ?? agentProviderDefinitions;

  const agentProviderModels = useMemo(
    () => buildAgentProviderModels(agent?.provider, models),
    [agent?.provider, models],
  );
  const agentModelSelectorProviders = useMemo(() => {
    if (agent?.provider === "antigravity" && models && models.length > 0) {
      const entry: Parameters<typeof buildSelectableProviderSelectorProviders>[0] = [
        snapshotSelectedEntry
          ? {
              ...snapshotSelectedEntry,
              status: snapshotSelectedEntry.status === "error" ? "error" : "ready",
              models,
            }
          : {
              provider: "antigravity",
              label: agentProviderDefinitions[0]?.label ?? "Antigravity CLI",
              status: "ready",
              enabled: true,
              models,
              modes: [],
            },
      ];
      return buildSelectableProviderSelectorProviders(entry, { includeAntigravity: true });
    }
    if (snapshotSelectedEntry) {
      return buildSelectableProviderSelectorProviders([snapshotSelectedEntry], {
        includeAntigravity: agent?.provider === "antigravity",
      });
    }
    return buildProviderSelectorProviders({
      providerDefinitions: agentProviderDefinitions,
      modelsByProvider: agentProviderModels,
    });
  }, [
    agent?.provider,
    agentProviderDefinitions,
    agentProviderModels,
    models,
    snapshotSelectedEntry,
  ]);

  const modelSelection = resolveAgentModelSelection({
    models,
    runtimeModelId: agent?.runtimeModelId,
    configuredModelId: agent?.model,
    explicitThinkingOptionId: agent?.runtimeThinkingOptionId ?? agent?.thinkingOptionId,
  });

  const modelOptions = useMemo<AgentControlOption[]>(() => {
    return (models ?? []).map((model) => ({ id: model.id, label: model.label }));
  }, [models]);

  const thinkingOptions = useMemo<AgentControlOption[]>(() => {
    return (modelSelection.thinkingOptions ?? []).map((option) => ({
      id: option.id,
      label: formatThinkingOptionLabel(option),
    }));
  }, [modelSelection.thinkingOptions]);

  const agentProvider = agent?.provider;
  const activeModelId = modelSelection.activeModelId;
  const { accounts: workflowQuotaAccounts } = useOmpAccountQuota(
    serverId,
    agentProvider,
    activeModelId,
  );
  const workflowLocale = (i18n.resolvedLanguage ?? i18n.language) as SupportedLocale;

  const handleSelectModel = useCallback(
    async (modelId: string) => {
      if (!client || !agentProvider) {
        return;
      }
      try {
        await client.setAgentModel(agentId, modelId);
        await updatePreferences((current) =>
          mergeProviderPreferences({
            preferences: current,
            provider: agentProvider,
            updates: { model: modelId },
          }),
        );
      } catch (error) {
        console.warn("[AgentControls] setAgentModel or persist preference failed", error);
        toast.error(toErrorMessage(error));
      }
    },
    [agentId, agentProvider, client, toast, updatePreferences],
  );
  const handleSelectCommandCenterModel = useCallback(
    (_provider: AgentProvider, modelId: string) => handleSelectModel(modelId),
    [handleSelectModel],
  );

  const handleSelectThinkingOption = useCallback(
    (thinkingOptionId: string) => {
      if (!client || !agentProvider) {
        return;
      }
      if (activeModelId) {
        void updatePreferences((current) =>
          mergeProviderPreferences({
            preferences: current,
            provider: agentProvider,
            updates: {
              model: activeModelId,
              thinkingByModel: {
                [activeModelId]: thinkingOptionId,
              },
            },
          }),
        ).catch((error) => {
          console.warn("[AgentControls] persist thinking preference failed", error);
        });
      }
      return client
        .setAgentThinkingOption(agentId, thinkingOptionId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.warn("[AgentControls] setAgentThinkingOption failed", error);
          toast.error(toErrorMessage(error));
        });
    },
    [activeModelId, agentId, agentProvider, client, toast, updatePreferences],
  );

  const handleSetFeature = useCallback(
    async (featureId: string, value: unknown) => {
      if (!client || !agentProvider) {
        return;
      }
      if (
        featureId === WORKFLOW_MODE_FEATURE_ID &&
        ((value === "goal" && agentProvider !== "omp") || (value === "team" && !canUseTeam))
      ) {
        return;
      }
      if (featureId === OMP_OAUTH_ACCOUNT_FEATURE_ID && agent?.status === "running") {
        toast.error(t("agentControls.quota.switchAfterTurn"));
        return;
      }
      try {
        if (agentProvider === "omp" && featureId === WORKFLOW_MODE_FEATURE_ID) {
          if (supportsConfigApply) {
            await client.applyAgentConfig(agentId, {
              featureValues: {
                [WORKFLOW_LOCALE_FEATURE_ID]: workflowLocale,
                [WORKFLOW_MODE_FEATURE_ID]: value,
              },
            });
          } else {
            await client.setAgentFeature(agentId, WORKFLOW_LOCALE_FEATURE_ID, workflowLocale);
            await client.setAgentFeature(agentId, featureId, value);
          }
        } else {
          await client.setAgentFeature(agentId, featureId, value);
        }
        if (!shouldPersistAgentFeatureValue(featureId)) {
          return;
        }
        await updatePreferences((current) =>
          mergeProviderPreferences({
            preferences: current,
            provider: agentProvider,
            updates: {
              featureValues: {
                [featureId]: value,
              },
            },
          }),
        );
      } catch (error) {
        console.warn("[AgentControls] setAgentFeature failed", error);
        toast.error(toErrorMessage(error));
      }
    },
    [
      agent?.status,
      agentId,
      canUseTeam,
      agentProvider,
      client,
      supportsConfigApply,
      t,
      toast,
      updatePreferences,
      workflowLocale,
    ],
  );
  const handleApplyModelConfiguration = useCallback(
    async (selection: ModelUsageSelection) => {
      if (!client || selection.provider !== agentProvider) {
        throw new Error(t("modelSelector.historyUnavailable"));
      }
      const featureValues =
        selection.speed === null
          ? undefined
          : {
              [FAST_MODE_FEATURE_ID]:
                selection.speed === "ultrafast" ? "ultrafast" : selection.speed === "on",
            };
      const config = {
        modelId: selection.modelId,
        ...(selection.thinkingOptionId !== null || agentProvider === "omp"
          ? { thinkingOptionId: selection.thinkingOptionId }
          : {}),
        featureValues,
      };
      if (supportsConfigApply) {
        const notice = await client.applyAgentConfig(agentId, config);
        showProviderNoticeToast(toast, notice);
      } else {
        await client.setAgentModel(agentId, selection.modelId);
        if (selection.thinkingOptionId !== null || agentProvider === "omp") {
          const notice = await client.setAgentThinkingOption(agentId, selection.thinkingOptionId);
          showProviderNoticeToast(toast, notice);
        }
        if (featureValues) {
          await client.setAgentFeature(
            agentId,
            FAST_MODE_FEATURE_ID,
            featureValues[FAST_MODE_FEATURE_ID],
          );
        }
      }
      await updatePreferences((current) =>
        mergeProviderPreferences({
          preferences: current,
          provider: selection.provider,
          updates: {
            model: selection.modelId,
            ...(selection.thinkingOptionId !== null || agentProvider === "omp"
              ? {
                  thinkingByModel: {
                    [selection.modelId]: selection.thinkingOptionId ?? "default",
                  },
                }
              : {}),
            ...(featureValues ? { featureValues } : {}),
          },
        }),
      );
    },
    [agentId, agentProvider, client, supportsConfigApply, t, toast, updatePreferences],
  );

  const activeTeamSetup =
    canUseTeam && features?.some(hasSelectedTeamWorkflowOption) ? teamSetup : undefined;
  const teamQuotaTargets = useMemo(
    () => (activeTeamSetup ? resolveTeamQuotaTargets(activeTeamSetup) : undefined),
    [activeTeamSetup],
  );

  const commandCenterControls = useMemo<AgentControlCommandCenterSource>(
    () => ({
      serverId,
      ownerKey: agentId,
      provider: agentProvider,
      providerDefinitions: controlProviderDefinitions,
      isRunning: agent?.status === "running",
      teamQuotaTargets,
      models: {
        providers: agentModelSelectorProviders,
        selectedProvider: agentProvider,
        selectedModelId: activeModelId,
        select: handleSelectCommandCenterModel,
      },
      thinking: {
        options: modelSelection.thinkingOptions,
        selectedId: modelSelection.selectedThinkingId,
        select: handleSelectThinkingOption,
      },
      modes: commandCenterModes,
      features: {
        list: features,
        set: handleSetFeature,
      },
    }),
    [
      activeModelId,
      features,
      agentId,
      agent?.status,
      agentModelSelectorProviders,
      agentProvider,
      commandCenterModes,
      handleSelectCommandCenterModel,
      handleSelectThinkingOption,
      handleSetFeature,
      controlProviderDefinitions,
      modelSelection.selectedThinkingId,
      modelSelection.thinkingOptions,
      serverId,
      teamQuotaTargets,
    ],
  );

  const commandCenterRegistration = (
    <AgentControlCommandCenterRegistration
      sourceId={`agent:${serverId}:${agentId}`}
      enabled={Boolean(client)}
      controls={commandCenterControls}
    />
  );

  const handleModelSelectorOpen = useCallback(() => {
    refetchSnapshotIfStale(agentProvider);
  }, [agentProvider, refetchSnapshotIfStale]);

  const handleRetryModelProvider = useCallback(
    (provider: AgentProvider) => {
      void refreshSnapshot([provider]);
    },
    [refreshSnapshot],
  );

  if (!agent) {
    return null;
  }
  const featureMetadataStatus = agent.features === undefined ? "loading" : "ready";

  return (
    <>
      {commandCenterRegistration}
      <ControlledAgentControls
        provider={agent.provider}
        modelSelectorProviders={agentModelSelectorProviders}
        modelOptions={modelOptions}
        selectedModelId={modelSelection.activeModelId ?? undefined}
        onSelectModel={handleSelectModel}
        thinkingOptions={thinkingOptions.length > 0 ? thinkingOptions : undefined}
        selectedThinkingOptionId={modelSelection.selectedThinkingId ?? undefined}
        onSelectThinkingOption={handleSelectThinkingOption}
        onApplyModelConfiguration={handleApplyModelConfiguration}
        features={features}
        teamSetup={canUseTeam ? teamSetup : undefined}
        teamSetupKey={`${serverId}:${agentId}`}
        teamLeadRunning={agent.status === "running" || agent.hasActiveTurn}
        featureMetadataStatus={agent.provider === "omp" ? featureMetadataStatus : undefined}
        onSetFeature={handleSetFeature}
        isModelLoading={snapshotIsLoading || selectedProviderIsLoading}
        onModelSelectorOpen={handleModelSelectorOpen}
        onRetryModelProvider={handleRetryModelProvider}
        isRetryingModelProvider={snapshotIsRefreshing}
        onDropdownClose={onDropdownClose}
        disabled={!client}
        accountSelectionDisabled={agent.status === "running"}
        modeControl={modeControl}
        modelSelectorServerId={serverId}
        workflowQuotaAccounts={workflowQuotaAccounts}
        isCompactLayout={isCompactLayout}
      />
    </>
  );
});

const DEFAULT_DRAFT_WORKFLOW: AgentFeature = {
  id: WORKFLOW_MODE_FEATURE_ID,
  type: "select",
  label: "Workflow",
  value: "standard",
  options: [{ id: "standard", label: "Standard" }],
};

export function DraftAgentControls({
  providerDefinitions,
  selectedProvider,
  modeOptions,
  selectedMode,
  onSelectMode,
  models,
  selectedModel,
  onSelectModel,
  isModelLoading: _isModelLoading,
  modelSelectorProviders,
  isAllModelsLoading,
  onSelectProviderAndModel,
  thinkingOptions,
  selectedThinkingOptionId,
  onSelectThinkingOption,
  features,
  featureMetadataStatus,
  onEnsureFeatureMetadata,
  teamCapabilityNotice,
  onSetFeature,
  onDropdownClose,
  onModelSelectorOpen,
  onRetryModelProvider,
  isRetryingModelProvider = false,
  disabled = false,
  modelSelectorServerId = null,
  isCompactLayout,
  teamSetup,
  teamQuotaTargets,
}: DraftAgentControlsProps) {
  const activeControlSourceId = useId();
  const { isActiveComposer } = useComposerKeyboardScope();
  const supportsTeam = useHostFeature(modelSelectorServerId, "ompTeamWorkflow");
  const canUseTeam =
    (selectedProvider === "omp" || selectedProvider === "antigravity") &&
    Boolean(teamSetup) &&
    supportsTeam;
  const workflowNotice = canUseTeam ? teamCapabilityNotice : undefined;
  const visibleFeatures = useMemo(() => {
    const resolved = resolveWorkflowFeatures(features, selectedProvider, canUseTeam);
    if (workflowNotice && !resolved?.some(({ id }) => id === WORKFLOW_MODE_FEATURE_ID)) {
      // The engine still defaults to Standard while its first workflow response is unavailable.
      return [...(resolved ?? []), DEFAULT_DRAFT_WORKFLOW];
    }
    return resolved;
  }, [canUseTeam, features, selectedProvider, workflowNotice]);
  const mappedThinkingOptions = useMemo<AgentControlOption[]>(
    () => toThinkingControlOptions(thinkingOptions),
    [thinkingOptions],
  );

  const effectiveSelectedThinkingOption =
    selectedThinkingOptionId || mappedThinkingOptions[0]?.id || undefined;

  const modelOptions = useMemo<AgentControlOption[]>(
    () =>
      models.map((model) => ({
        id: model.id,
        label: model.label,
      })),
    [models],
  );
  const { accounts: workflowQuotaAccounts } = useOmpAccountQuota(
    modelSelectorServerId,
    selectedProvider,
    selectedModel,
  );

  const modeControl = useMemo<AgentModeControlValue | null>(
    () =>
      selectedProvider && modeOptions.length > 0
        ? {
            provider: selectedProvider,
            providerDefinitions,
            modeOptions,
            selectedModeId: selectedMode,
            onSelectMode,
            disabled,
          }
        : null,
    [selectedProvider, providerDefinitions, modeOptions, selectedMode, onSelectMode, disabled],
  );

  const activeControlSource = useMemo<AgentControlCommandCenterSource>(
    () => ({
      serverId: modelSelectorServerId ?? "",
      ownerKey: activeControlSourceId,
      provider: selectedProvider,
      providerDefinitions,
      teamQuotaTargets,
      models: {
        providers: modelSelectorProviders,
        selectedProvider,
        selectedModelId: selectedModel,
        select: onSelectProviderAndModel,
      },
      thinking: {
        options: thinkingOptions,
        selectedId: selectedThinkingOptionId,
        select: onSelectThinkingOption,
      },
      modes: {
        options: modeOptions,
        selectedId: selectedMode,
        select: onSelectMode,
      },
      features: {
        list: visibleFeatures,
        set: onSetFeature,
      },
    }),
    [
      activeControlSourceId,
      visibleFeatures,
      modeOptions,
      modelSelectorProviders,
      modelSelectorServerId,
      onSelectMode,
      onSelectProviderAndModel,
      onSelectThinkingOption,
      onSetFeature,
      providerDefinitions,
      selectedMode,
      selectedModel,
      selectedProvider,
      selectedThinkingOptionId,
      teamQuotaTargets,
      thinkingOptions,
    ],
  );
  useActiveAgentControlRegistration({
    sourceId: `draft-controls:${activeControlSourceId}`,
    enabled: isActiveComposer && !disabled,
    controls: activeControlSource,
  });
  const handleDraftModelSelectorOpen = useCallback(() => {
    onModelSelectorOpen?.();
    onEnsureFeatureMetadata?.();
  }, [onModelSelectorOpen, onEnsureFeatureMetadata]);
  return (
    <ControlledAgentControls
      provider={selectedProvider ?? ""}
      modelSelectorProviders={modelSelectorProviders}
      modelOptions={modelOptions}
      selectedModelId={selectedModel}
      onSelectModel={onSelectModel}
      onSelectProviderAndModel={onSelectProviderAndModel}
      isModelLoading={isAllModelsLoading}
      thinkingOptions={mappedThinkingOptions.length > 0 ? mappedThinkingOptions : undefined}
      selectedThinkingOptionId={effectiveSelectedThinkingOption}
      onSelectThinkingOption={onSelectThinkingOption}
      features={visibleFeatures}
      teamSetup={canUseTeam ? teamSetup : undefined}
      teamSetupKey={modelSelectorServerId ?? undefined}
      featureMetadataStatus={selectedProvider === "omp" ? featureMetadataStatus : undefined}
      teamCapabilityNotice={workflowNotice}
      onSetFeature={onSetFeature}
      onDropdownClose={onDropdownClose}
      onModelSelectorOpen={handleDraftModelSelectorOpen}
      onRetryModelProvider={onRetryModelProvider}
      isRetryingModelProvider={isRetryingModelProvider}
      disabled={disabled}
      modeControl={modeControl}
      modelSelectorServerId={modelSelectorServerId}
      workflowQuotaAccounts={workflowQuotaAccounts}
      isCompactLayout={isCompactLayout}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    minWidth: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    overflow: "hidden",
  },
  modeBadge: {
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "transparent",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius["2xl"],
  },
  modelControl: {
    minWidth: 0,
    flexShrink: 1,
  },
  modelAccessoryText: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  toolbarCaret: {
    width: 14,
    height: 14,
    flexShrink: 0,
  },
  modeIconBadge: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 0,
    flexShrink: 0,
    backgroundColor: "transparent",
    borderRadius: theme.borderRadius.full,
  },
  modeBadgeHovered: {
    backgroundColor: theme.colors.surface2,
  },
  modeBadgePressed: {
    backgroundColor: theme.colors.surface0,
  },
  disabledBadge: {
    opacity: 0.5,
  },
  modeBadgeText: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.4,
  },
  combinedSheetControls: {
    gap: theme.spacing[1],
  },
  workflowNotice: {
    alignItems: "flex-start",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    maxWidth: 280,
  },
  workflowNoticeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
