import equal from "fast-deep-equal";
import type { ComposerAttachment, UserComposerAttachment } from "@/attachments/types";
import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import type { UseAgentFormStateResult } from "@/hooks/use-agent-form-state";
import type { AgentProvider } from "@omp-desktop/protocol/agent-types";
import {
  isTeamCodexModel,
  TEAM_SETUP_FEATURE_ID,
  TeamSetupSchema,
} from "@omp-desktop/protocol/agent-team";

export interface DraftKeyContext {
  selectedServerId: string | null;
}

export type DraftKeyInput = string | ((context: DraftKeyContext) => string);

export function resolveDraftKey(input: {
  draftKey: DraftKeyInput;
  selectedServerId: string | null;
}): string {
  if (typeof input.draftKey === "function") {
    return input.draftKey({ selectedServerId: input.selectedServerId });
  }
  return input.draftKey;
}

export function buildDraftAgentControls(input: {
  formState: UseAgentFormStateResult;
  features?: DraftAgentControlsProps["features"];
  onSetFeature?: DraftAgentControlsProps["onSetFeature"];
  onDropdownClose?: DraftAgentControlsProps["onDropdownClose"];
  featureMetadataStatus?: DraftAgentControlsProps["featureMetadataStatus"];
  onEnsureFeatureMetadata?: DraftAgentControlsProps["onEnsureFeatureMetadata"];
  teamCapabilityNotice?: DraftAgentControlsProps["teamCapabilityNotice"];
}): DraftAgentControlsProps {
  const { formState, features, onSetFeature, onDropdownClose } = input;
  return {
    providerDefinitions: formState.providerDefinitions,
    selectedProvider: formState.selectedProvider,
    modeOptions: formState.modeOptions,
    selectedMode: formState.selectedMode,
    onSelectMode: formState.setModeFromUser,
    models: formState.availableModels,
    selectedModel: formState.selectedModel,
    onSelectModel: formState.setModelFromUser,
    isModelLoading: formState.isModelLoading,
    modelSelectorProviders: formState.modelSelectorProviders,
    isAllModelsLoading: formState.isAllModelsLoading,
    onSelectProviderAndModel: formState.setProviderAndModelFromUser,
    thinkingOptions: formState.availableThinkingOptions,
    selectedThinkingOptionId: formState.selectedThinkingOptionId,
    onSelectThinkingOption: formState.setThinkingOptionFromUser,
    features,
    onSetFeature,
    featureMetadataStatus: input.featureMetadataStatus,
    onEnsureFeatureMetadata: input.onEnsureFeatureMetadata,
    teamCapabilityNotice: input.teamCapabilityNotice,
    onDropdownClose,
    onModelSelectorOpen: formState.refetchProviderModelsIfStale,
    onRetryModelProvider: formState.refreshProviderModels,
    isRetryingModelProvider: formState.isProviderModelsRefreshing,
    modelSelectorServerId: formState.selectedServerId,
  };
}

export function resolveDraftTeamCreation(
  featureValues: Record<string, unknown> | undefined,
  provider: AgentProvider,
  model: string | undefined,
): { featureValues?: Record<string, unknown>; title?: string } {
  const setupValue = featureValues?.[TEAM_SETUP_FEATURE_ID];
  if (setupValue === undefined) return { featureValues };
  const setup = TeamSetupSchema.safeParse(setupValue).data;
  if (!setup) return { featureValues };
  if (
    setup.leadAccountId !== undefined &&
    (provider !== "omp" || !isTeamCodexModel("omp", model))
  ) {
    delete setup.leadAccountId;
    featureValues = { ...featureValues, [TEAM_SETUP_FEATURE_ID]: setup };
  }
  return { featureValues, title: setup.leadName };
}

export function hasDraftContent(input: {
  text: string;
  attachments: UserComposerAttachment[];
}): boolean {
  return input.text.length > 0 || input.attachments.length > 0;
}

export function areAttachmentsEqual(input: {
  left: readonly ComposerAttachment[];
  right: readonly ComposerAttachment[];
}): boolean {
  return equal(input.left, input.right);
}
