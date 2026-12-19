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
import { FAST_MODE_FEATURE_ID } from "@/agent-controls/policy";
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
  resolveWorkflowFeatures,
  WORKFLOW_MODE_FEATURE_ID,
} from "./feature-preferences";
import type { SupportedLocale } from "@/i18n/locales";
import { useProvidersSnapshot } from "./use-providers-snapshot";
import {
  findModelByReference,
  getModelDraftFeatures,
  getOmpModelDraftFeatures,
} from "@/provider-selection/model-catalog";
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
    const workflowMode =
      input.initialWorkflowMode ??
      (initialFeatureValues?.[WORKFLOW_MODE_FEATURE_ID] === "goal" ? "standard" : undefined);
    return workflowMode ? { ...inherited, [WORKFLOW_MODE_FEATURE_ID]: workflowMode } : inherited;
  });
  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const hostSupportsTeam = useHostFeature(serverId, "ompTeamWorkflow");
  const hostSupportsDraftFeatureScopes = useHostFeature(serverId, "draftFeatureScopes");
  const allowTeam = input.allowTeam !== false;
  const { preferences, updatePreferences } = useFormPreferences();
  const normalizedCwd = cwd?.trim() || "";
  const normalizedProvider = provider ?? null;
  const isOmp = normalizedProvider === "omp";
  const previousProviderRef = useRef<AgentProvider | null>(normalizedProvider);
  const persistedFeatureValues = useMemo(
    () => (provider ? (preferences.providerPreferences?.[provider]?.featureValues ?? {}) : {}),
    [preferences.providerPreferences, provider],
  );
  const account =
    localFeatureValues.oauth_account_credential ??
    persistedFeatureValues.oauth_account_credential ??
    "automatic";

  // Subscribe to the form's existing catalog without initiating a refresh.
  const { entries: providerEntries } = useProvidersSnapshot(serverId ?? null, { enabled: false });
  const providerEntry = providerEntries?.find((entry) => entry.provider === provider);
  const selectedModel = useMemo(
    () => (modelId ? findModelByReference(providerEntry?.models ?? null, modelId) : null),
    [modelId, providerEntry?.models],
  );
  const catalogFeatures = useMemo(
    () => (isOmp ? getOmpModelDraftFeatures(selectedModel) : getModelDraftFeatures(selectedModel)),
    [isOmp, selectedModel],
  );
  const ompBaseModel = isOmp ? (selectedModel?.id ?? modelId?.trim() ?? null) : null;
  // For a canonical OMP catalog model, the base response varies by upstream
  // provider (OAuth accounts), not by model within that provider.
  const ompModelSeparator = selectedModel?.id.indexOf("/") ?? -1;
  const ompBaseModelKey =
    ompBaseModel && ompModelSeparator > 0
      ? ["provider", ompBaseModel.slice(0, ompModelSeparator)]
      : ["model", ompBaseModel];
  const isTeamCapableProvider = isOmp || normalizedProvider === "antigravity";
  const baseDraftConfig = useMemo<Pick<
    DraftFeatureConfig,
    "provider" | "cwd" | "model"
  > | null>(() => {
    if (!normalizedProvider || !normalizedCwd) return null;
    return {
      provider: normalizedProvider,
      cwd: normalizedCwd,
      ...(ompBaseModel ? { model: ompBaseModel } : {}),
    };
  }, [normalizedCwd, normalizedProvider, ompBaseModel]);
  const draftConfig = useMemo<DraftFeatureConfig | null>(() => {
    if (isOmp || !normalizedProvider || !normalizedCwd) {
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
  }, [account, isOmp, modeId, modelId, normalizedCwd, normalizedProvider, thinkingOptionId]);

  const modelCapabilities = useMemo(
    () =>
      isOmp
        ? null
        : JSON.stringify([
            selectedModel?.metadata?.provider,
            selectedModel?.metadata?.modelId,
            selectedModel?.metadata?.serviceTiers,
            catalogFeatures?.map((feature) => [
              feature.id,
              feature.type,
              ...(feature.type === "select" ? [feature.options.map((option) => option.id)] : []),
            ]),
          ]),
    [catalogFeatures, isOmp, selectedModel],
  );

  const useScopedDraftFeatures = hostSupportsDraftFeatureScopes;
  const needsModelProbe =
    !isOmp && !(useScopedDraftFeatures && normalizedProvider === "antigravity");
  const baseFeaturesQuery = useQuery({
    queryKey: [
      ...providerFeaturesQueryRoot(serverId ?? null, normalizedProvider ?? undefined),
      "base",
      normalizedCwd || null,
      allowTeam,
      hostSupportsTeam,
      // OAuth mutations publish a new snapshot even when model declarations
      // did not change. Refresh only the base request when that happens.
      ...(isOmp ? [ompBaseModelKey, providerEntry?.fetchedAt ?? null] : []),
    ],
    enabled: Boolean(
      useScopedDraftFeatures && serverId && client && isConnected && baseDraftConfig,
    ),
    staleTime: PROVIDER_FEATURES_STALE_TIME_MS,
    gcTime: PROVIDER_FEATURES_GC_TIME_MS,
    refetchOnMount: true,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!client || !baseDraftConfig) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.listProviderFeatures(baseDraftConfig, {
        scope: "base",
        allowTeam,
      });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.features ?? [];
    },
  });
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
    enabled: Boolean(needsModelProbe && serverId && client && isConnected && draftConfig),
    staleTime: PROVIDER_FEATURES_STALE_TIME_MS,
    gcTime: PROVIDER_FEATURES_GC_TIME_MS,
    refetchOnMount: true,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!client || !draftConfig) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await (allowTeam
        ? client.listProviderFeatures(draftConfig)
        : client.listProviderFeatures(draftConfig, { allowTeam: false }));
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.features ?? [];
    },
  });
  const hostCanTeam = allowTeam && isTeamCapableProvider && hostSupportsTeam;
  const baseResponse = useScopedDraftFeatures ? baseFeaturesQuery.data : undefined;
  const modelResponse = needsModelProbe ? featuresQuery.data : undefined;
  const mergedResponse = useMemo(
    () => mergeDraftFeatures(baseResponse, modelResponse),
    [baseResponse, modelResponse],
  );
  const availableFeaturesRaw = useMemo(() => {
    if (isOmp) {
      const base = baseResponse?.filter((feature) => feature.id !== FAST_MODE_FEATURE_ID);
      const catalog = catalogFeatures?.filter(
        (feature) => feature.id === FAST_MODE_FEATURE_ID || feature.id === WORKFLOW_MODE_FEATURE_ID,
      );
      return resolveWorkflowFeatures(
        mergeDraftFeatures(base, catalog),
        normalizedProvider,
        hostCanTeam && base?.some(hasTeamWorkflowOption),
      );
    }
    return resolveWorkflowFeatures(
      mergedResponse ?? catalogFeatures,
      normalizedProvider,
      hostCanTeam && mergedResponse !== undefined,
    );
  }, [baseResponse, catalogFeatures, hostCanTeam, isOmp, mergedResponse, normalizedProvider]);
  const availableFeatures = useMemo(() => availableFeaturesRaw ?? [], [availableFeaturesRaw]);
  const supportsTeam = availableFeatures.some(hasTeamWorkflowOption);
  const teamMetadataConfirmed = baseResponse !== undefined || modelResponse !== undefined;
  const teamMetadataLoading =
    (useScopedDraftFeatures && (baseFeaturesQuery.isPending || baseFeaturesQuery.isFetching)) ||
    (needsModelProbe && (featuresQuery.isPending || featuresQuery.isFetching));
  const teamMetadataPending =
    hostCanTeam &&
    !teamMetadataConfirmed &&
    (teamMetadataLoading || (isOmp && useScopedDraftFeatures && baseFeaturesQuery.isError));
  const featureValues = useMemo(() => {
    const resolved =
      availableFeaturesRaw === undefined
        ? retainDraftTeamValues({ ...persistedFeatureValues, ...localFeatureValues }, false)
        : resolveFeatureValues({
            features: availableFeatures,
            persistedFeatureValues,
            localFeatureValues,
          });
    if (isOmp && resolved[WORKFLOW_MODE_FEATURE_ID] === "enhanced") {
      return { ...resolved, [WORKFLOW_MODE_FEATURE_ID]: "standard" };
    }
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
    isOmp,
    localFeatureValues,
    persistedFeatureValues,
    teamMetadataPending,
  ]);

  const activeFullQuery = needsModelProbe ? featuresQuery : baseFeaturesQuery;
  const modelSpeedReady =
    isOmp || (isConnected && activeFullQuery.isSuccess && !activeFullQuery.isFetching);
  const features = useMemo(() => {
    const applied = applyFeatureValues(availableFeatures, featureValues);
    return modelSpeedReady
      ? applied
      : applied.filter((feature) => feature.id !== FAST_MODE_FEATURE_ID);
  }, [availableFeatures, featureValues, modelSpeedReady]);

  const selectedNonCodexLead =
    normalizedProvider !== null &&
    (!isOmp || (Boolean(ompBaseModel) && !isTeamCodexModel("omp", ompBaseModel)));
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
      !useScopedDraftFeatures ||
      baseResponse === undefined ||
      !baseFeaturesQuery.isSuccess ||
      baseFeaturesQuery.isFetching
    ) {
      return;
    }
    setLocalFeatureValues((current) => retainDraftTeamValues(current, supportsTeam));
  }, [
    baseFeaturesQuery.isFetching,
    baseFeaturesQuery.isSuccess,
    baseResponse,
    localFeatureValues,
    supportsTeam,
    useScopedDraftFeatures,
  ]);

  useEffect(() => {
    if (
      availableFeaturesRaw === undefined ||
      !activeFullQuery.isSuccess ||
      activeFullQuery.isFetching
    ) {
      return;
    }
    setLocalFeatureValues((current) => pruneFeatureValues(current, availableFeatures));
  }, [
    availableFeatures,
    availableFeaturesRaw,
    localFeatureValues,
    activeFullQuery.isSuccess,
    activeFullQuery.isFetching,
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
      if (featureId === WORKFLOW_MODE_FEATURE_ID && value === "goal") return;
      if (
        ((featureId === WORKFLOW_MODE_FEATURE_ID && value === "team") ||
          featureId === TEAM_SETUP_FEATURE_ID) &&
        !supportsTeam
      ) {
        return;
      }
      if (
        featureId === FAST_MODE_FEATURE_ID &&
        (!modelSpeedReady || !features.some((feature) => feature.id === FAST_MODE_FEATURE_ID))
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
      provider,
      updatePreferences,
      input.persistPreferences,
      supportsTeam,
      teamMetadataPending,
      features,
      modelSpeedReady,
    ],
  );
  const refetchBaseMetadata = baseFeaturesQuery.refetch;
  const refetchMetadata = featuresQuery.refetch;
  const ensureMetadata = useCallback(() => {
    if (!isConnected) return;
    if (
      useScopedDraftFeatures &&
      baseDraftConfig &&
      !baseFeaturesQuery.isFetching &&
      (baseFeaturesQuery.isStale || baseFeaturesQuery.isError)
    ) {
      void refetchBaseMetadata();
    }
    if (
      needsModelProbe &&
      draftConfig &&
      !featuresQuery.isFetching &&
      (featuresQuery.isStale || featuresQuery.isError)
    ) {
      void refetchMetadata();
    }
  }, [
    baseDraftConfig,
    baseFeaturesQuery.isError,
    baseFeaturesQuery.isFetching,
    baseFeaturesQuery.isStale,
    draftConfig,
    featuresQuery.isError,
    featuresQuery.isFetching,
    featuresQuery.isStale,
    isConnected,
    needsModelProbe,
    refetchBaseMetadata,
    refetchMetadata,
    useScopedDraftFeatures,
  ]);
  const metadataStatus = useMemo<DraftAgentFeaturesResult["metadataStatus"]>(() => {
    // This status is used by the model settings UI for Speed. OMP's
    // background workflow/account lookup cannot make catalog Speed unready.
    if (isOmp) return selectedModel ? "ready" : "error";
    if (!isConnected) return "error";
    if (activeFullQuery.isFetching || activeFullQuery.isPending) return "loading";
    if (activeFullQuery.isError) return "error";
    return "ready";
  }, [
    isOmp,
    selectedModel,
    isConnected,
    activeFullQuery.isFetching,
    activeFullQuery.isPending,
    activeFullQuery.isError,
  ]);

  return {
    features,
    featureValues: effectiveFeatureValues,
    isLoading: activeFullQuery.isLoading,
    metadataStatus,
    ensureMetadata,
    setFeatureValue,
  };
}

function mergeDraftFeatures(
  baseFeatures: AgentFeature[] | undefined,
  modelFeatures: AgentFeature[] | undefined,
): AgentFeature[] | undefined {
  if (baseFeatures === undefined && modelFeatures === undefined) return undefined;
  if (baseFeatures === undefined) return modelFeatures;
  if (modelFeatures === undefined) return baseFeatures;
  const merged = [...baseFeatures];
  const indexById = new Map(merged.map((feature, index) => [feature.id, index]));
  for (const feature of modelFeatures) {
    if (feature.id === WORKFLOW_MODE_FEATURE_ID && indexById.has(feature.id)) {
      continue;
    }
    const existingIndex = indexById.get(feature.id);
    if (existingIndex === undefined) {
      indexById.set(feature.id, merged.length);
      merged.push(feature);
    } else {
      merged[existingIndex] = feature;
    }
  }
  return merged;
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
  return Object.keys(next).length > 0 ? next : undefined;
}
