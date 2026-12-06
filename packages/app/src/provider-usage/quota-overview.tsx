import { useCallback } from "react";
import { RefreshCw, Wallet } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { UsageSectionHeading } from "@/components/usage-section-heading";
import { Button } from "@/components/ui/button";
import { useOmpProviderAccountQuota } from "@/hooks/use-omp-account-quota";
import { ProviderUsageCard } from "./card";
import { selectProviderUsages } from "./login-usage";
import { buildOmpAccountProviderUsage, createOmpAccountUsageCopy } from "./omp-account";
import type { TeamQuotaTarget } from "./team-targets";
import type { ProviderUsage } from "./types";
import { useProviderUsage } from "./use-provider-usage";

export const ANTIGRAVITY_QUOTA_TARGETS: readonly TeamQuotaTarget[] = [
  { providerId: "antigravity", displayName: "Antigravity CLI" },
];

interface QuotaSectionProps {
  serverId: string | undefined;
  target: TeamQuotaTarget;
}

export function ProviderQuotaOverview({
  serverId,
  targets,
}: {
  serverId: string | undefined;
  targets: readonly TeamQuotaTarget[];
}) {
  return targets.map((target) => {
    const { providerId } = target;
    return providerId === "openai-codex" || providerId === "anthropic" ? (
      <AccountQuotaSection
        key={providerId}
        serverId={serverId}
        target={target}
        providerId={providerId}
      />
    ) : (
      <RemoteQuotaSection key={providerId} serverId={serverId} target={target} />
    );
  });
}

function AccountQuotaSection({
  serverId,
  target,
  providerId,
}: QuotaSectionProps & { providerId: "anthropic" | "openai-codex" }) {
  const { t } = useTranslation();
  const quota = useOmpProviderAccountQuota(serverId, providerId);
  const accounts =
    providerId === "openai-codex" && !target.includeAutomaticAccount
      ? quota.accounts.filter((account) =>
          target.accountCredentialIds?.includes(account.credentialId),
        )
      : quota.accounts;
  const copy = createOmpAccountUsageCopy(providerId, t);
  const usages = buildOmpAccountProviderUsage({ ...quota, accounts }, copy);
  return (
    <QuotaSection
      name={copy.providerName}
      usages={usages}
      busy={quota.loading}
      error={quota.error}
      onRefresh={quota.loading || quota.updatedAt ? quota.refresh : undefined}
    />
  );
}

function RemoteQuotaSection({ serverId, target }: QuotaSectionProps) {
  const { providerId, displayName } = target;
  const { view, refresh, canFetch } = useProviderUsage(serverId, { providerId });
  const usages =
    view.kind === "ready" ? selectProviderUsages(view.payload.providers, providerId) : [];
  return (
    <QuotaSection
      name={usages[0]?.sourceLabel ?? displayName ?? usages[0]?.displayName ?? providerId}
      usages={usages}
      busy={view.kind === "loading" || (view.kind === "ready" && view.isRefreshing)}
      error={view.kind === "error" ? view.message : null}
      onRefresh={canFetch ? refresh : undefined}
    />
  );
}

function QuotaSection({
  name,
  usages,
  busy,
  error,
  onRefresh,
}: {
  name: string;
  usages: ProviderUsage[];
  busy: boolean;
  error: string | null;
  onRefresh?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const handleRefresh = useCallback(() => {
    void onRefresh?.().catch(() => undefined);
  }, [onRefresh]);
  return (
    <View style={styles.section}>
      <View style={styles.content}>
        {usages.length > 0 ? (
          usages.map((usage) => (
            <ProviderUsageCard key={usage.providerId} usage={usage} compact showAllWindows />
          ))
        ) : (
          <>
            <UsageSectionHeading icon={Wallet} title={name} />
            <Text style={styles.detail}>
              {error ?? t(busy ? "providerUsage.loading" : "providerUsage.empty")}
            </Text>
          </>
        )}
      </View>
      {onRefresh ? (
        <Button
          variant="ghost"
          size="xs"
          leftIcon={RefreshCw}
          accessibilityLabel={`${t("providerUsage.refresh")}: ${name}`}
          loading={busy}
          onPress={handleRefresh}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[1],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[2],
  },
  content: { flex: 1, minWidth: 0, gap: theme.spacing[2] },
  detail: {
    paddingStart: 36,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
