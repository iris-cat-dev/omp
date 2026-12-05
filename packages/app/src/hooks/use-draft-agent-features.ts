import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type {
  AgentFeature,
  AgentProvider,
  AgentSessionConfig,
} from "@omp-desktop/protocol/agent-types";
import {
  isTeamCodexModel,
  TEAM_SETUP_FEATURE_ID,
  TeamSetupSchema,
} from "@omp-desktop/protocol/agent-team";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { mergeProviderPreferences, useFormPreferences } from "./use-form-preferences";
import {
  sanitizePersistentAgentFeatureValues,
  shouldPersistAgentFeatureValue,
} from "@/create-agent-preferences/preferences";
import {
  applyWorkflowLocale,
  applyFeatureValues,
  hasTeamWorkflowOption,
  pruneFeatureValues,
  retainDraftTeamValues,
  retainDraftWorkflowValues,
  resolveFeatureValues,
  withoutTeamWorkflowOption,
  WORKFLOW_MODE_FEATURE_ID,
} from "./feature-preferences";
import type { SupportedLocale } from "@/i18n/locales";
import { useProvidersSnapshot } from "./use-providers-snapshot";
import { findModelByReference, getModelDraftFeatures } from "@/provider-selection/model-catalog";
import {
  PROVIDER_FEATURES_GC_TIME_MS,
  PROVIDER_FEATURES_STALE_TIME_MS,
  providerFeaturesQueryRoot,
} from "@/data/provider-features";

type DraftFeatureConfig = Pick<
  AgentSessionConfig,
  "provider" | "cwd" | "modeId" | "model" | "thinkingOptionId" | "featureValues"
>;

export interface DraftAgentFeaturesResult {
  features: AgentFeature[];
  featureValues: Record<string, unknown> | undefined;
  isLoading: boolean;
  metadataStatus: "loading" | "error" | "ready";
  ensureMetadata: () => void;
  setFeatureValue: (featureId: string, value: unknown) => void;
}

export function useDraftAgentFeatures(input: {
  serverId: string | null | undefined;
  provider: AgentProvider | null;
  cwd: string | null | undefined;
  modeId: string | null | undefined;
  modelId: string | null | undefined;
  thinkingOptionId: string | null | undefined;
  initialFeatureValues?: Record<string, unknown>;
  initialWorkflowMode?: "chat";
  allowTeam?: boolean;
  persistPreferences?: boolean;
}): DraftAgentFeaturesResult {
  const { t, i18n } = useTranslation();
  const { serverId, provider, cwd, modeId, modelId, thinkingOptionId, initialFeatureValues } =
    input;
  const [localFeatureValues, setLocalFeatureValues] = useState<Record<string, unknown>>(() => {
    const inherited = sanitizePersistentAgentFeatureValues(initialFeatureValues ?? {});
    return input.initialWorkflowMode
      ? { ...inherited, [WORKFLOW_MODE_FEATURE_ID]: input.initialWorkflowMode }
      : inherited;
  });
  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const hostSupportsTeam = useHostFeature(serverId, "ompTeamWorkflow");
  const { preferences, updatePreferences } = useFormPreferences();
  const normalizedCwd = cwd?.trim() || "";
  const normalizedProvider = provider ?? null;
  const previousProviderRef = useRef<AgentProvider | null>(normalizedProvider);
  const persistedFeatureValues = useMemo(
    () => (provider ? (preferences.providerPreferences?.[provider]?.featureValues ?? {}) : {}),
    [preferences.providerPreferences, provider],
  );
  const account =
    localFeatureValues.oauth_account_credential ??
    persistedFeatureValues.oauth_account_credential ??
    "automatic";

  const isTeamCapableProvider =
    normalizedProvider === "omp" || normalizedProvider === "antigravity";
  const draftConfig = useMemo<DraftFeatureConfig | null>(() => {
    if (!normalizedProvider || !normalizedCwd) {
      return null;
    }
    if (normalizedProvider === "antigravity") {
      return {
        provider: normalizedProvider,
        cwd: normalizedCwd,
        ...(modelId ? { model: modelId } : {}),
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
      };
    }

    return {
      provider: normalizedProvider,
      cwd: normalizedCwd,
      ...(modeId ? { modeId } : {}),
      ...(modelId ? { model: modelId } : {}),
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
      featureValues: { oauth_account_credential: account },
    };
  }, [account, modeId, modelId, normalizedCwd, normalizedProvider, thinkingOptionId]);

  // Subscribe to the form's existing catalog without initiating a refresh.
  const { entries: providerEntries } = useProvidersSnapshot(serverId ?? null, { enabled: false });
  const selectedModel = useMemo(
    () =>
      modelId
        ? findModelByReference(
            providerEntries?.find((entry) => entry.provider === provider)?.models ?? null,
            modelId,
          )
        : null,
    [modelId, provider, providerEntries],
  );
  const modelCapabilities = useMemo(
    () =>
      JSON.stringify([
        selectedModel?.metadata?.provider,
        selectedModel?.metadata?.modelId,
        selectedModel?.metadata?.serviceTiers,
        getModelDraftFeatures(selectedModel)?.map((feature) => [
          feature.id,
          feature.type,
          ...(feature.type === "select" ? [feature.options.map((option) => option.id)] : []),
        ]),
      ]),
    [selectedModel],
  );

  const featuresQuery = useQuery({
    queryKey: [
      ...providerFeaturesQueryRoot(serverId ?? null, normalizedProvider ?? undefined),
      normalizedCwd || null,
      modeId ?? null,
      modelId ?? null,
      thinkingOptionId ?? null,
      account,
      modelCapabilities,
      hostSupportsTeam,
    ],
    enabled: Boolean(serverId && client && isConnected && draftConfig),
    staleTime: PROVIDER_FEATURES_STALE_TIME_MS,
    gcTime: PROVIDER_FEATURES_GC_TIME_MS,
    refetchOnMount: true,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!client || !draftConfig) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.listProviderFeatures(draftConfig);
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.features ?? [];
    },
  });
  const hostCanTeam = input.allowTeam !== false && isTeamCapableProvider && hostSupportsTeam;
  const featureResponse = featuresQuery.data;
  const availableFeaturesRaw = useMemo(() => {
    if (featureResponse !== undefined) {
      return hostCanTeam ? featureResponse : withoutTeamWorkflowOption(featureResponse);
    }
    const fallback = getModelDraftFeatures(selectedModel);
    return fallback ? withoutTeamWorkflowOption(fallback) : undefined;
  }, [featureResponse, hostCanTeam, selectedModel]);
  const availableFeatures = useMemo(() => availableFeaturesRaw ?? [], [availableFeaturesRaw]);
  const supportsTeam = availableFeatures.some(hasTeamWorkflowOption);
  const teamMetadataPending = hostCanTeam && featureResponse === undefined;
  const featureValues = useMemo(() => {
    const resolved =
      availableFeaturesRaw === undefined
        ? retainDraftTeamValues({ ...persistedFeatureValues, ...localFeatureValues }, false)
        : resolveFeatureValues({
            features: availableFeatures,
            persistedFeatureValues,
            localFeatureValues,
          });
    // Changing models can briefly switch the metadata query. Never send a draft
    // explicitly configured as Team as Standard merely because that lookup is pending.
    if (teamMetadataPending && localFeatureValues[WORKFLOW_MODE_FEATURE_ID] === "team") {
      return {
        ...resolved,
        [WORKFLOW_MODE_FEATURE_ID]: "team",
        ...(Object.hasOwn(localFeatureValues, TEAM_SETUP_FEATURE_ID)
          ? { [TEAM_SETUP_FEATURE_ID]: localFeatureValues[TEAM_SETUP_FEATURE_ID] }
          : {}),
      };
    }
    return resolved;
  }, [
    availableFeatures,
    availableFeaturesRaw,
    localFeatureValues,
    persistedFeatureValues,
    teamMetadataPending,
  ]);

  const features = useMemo(() => {
    const applied = applyFeatureValues(availableFeatures, featureValues);
    return isConnected && featuresQuery.isSuccess && !featuresQuery.isFetching
      ? applied
      : applied.filter((feature) => feature.id !== "fast_mode");
  }, [
    availableFeatures,
    featureValues,
    isConnected,
    featuresQuery.isFetching,
    featuresQuery.isSuccess,
  ]);

  const selectedNonCodexLead =
    normalizedProvider !== null &&
    (normalizedProvider !== "omp" || (Boolean(modelId) && !isTeamCodexModel("omp", modelId)));
  useEffect(() => {
    const previousProvider = previousProviderRef.current;
    previousProviderRef.current = normalizedProvider;
    const changedProvider = previousProvider !== null && previousProvider !== normalizedProvider;
    if (!changedProvider && !selectedNonCodexLead) return;
    setLocalFeatureValues((current) => {
      const next = changedProvider
        ? retainDraftWorkflowValues(
            current,
            normalizedProvider === "omp" || normalizedProvider === "antigravity",
          )
        : current;
      if (!selectedNonCodexLead || !Object.hasOwn(next, TEAM_SETUP_FEATURE_ID)) return next;
      const setup = TeamSetupSchema.safeParse(next[TEAM_SETUP_FEATURE_ID]).data;
      if (!setup?.leadAccountId) return next;
      delete setup.leadAccountId;
      return { ...next, [TEAM_SETUP_FEATURE_ID]: setup };
    });
  }, [normalizedProvider, selectedNonCodexLead]);

  useEffect(() => {
    if (
      availableFeaturesRaw === undefined ||
      !featuresQuery.isSuccess ||
      featuresQuery.isFetching
    ) {
      return;
    }
    setLocalFeatureValues((current) => pruneFeatureValues(current, availableFeatures));
  }, [
    availableFeatures,
    availableFeaturesRaw,
    localFeatureValues,
    featuresQuery.isSuccess,
    featuresQuery.isFetching,
  ]);

  const localizedFeatureValues = useMemo(
    () =>
      normalizedProvider === "omp"
        ? applyWorkflowLocale(
            featureValues,
            (i18n.resolvedLanguage ?? i18n.language) as SupportedLocale,
          )
        : featureValues,
    [featureValues, i18n.language, i18n.resolvedLanguage, normalizedProvider],
  );
  const effectiveFeatureValues = resolveEffectiveDraftFeatureValues(
    normalizedProvider,
    localizedFeatureValues,
  );
  const setFeatureValue = useCallback(
    (featureId: string, value: unknown) => {
      if (
        ((featureId === WORKFLOW_MODE_FEATURE_ID && value === "team") ||
          featureId === TEAM_SETUP_FEATURE_ID) &&
        !supportsTeam
      ) {
        return;
      }
      if (
        featureId === "fast_mode" &&
        (!isConnected ||
          !featuresQuery.isSuccess ||
          featuresQuery.isFetching ||
          !features.some((feature) => feature.id === "fast_mode"))
      )
        return;
      setLocalFeatureValues((current) => {
        if (featureId === TEAM_SETUP_FEATURE_ID && current[WORKFLOW_MODE_FEATURE_ID] !== "team") {
          return current;
        }
        if (Object.is(current[featureId], value)) return current;
        return retainDraftTeamValues(
          { ...current, [featureId]: value },
          supportsTeam || teamMetadataPending,
        );
      });
      if (
        input.persistPreferences === false ||
        !provider ||
        normalizedProvider === "antigravity" ||
        !shouldPersistAgentFeatureValue(featureId)
      ) {
        return;
      }
      void updatePreferences((current) =>
        mergeProviderPreferences({
          preferences: current,
          provider,
          updates: {
            featureValues: {
              [featureId]: value,
            },
          },
        }),
      ).catch((error) => {
        console.warn("[useDraftAgentFeatures] persist feature preference failed", error);
      });
    },
    [
      normalizedProvider,
      provider,
      updatePreferences,
      input.persistPreferences,
      supportsTeam,
      teamMetadataPending,
      features,
      isConnected,
      featuresQuery.isFetching,
      featuresQuery.isSuccess,
    ],
  );
  const refetchMetadata = featuresQuery.refetch;
  const ensureMetadata = useCallback(() => {
    if (
      isConnected &&
      draftConfig &&
      !featuresQuery.isFetching &&
      (featuresQuery.isStale || featuresQuery.isError)
    ) {
      void refetchMetadata();
    }
  }, [
    draftConfig,
    featuresQuery.isError,
    featuresQuery.isFetching,
    featuresQuery.isStale,
    isConnected,
    refetchMetadata,
  ]);
  const metadataStatus = useMemo<DraftAgentFeaturesResult["metadataStatus"]>(() => {
    if (!isConnected) return "error";
    if (featuresQuery.isFetching || featuresQuery.isPending) return "loading";
    if (featuresQuery.isError) return "error";
    return "ready";
  }, [isConnected, featuresQuery.isFetching, featuresQuery.isPending, featuresQuery.isError]);

  return {
    features,
    featureValues: effectiveFeatureValues,
    isLoading: featuresQuery.isLoading,
    metadataStatus,
    ensureMetadata,
    setFeatureValue,
  };
}

function resolveEffectiveDraftFeatureValues(
  normalizedProvider: string | null,
  localizedFeatureValues: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (Object.keys(localizedFeatureValues).length === 0) return undefined;
  if (normalizedProvider !== "antigravity") return localizedFeatureValues;
  const next: Record<string, unknown> = {};
  if (localizedFeatureValues[WORKFLOW_MODE_FEATURE_ID] === "team") {
    next[WORKFLOW_MODE_FEATURE_ID] = "team";
    if (Object.hasOwn(localizedFeatureValues, TEAM_SETUP_FEATURE_ID)) {
      next[TEAM_SETUP_FEATURE_ID] = localizedFeatureValues[TEAM_SETUP_FEATURE_ID];
    }
  }
  const agyModel = localizedFeatureValues.model;
  if (typeof agyModel === "string" && agyModel.trim().length > 0) {
    next.model = agyModel;
  }
  const agyThinking = localizedFeatureValues.thinking;
  if (typeof agyThinking === "string" && agyThinking.trim().length > 0) {
    next.thinking = agyThinking;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}
