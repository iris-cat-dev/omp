import type { TeamWorkerProvider } from "@omp-desktop/protocol/agent-team";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { resolveOmpModelProviderNamespace } from "@/provider-selection/omp-model-provider";
import type { TeamSetupSource } from "@/team/team-setup-form";

export interface TeamQuotaTarget {
  providerId: string;
  displayName?: string;
  accountCredentialIds?: readonly number[];
  includeAutomaticAccount?: boolean;
}

function applyProviderLabels(
  targets: ReadonlyMap<string, TeamQuotaTarget>,
  providers: readonly ProviderSelectorProvider[],
) {
  for (const provider of providers) {
    if (provider.id === "antigravity") {
      const target = targets.get(provider.id);
      if (target) target.displayName = provider.label;
    } else if (provider.id === "omp" && provider.modelSelection.kind === "models") {
      for (const row of provider.modelSelection.rows) {
        if (!row.providerName) continue;
        const target = targets.get(resolveOmpModelProviderNamespace(row.modelId));
        if (target) target.displayName ??= row.providerName;
      }
    }
  }
}

export function resolveTeamQuotaTargets(source: TeamSetupSource): TeamQuotaTarget[] {
  const { leadProvider = "omp", leadModelId, quotaProviders = [] } = source;
  const view = "view" in source ? source.view : null;
  const setup = "setup" in source ? source.setup : view?.setup;
  const targets = new Map<
    string,
    Omit<TeamQuotaTarget, "accountCredentialIds"> & { accountCredentialIds?: number[] }
  >();

  function add(provider: TeamWorkerProvider, modelId?: string | null, accountId?: string) {
    let providerId: string | null = null;
    if (provider === "antigravity") providerId = provider;
    else if (modelId) providerId = resolveOmpModelProviderNamespace(modelId);
    if (!providerId || providerId === "omp") return;
    let target = targets.get(providerId);
    if (!target) {
      target = { providerId };
      targets.set(providerId, target);
    }
    if (providerId !== "openai-codex") return;
    if (accountId === undefined) {
      target.includeAutomaticAccount = true;
    } else {
      const id = Number(accountId);
      const ids = (target.accountCredentialIds ??= []);
      if (!ids.includes(id)) ids.push(id);
    }
  }

  add(leadProvider, leadModelId, setup?.leadAccountId);
  if (setup) {
    add(setup.reviewerProvider ?? "omp", setup.reviewerModelId, setup.reviewerAccountId);
    for (const profile of setup.workers) {
      if (profile.provider === "antigravity" || profile.modelId !== null) {
        add(profile.provider ?? "omp", profile.modelId, profile.accountId);
      } else if (profile.provider === undefined || leadProvider === "omp") {
        // An implicit profile inherits the lead engine. Explicit OMP can inherit a
        // known OMP model, but neither kind of inheritance carries the lead's pin.
        add(leadProvider, leadModelId);
      }
    }
  }
  for (const worker of view?.cycle?.workers ?? []) {
    // Dispatch has already resolved scored and inherited models. The cycle can
    // retain assignments no longer represented by the current setup.
    add(worker.provider ?? "omp", worker.modelId, worker.accountId);
  }

  // Already loaded model rows provide display labels, not additional targets.
  applyProviderLabels(targets, quotaProviders);
  return [...targets.values()];
}
