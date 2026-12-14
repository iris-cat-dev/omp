import { useMemo, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { getProviderIcon } from "@/components/provider-icons";
import { StatusBadge } from "@/components/ui/status-badge";
import type { Theme } from "@/styles/theme";
import { ProviderUsageBalanceBar } from "./balance-bar";
import { CompactAccount } from "./compact-account";
import { formatAgo, formatProviderUsageLabel } from "./format";
import type { ProviderUsage } from "./types";
import { ProviderUsageWindows } from "./windows";
import { OmpExtraUsageDetails } from "./extra-usage";
import { OmpClaudeQuotaNotices } from "@/components/omp-claude-quota-notices";
import { OmpCodexQuotaNotices } from "@/components/omp-codex-quota-notices";
import { isOmpQuotaStale } from "@/components/omp-provider-quota";
import { ProviderUsageUnsupportedNotice } from "./unsupported-notice";

interface ProviderUsageIconProps {
  iconKey: string;
  size: number;
  color?: string;
}

function ProviderUsageIcon({ iconKey, size, color = "" }: ProviderUsageIconProps) {
  const Icon = getProviderIcon(iconKey);
  return <Icon size={size} color={color} />;
}

const ThemedProviderUsageIcon = withUnistyles(ProviderUsageIcon);

const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function statusText(usage: ProviderUsage, t: TFunction): string | null {
  if (usage.status === "available") return null;
  if (usage.unsupportedReason) return t("providerUsage.openaiBalance.unsupported");
  return usage.status === "error"
    ? t("providerUsage.status.error")
    : t("providerUsage.status.unavailable");
}

function footerText(usage: ProviderUsage, t: TFunction, compact: boolean): string | null {
  const showUpdated =
    !(compact && usage.providerId === "antigravity") && !isOmpQuotaStale(usage.accountQuota);
  const updated = showUpdated ? formatAgo(usage.fetchedAt, t) : null;
  const source = usage.sourceLabel;
  const sourceInTitle =
    source && (usage.displayName === source || usage.displayName.startsWith(`${source} · `));
  const parts = [
    compact && sourceInTitle ? null : source,
    updated ? t("providerUsage.updated", { time: updated }) : null,
  ].filter((part): part is string => typeof part === "string" && part.length > 0);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function ProviderUsageCard({
  usage,
  compact = false,
  showAllWindows = false,
  showAccountLabel = true,
  children,
}: {
  usage: ProviderUsage;
  compact?: boolean;
  showAllWindows?: boolean;
  showAccountLabel?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const status = statusText(usage, t);
  const footer = footerText(usage, t, compact);
  const error = usage.unavailableReason
    ? t(`providerUsage.antigravity.${usage.unavailableReason}`)
    : usage.error;
  let notices: ReactNode = null;
  if (
    usage.accountQuota &&
    (!compact || usage.accountQuota.status !== "available" ||
      usage.accountQuota.queryError || usage.accountQuota.modelRateLimit)
  ) {
    notices =
      usage.providerId.split(":")[0] === "openai-codex" ? (
        <OmpCodexQuotaNotices quota={usage.accountQuota} />
      ) : (
        <OmpClaudeQuotaNotices quota={usage.accountQuota} />
      );
  }

  const dotStyle = useMemo(
    () => [
      styles.statusDot,
      usage.status === "available" && styles.statusDotAvailable,
      usage.status === "error" && styles.statusDotError,
    ],
    [usage.status],
  );
  const statusIndicator = status ? (
    <View style={styles.statusRow}>
      <View style={dotStyle} />
      <Text style={styles.statusLabel}>{status}</Text>
    </View>
  ) : null;

  const alerts = (
    <>
      {notices}
      <ProviderUsageUnsupportedNotice usage={usage} />
      {!usage.accountQuota && error ? (
        <Text testID="provider-usage-error" style={styles.error} numberOfLines={compact ? undefined : 3}>
          {error}
        </Text>
      ) : null}
    </>
  );
  if (compact) {
    return (
      <CompactAccount
        usage={usage}
        showAllWindows={showAllWindows}
        showAccountLabel={showAccountLabel}
        footer={footer}
        notices={<>{statusIndicator}{alerts}</>}
      >
        {children}
      </CompactAccount>
    );
  }
  const balances = usage.balances ?? [];
  const details = usage.details ?? [];
  const stale = isOmpQuotaStale(usage.accountQuota);
  return (
    <View style={styles.containerPadded}>
      <View style={styles.header}>
        <ThemedProviderUsageIcon
          iconKey={usage.providerId.split(":")[0] ?? usage.providerId}
          size={14}
          uniProps={mutedIconColor}
        />
        <Text style={styles.name} numberOfLines={1}>
          {usage.displayName}
        </Text>
        {usage.planLabel ? <StatusBadge label={usage.planLabel} variant="muted" /> : null}
        <View style={styles.headerSpacer} />
        {statusIndicator}
      </View>
      {alerts}

      {usage.windows.length > 0 || balances.length > 0 ? (
        <View testID="provider-usage-metrics" style={styles.bars}>
          <ProviderUsageWindows
            windows={usage.windows}
            stale={stale}
            resetDisplay={usage.providerId === "antigravity" ? "countdown" : undefined}
          />
          {balances.map((balance) => (
            <ProviderUsageBalanceBar key={balance.id} balance={balance} />
          ))}
        </View>
      ) : null}
      {usage.extraUsage ? <OmpExtraUsageDetails extraUsage={usage.extraUsage} /> : null}

      {details.length > 0 ? (
        <View style={styles.details}>
          {details.map((detail) => {
            const label = formatProviderUsageLabel(detail.id, detail.label, t);
            return (
              <View key={detail.id} style={styles.detailRow}>
                <Text style={styles.detailLabel} numberOfLines={1}>
                  {label}
                </Text>
                <Text style={styles.detailValue} numberOfLines={1}>
                  {detail.value}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}

      {footer ? (
        <Text style={styles.footer} numberOfLines={1}>
          {footer}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  containerPadded: {
    gap: theme.spacing[4],
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  name: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  headerSpacer: {
    flex: 1,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.foregroundMuted,
  },
  statusDotAvailable: {
    backgroundColor: theme.colors.statusSuccess,
  },
  statusDotError: {
    backgroundColor: theme.colors.statusDanger,
  },
  statusLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  bars: {
    gap: theme.spacing[3],
  },
  details: {
    gap: theme.spacing[1],
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  detailLabel: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  detailValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
  footer: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
