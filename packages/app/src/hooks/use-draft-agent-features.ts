import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type {
  AgentFeature,
  AgentModelDefinition,
  AgentProvider,
  AgentSessionConfig,
} from "@omp-desktop/protocol/agent-types";
import {
  isTeamCodexModel,
  TEAM_SETUP_FEATURE_ID,
  TeamSetupSchema,
  teamWorkerSpeedOptions,
} from "@omp-desktop/protocol/agent-team";
import { FAST_MODE_FEATURE_ID } from "@/agent-controls/policy";
import { compatibleWorkerSpeeds, supportsWorkerSpeed } from "@/team/worker-speed";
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
  retainDraftSetupValues,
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

export type DraftTeamCapabilityNotice =
  | { status: "checking" }
  | { status: "error"; reason: string; retry?: () => void };

export interface DraftAgentFeaturesResult {
  features: AgentFeature[];
  featureValues: Record<string, unknown> | undefined;
  isLoading: boolean;
  metadataStatus: "loading" | "error" | "ready";
  teamCapabilityNotice?: DraftTeamCapabilityNotice;
  ensureMetadata: () => void;
  setFeatureValue: (featureId: string, value: unknown) => void;
}

class DraftFeatureResponseError extends Error {}

function retryDraftTeamFeatures(failureCount: number, error: Error): boolean {
  // Retry a transport failure once, not a rejection such as an invalid working directory.
  return failureCount === 0 && !(error instanceof DraftFeatureResponseError);
}

interface DraftAgentFeatureInput {
  draftKey?: string;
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
}

function useLocalDraftFeatures(input: DraftAgentFeatureInput) {
  const { initialFeatureValues } = input;
  const [localFeatureValues, setLocalFeatureValues] = useState<Record<string, unknown>>(() => {
    const inherited = sanitizePersistentAgentFeatureValues(initialFeatureValues ?? {});
    const workflowMode =
      input.initialWorkflowMode ??
      (initialFeatureValues?.[WORKFLOW_MODE_FEATURE_ID] === "goal" ? "standard" : undefined);
    return workflowMode ? { ...inherited, [WORKFLOW_MODE_FEATURE_ID]: workflowMode } : inherited;
  });
  // The workspace setup dialog stays mounted when its target changes. A Goal
  // (including any verification command) belongs only to the originating draft.
  const [ownerKey, setOwnerKey] = useState(input.draftKey);
  if (ownerKey !== input.draftKey) {
    setOwnerKey(input.draftKey);
    if (localFeatureValues[WORKFLOW_MODE_FEATURE_ID] === "goal") {
      setLocalFeatureValues(retainDraftSetupValues(localFeatureValues, true, false));
    }
  }
  return [localFeatureValues, setLocalFeatureValues] as const;
}

export function useDraftAgentFeatures(input: DraftAgentFeatureInput): DraftAgentFeaturesResult {
  const { t, i18n } = useTranslation();
  const { serverId, provider, modelId } = input;
  const [localFeatureValues, setLocalFeatureValues] = useLocalDraftFeatures(input);
  const { preferences, updatePreferences } = useFormPreferences();
  const isOmp = provider === "omp";
  const previousProviderRef = useRef<AgentProvider | null>(provider);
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
  const codexAccountModel = isTeamCodexModel("omp", ompBaseModel) ? ompBaseModel : null;
  const {
    client,
    isConnected,
    hostCanTeam,
    baseResponse,
    accountResponse,
    modelResponse,
    baseFeaturesQuery,
    activeFullQuery,
    accountMetadataPending,
    teamMetadataPending,
    ensureMetadata,
    isLoading,
  } = useDraftFeatureQueries(input, {
    account,
    catalogFeatures,
    selectedModel,
    codexAccountModel,
    catalogFetchedAt: providerEntry?.fetchedAt,
  });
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
        mergeDraftFeatures(mergeDraftFeatures(base, catalog), accountResponse),
        provider,
        hostCanTeam && base?.some(hasTeamWorkflowOption),
      );
    }
    return resolveWorkflowFeatures(
      mergedResponse ?? catalogFeatures,
      provider,
      hostCanTeam && mergedResponse !== undefined,
    );
  }, [
    accountResponse,
    baseResponse,
    catalogFeatures,
    hostCanTeam,
    isOmp,
    mergedResponse,
    provider,
  ]);
  const availableFeatures = useMemo(() => availableFeaturesRaw ?? [], [availableFeaturesRaw]);
  const supportsTeam = availableFeatures.some(hasTeamWorkflowOption);
  const refetchWorkflow = baseFeaturesQuery.refetch;
  const retryTeamMetadata = useCallback(() => {
    void refetchWorkflow({ cancelRefetch: false });
  }, [refetchWorkflow]);
  const teamError = activeFullQuery.isFetching ? null : activeFullQuery.error;
  const teamCapabilityNotice = useMemo<DraftTeamCapabilityNotice | undefined>(() => {
    if (!teamMetadataPending) return undefined;
    if (!isConnected) return { status: "error", reason: t("workspace.terminal.hostDisconnected") };
    if (teamError) return { status: "error", reason: teamError.message, retry: retryTeamMetadata };
    return { status: "checking" };
  }, [isConnected, retryTeamMetadata, t, teamError, teamMetadataPending]);
  const featureValues = useMemo(() => {
    const resolved =
      availableFeaturesRaw === undefined
        ? retainDraftSetupValues({ ...persistedFeatureValues, ...localFeatureValues }, false, isOmp)
        : resolveFeatureValues({
            features: availableFeatures,
            persistedFeatureValues,
            localFeatureValues,
          });
    if (isOmp && resolved[WORKFLOW_MODE_FEATURE_ID] === "enhanced") {
      return { ...resolved, [WORKFLOW_MODE_FEATURE_ID]: "standard" };
    }
    // A new host, engine, or workspace needs its own capability check.
    // Do not silently turn a configured Team draft into Standard while waiting.
    if (teamMetadataPending && localFeatureValues[WORKFLOW_MODE_FEATURE_ID] === "team") {
      return {
        ...resolved,
        [WORKFLOW_MODE_FEATURE_ID]: "team",
        ...(Object.hasOwn(localFeatureValues, TEAM_SETUP_FEATURE_ID)
          ? { [TEAM_SETUP_FEATURE_ID]: localFeatureValues[TEAM_SETUP_FEATURE_ID] }
          : {}),
      };
    }
    return isOmp ? resolved : retainDraftSetupValues(resolved, true, false);
  }, [
    availableFeatures,
    availableFeaturesRaw,
    isOmp,
    localFeatureValues,
    persistedFeatureValues,
    teamMetadataPending,
  ]);

  const modelSpeedReady =
    isOmp || (isConnected && activeFullQuery.isSuccess && !activeFullQuery.isFetching);
  const features = useMemo(() => {
    const applied = applyFeatureValues(availableFeatures, featureValues);
    return modelSpeedReady
      ? applied
      : applied.filter((feature) => feature.id !== FAST_MODE_FEATURE_ID);
  }, [availableFeatures, featureValues, modelSpeedReady]);

  const selectedNonCodexLead =
    provider !== null && (!isOmp || (Boolean(ompBaseModel) && !codexAccountModel));
  useEffect(() => {
    const previousProvider = previousProviderRef.current;
    previousProviderRef.current = provider;
    const changedProvider = previousProvider !== null && previousProvider !== provider;
    if (!changedProvider && !selectedNonCodexLead) return;
    setLocalFeatureValues((current) => {
      const next = changedProvider
        ? retainDraftWorkflowValues(
            current,
            provider === "omp" || provider === "antigravity",
            isOmp,
          )
        : current;
      if (!selectedNonCodexLead || !Object.hasOwn(next, TEAM_SETUP_FEATURE_ID)) return next;
      const setup = TeamSetupSchema.safeParse(next[TEAM_SETUP_FEATURE_ID]).data;
      if (!setup?.leadAccountId) return next;
      delete setup.leadAccountId;
      return { ...next, [TEAM_SETUP_FEATURE_ID]: setup };
    });
  }, [isOmp, provider, selectedNonCodexLead, setLocalFeatureValues]);

  useEffect(() => {
    if (
      baseResponse === undefined ||
      !baseFeaturesQuery.isSuccess ||
      baseFeaturesQuery.isFetching
    ) {
      return;
    }
    setLocalFeatureValues((current) => retainDraftSetupValues(current, supportsTeam, isOmp));
  }, [
    baseFeaturesQuery.isFetching,
    baseFeaturesQuery.isSuccess,
    baseResponse,
    isOmp,
    localFeatureValues,
    setLocalFeatureValues,
    supportsTeam,
  ]);

  useEffect(() => {
    if (
      availableFeaturesRaw === undefined ||
      !activeFullQuery.isSuccess ||
      activeFullQuery.isFetching ||
      accountMetadataPending
    ) {
      return;
    }
    setLocalFeatureValues((current) => pruneFeatureValues(current, availableFeatures));
  }, [
    accountMetadataPending,
    availableFeatures,
    availableFeaturesRaw,
    localFeatureValues,
    setLocalFeatureValues,
    activeFullQuery.isSuccess,
    activeFullQuery.isFetching,
  ]);

  const localizedFeatureValues = useMemo(
    () =>
      isOmp
        ? applyWorkflowLocale(
            featureValues,
            (i18n.resolvedLanguage ?? i18n.language) as SupportedLocale,
          )
        : featureValues,
    [featureValues, i18n.language, i18n.resolvedLanguage, isOmp],
  );
  // Drafts can change host or lead model without reopening the Team editor.
  const speedSupported = supportsWorkerSpeed(client);
  const effectiveFeatureValues = useMemo(() => {
    const values = resolveEffectiveDraftFeatureValues(provider, localizedFeatureValues);
    if (!values?.[TEAM_SETUP_FEATURE_ID]) return values;
    const setup = TeamSetupSchema.safeParse(values[TEAM_SETUP_FEATURE_ID]).data;
    if (!setup) return values;
    const omp = providerEntries?.find((entry) => entry.provider === "omp");
    const compatible = compatibleWorkerSpeeds(setup, (worker) => {
      if (!speedSupported || worker.provider === "antigravity") return [];
      if (worker.modelId === null && provider === "antigravity") return [];
      if (omp?.status !== "ready") return undefined;
      const model =
        worker.modelId === null
          ? selectedModel
          : omp.models?.find(({ id }) => id === worker.modelId);
      return model ? teamWorkerSpeedOptions("omp", model.metadata) : undefined;
    });
    return compatible === setup ? values : { ...values, [TEAM_SETUP_FEATURE_ID]: compatible };
  }, [localizedFeatureValues, provider, providerEntries, selectedModel, speedSupported]);
  const setFeatureValue = useCallback(
    (featureId: string, value: unknown) => {
      if (featureId === WORKFLOW_MODE_FEATURE_ID && value === "goal" && !isOmp) return;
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
        return retainDraftSetupValues(
          { ...current, [featureId]: value },
          supportsTeam || teamMetadataPending,
          isOmp,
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
      setLocalFeatureValues,
      input.persistPreferences,
      isOmp,
      supportsTeam,
      teamMetadataPending,
      features,
      modelSpeedReady,
    ],
  );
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
    isLoading,
    metadataStatus,
    teamCapabilityNotice,
    ensureMetadata,
    setFeatureValue,
  };
}

function useDraftFeatureQueryContext(input: DraftAgentFeatureInput) {
  const { serverId, provider, cwd } = input;
  const normalizedCwd = cwd?.trim() || "";
  const hostId = serverId ?? "";
  const client = useHostRuntimeClient(hostId);
  const isConnected = useHostRuntimeIsConnected(hostId);
  const hostSupportsTeam = useHostFeature(serverId, "ompTeamWorkflow");
  const useScopedDraftFeatures = useHostFeature(serverId, "draftFeatureScopes");
  const allowTeam = input.allowTeam !== false;
  const hostCanTeam =
    allowTeam && hostSupportsTeam && (provider === "omp" || provider === "antigravity");
  const baseDraftConfig = useMemo<Pick<DraftFeatureConfig, "provider" | "cwd"> | null>(() => {
    if (!provider || !normalizedCwd) return null;
    return { provider, cwd: normalizedCwd };
  }, [normalizedCwd, provider]);
  return {
    client,
    isConnected,
    hostSupportsTeam,
    useScopedDraftFeatures,
    allowTeam,
    hostCanTeam,
    baseDraftConfig,
    normalizedCwd,
    canQuery: Boolean(serverId && client && isConnected && baseDraftConfig),
    queryRoot: providerFeaturesQueryRoot(serverId ?? null, provider ?? undefined),
    usesBaseFeatures: useScopedDraftFeatures || hostCanTeam,
  };
}

function useDraftFeatureQueries(
  input: DraftAgentFeatureInput,
  options: {
    account: unknown;
    catalogFeatures: AgentFeature[] | undefined;
    selectedModel: AgentModelDefinition | null;
    codexAccountModel: string | null;
    catalogFetchedAt: string | undefined;
  },
) {
  const { t } = useTranslation();
  const { serverId, provider: normalizedProvider, modeId, modelId, thinkingOptionId } = input;
  const { account, catalogFeatures, selectedModel, codexAccountModel, catalogFetchedAt } = options;
  const {
    client,
    isConnected,
    hostSupportsTeam,
    useScopedDraftFeatures,
    allowTeam,
    hostCanTeam,
    baseDraftConfig,
    normalizedCwd,
    canQuery,
    queryRoot,
    usesBaseFeatures,
  } = useDraftFeatureQueryContext(input);
  const isOmp = normalizedProvider === "omp";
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

  const needsModelProbe = !isOmp && !(usesBaseFeatures && normalizedProvider === "antigravity");
  const baseFeaturesQuery = useQuery({
    // Team is a capability of the local engine, not the selected inference endpoint.
    queryKey: [
      ...queryRoot,
      "base",
      useScopedDraftFeatures,
      normalizedCwd,
      allowTeam,
      hostSupportsTeam,
    ],
    enabled: usesBaseFeatures && canQuery,
    staleTime: PROVIDER_FEATURES_STALE_TIME_MS,
    gcTime: PROVIDER_FEATURES_GC_TIME_MS,
    refetchOnMount: true,
    retry: hostCanTeam && retryDraftTeamFeatures,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!client || !baseDraftConfig) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.listProviderFeatures(baseDraftConfig, {
        ...(useScopedDraftFeatures ? { scope: "base" as const } : {}),
        allowTeam,
      });
      if (payload.error) {
        throw new DraftFeatureResponseError(payload.error);
      }
      return payload.features ?? [];
    },
  });
  const accountFeaturesQuery = useQuery({
    queryKey: [
      ...providerFeaturesQueryRoot(serverId ?? null, "omp"),
      "codex-accounts",
      normalizedCwd,
      catalogFetchedAt,
    ],
    enabled: useScopedDraftFeatures && canQuery && codexAccountModel !== null,
    staleTime: PROVIDER_FEATURES_STALE_TIME_MS,
    gcTime: PROVIDER_FEATURES_GC_TIME_MS,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!client || !baseDraftConfig || !codexAccountModel) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.listProviderFeatures(
        { ...baseDraftConfig, model: codexAccountModel },
        { scope: "base", allowTeam: false },
      );
      if (payload.error) throw new DraftFeatureResponseError(payload.error);
      return payload.features?.filter((feature) => feature.id === "oauth_account_credential") ?? [];
    },
  });
  const featuresQuery = useQuery({
    queryKey: [
      ...queryRoot,
      normalizedCwd,
      modeId,
      modelId,
      thinkingOptionId,
      account,
      modelCapabilities,
      hostSupportsTeam,
      allowTeam,
    ],
    enabled: needsModelProbe && canQuery,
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
        throw new DraftFeatureResponseError(payload.error);
      }
      return payload.features ?? [];
    },
  });
  const baseResponse = usesBaseFeatures ? baseFeaturesQuery.data : undefined;
  const accountResponse =
    useScopedDraftFeatures && codexAccountModel ? accountFeaturesQuery.data : undefined;
  const modelResponse = needsModelProbe ? featuresQuery.data : undefined;
  const refetchBase = staleFeatureRefetch(baseFeaturesQuery);
  const refetchAccounts = staleFeatureRefetch(accountFeaturesQuery);
  const refetchModel = staleFeatureRefetch(featuresQuery);
  const ensureMetadata = useCallback(() => {
    void refetchBase?.();
    void refetchAccounts?.();
    void refetchModel?.();
  }, [refetchAccounts, refetchBase, refetchModel]);
  const activeFullQuery = needsModelProbe ? featuresQuery : baseFeaturesQuery;
  return {
    client,
    isConnected,
    hostCanTeam,
    baseResponse,
    accountResponse,
    modelResponse,
    baseFeaturesQuery,
    activeFullQuery,
    accountMetadataPending:
      codexAccountModel !== null && useScopedDraftFeatures && !accountFeaturesQuery.isSuccess,
    teamMetadataPending: hostCanTeam && baseDraftConfig !== null && baseResponse === undefined,
    ensureMetadata,
    isLoading: activeFullQuery.isLoading || accountFeaturesQuery.isLoading,
  };
}

function staleFeatureRefetch(query: UseQueryResult<AgentFeature[]>) {
  return query.isEnabled && !query.isFetching && (query.isStale || query.isError)
    ? query.refetch
    : undefined;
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
