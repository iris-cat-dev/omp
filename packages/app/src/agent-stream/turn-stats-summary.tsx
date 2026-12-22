import type { PluginTurnMetricProps } from "@omp-desktop/plugin";
import { ChevronDown, Clock } from "lucide-react-native";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AnchoredSurface, MenuOverlay } from "@/components/ui/menu/menu-overlay";
import { isWeb } from "@/constants/platform";
import { useHoverSafeZone } from "@/hooks/use-hover-safe-zone";
import { TurnMetricContributions, useTurnMetricContributions } from "@/plugins/turn-metrics";
import type { RegisteredPluginContribution } from "@/plugins/registry";
import type { Theme } from "@/styles/theme";
import { isMousePointerEvent } from "@/utils/device-input";
import { formatDuration } from "@/utils/time";
import { getCompletedTurnOutputRate, TurnOutputSpeedValue } from "./turn-output-speed";
import { deriveTurnTokenStats } from "./turn-token-stats";

const ThemedClock = withUnistyles(Clock);
const ThemedChevron = withUnistyles(ChevronDown);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const PREVIEW_CLOSE_DELAY_MS = 150;

function formatElapsed(ms: number, locale: string, unitDisplay: "narrow" | "long"): string {
  // Use the short h/m/s notation on Chinese footers; the panel spells out the localized units.
  const unitLocale = unitDisplay === "narrow" && locale.startsWith("zh") ? "en" : locale;
  if (ms > 0 && ms < 1000) {
    const milliseconds = new Intl.NumberFormat(unitLocale, {
      style: "unit",
      unit: "millisecond",
      unitDisplay,
    }).format(Math.max(1, Math.floor(ms)));
    return ms < 1 ? `<${milliseconds}` : milliseconds;
  }
  return formatDuration(ms, (value, unit) =>
    new Intl.NumberFormat(unitLocale, { style: "unit", unit, unitDisplay }).format(value),
  );
}

interface TurnStatsSummaryProps {
  durationMs?: number;
  completedAt?: Date;
  tokenTotalLabel?: string | null;
  metricProps?: PluginTurnMetricProps;
  compact?: boolean;
}

type StatsVisibility = "closed" | "preview" | "pinned";

function formatSummaryLabel(
  elapsed: string | null,
  tokens: string | null,
  title: string,
  compact: boolean,
): string {
  if (!elapsed) return tokens ?? title;
  return !compact && tokens ? `${elapsed} · ${tokens}` : elapsed;
}

export const TurnStatsSummary = memo(function TurnStatsSummary({
  durationMs,
  completedAt,
  tokenTotalLabel,
  metricProps,
  compact = false,
}: TurnStatsSummaryProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const elapsed = useMemo(
    () =>
      durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0
        ? formatElapsed(durationMs, locale, "narrow")
        : null,
    [durationMs, locale],
  );
  const completed = completedAt && Number.isFinite(completedAt.getTime()) ? completedAt : undefined;
  const { metrics, overridesOutputSpeed } = useTurnMetricContributions(metricProps?.hostId);
  const outputRate =
    metricProps && !overridesOutputSpeed ? getCompletedTurnOutputRate(metricProps) : null;
  const title = t("agentStream.turnMetadata.statistics", { defaultValue: "Turn statistics" });
  const tokens = tokenTotalLabel
    ? `${tokenTotalLabel} ${t("agentStream.turnMetadata.tokens")}`
    : null;
  const label = formatSummaryLabel(elapsed, tokens, title, compact);

  const [visibility, setVisibility] = useState<StatsVisibility>("closed");
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<View>(null);
  const panelRef = useRef<View>(null);
  const panelId = useId();
  const preview = visibility === "preview";
  const pinned = visibility === "pinned";
  const open = visibility !== "closed";

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current === null) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const close = useCallback(() => {
    clearCloseTimer();
    setVisibility("closed");
  }, [clearCloseTimer]);

  const schedulePreviewClose = useCallback(() => {
    if (!preview || closeTimer.current !== null) return;
    closeTimer.current = setTimeout(close, PREVIEW_CLOSE_DELAY_MS);
  }, [close, preview]);

  useHoverSafeZone({
    enabled: preview,
    triggerRef,
    contentRef: panelRef,
    onEnterSafeZone: clearCloseTimer,
    onLeaveSafeZone: schedulePreviewClose,
  });

  useEffect(() => {
    if (!preview || !isWeb) return;
    function dismissOutside(event: PointerEvent) {
      const target = event.target as Node | null;
      if (
        (triggerRef.current as unknown as HTMLElement | null)?.contains(target) ||
        (panelRef.current as unknown as HTMLElement | null)?.contains(target)
      ) {
        return;
      }
      close();
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [close, preview]);

  useEffect(() => {
    if (metricProps?.visible === false) close();
  }, [close, metricProps?.visible]);

  useEffect(() => {
    if (!pinned || !isWeb) return;
    const frame = requestAnimationFrame(() => {
      (panelRef.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [pinned]);

  const handlePointerEnter = useCallback(
    (event: unknown) => {
      if (!isWeb || !isMousePointerEvent(event)) return;
      clearCloseTimer();
      setVisibility((current) => (current === "closed" ? "preview" : current));
    },
    [clearCloseTimer],
  );
  const handlePointerLeave = useCallback(
    (event: unknown) => {
      if (isMousePointerEvent(event)) schedulePreviewClose();
    },
    [schedulePreviewClose],
  );
  const handlePress = useCallback(() => {
    clearCloseTimer();
    setVisibility((current) => (current === "pinned" ? "closed" : "pinned"));
  }, [clearCloseTimer]);
  const triggerStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [styles.trigger, (pressed || open) && styles.highlight],
    [open],
  );
  const triggerAccessibility = useMemo(
    () => ({
      accessibilityState: { expanded: pinned },
      ...(isWeb
        ? { "aria-haspopup": "dialog", "aria-controls": pinned ? panelId : undefined }
        : null),
    }),
    [pinned, panelId],
  );

  if (!elapsed && !tokens && !completed && outputRate === null && metrics.length === 0) return null;

  return (
    <>
      <View
        style={styles.triggerFrame}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
      >
        <Pressable
          ref={triggerRef}
          accessibilityRole="button"
          accessibilityLabel={label === title ? title : `${title}: ${label}`}
          {...triggerAccessibility}
          onPress={handlePress}
          style={triggerStyle}
          testID="turn-stats-summary"
        >
          <ThemedClock size={13} uniProps={mutedIcon} aria-hidden />
          <Text style={styles.triggerLabel} numberOfLines={1}>
            {label}
          </Text>
          <View style={open ? styles.chevronUp : undefined}>
            <ThemedChevron size={12} uniProps={mutedIcon} aria-hidden />
          </View>
        </Pressable>
      </View>
      {open ? (
        <MenuOverlay visible onClose={close} restoreFocusRef={triggerRef} passThrough={preview}>
          <TurnStatsPanel
            title={title}
            pinned={pinned}
            panelId={panelId}
            panelRef={panelRef}
            triggerRef={triggerRef}
            close={close}
            durationMs={elapsed ? durationMs : undefined}
            completedAt={completed}
            tokenTotalLabel={tokenTotalLabel}
            metricProps={metricProps}
            metrics={metrics}
            outputRate={outputRate}
          />
        </MenuOverlay>
      ) : null}
    </>
  );
});

function TurnStatsPanel({
  title,
  pinned,
  panelId,
  panelRef,
  triggerRef,
  close,
  durationMs,
  completedAt,
  tokenTotalLabel,
  metricProps,
  metrics,
  outputRate,
}: Omit<TurnStatsSummaryProps, "compact"> & {
  title: string;
  pinned: boolean;
  panelId: string;
  panelRef: RefObject<View | null>;
  triggerRef: RefObject<View | null>;
  close: () => void;
  metrics: readonly RegisteredPluginContribution<"metric">[];
  outputRate: number | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const { width } = useWindowDimensions();
  const tokens = deriveTurnTokenStats(metricProps?.recordedUsage, metricProps?.replayedUsage);

  return (
    <AnchoredSurface
      open
      onClose={close}
      anchorRect={null}
      anchorRef={triggerRef}
      side="top"
      offset={6}
      minWidth={0}
      width={Math.min(320, Math.max(0, width - 16))}
      maxHeight={320}
      scrollable
      backdrop={pinned}
      testID="turn-stats-panel"
    >
      <View
        ref={panelRef}
        nativeID={panelId}
        role={pinned ? "dialog" : undefined}
        aria-modal={pinned || undefined}
        aria-hidden={!pinned}
        tabIndex={pinned ? -1 : undefined}
        accessibilityLabel={title}
        onAccessibilityEscape={close}
        style={styles.panel}
      >
        <Text accessibilityRole="header" style={styles.heading}>
          {title}
        </Text>
        {completedAt ? (
          <StatsRow
            label={t("agentStream.turnMetadata.completionTime", { defaultValue: "Completed at" })}
          >
            {completedAt.toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" })}
          </StatsRow>
        ) : null}
        {durationMs !== undefined ? (
          <StatsRow label={t("agentStream.turnMetadata.elapsedTime", { defaultValue: "Duration" })}>
            {formatElapsed(durationMs, locale, "long")}
          </StatsRow>
        ) : null}
        {tokenTotalLabel || tokens ? (
          <StatsRow
            label={t("agentStream.turnMetadata.totalTokens", {
              defaultValue: "Input + output tokens",
            })}
          >
            {tokens ? tokens.totalTokens.toLocaleString(locale) : tokenTotalLabel}
          </StatsRow>
        ) : null}
        {outputRate !== null ? (
          <StatsRow
            label={t("agentStream.turnMetadata.outputSpeed", { defaultValue: "Output speed" })}
          >
            <TurnOutputSpeedValue value={outputRate} />
          </StatsRow>
        ) : null}
        {metricProps && metrics.length > 0 ? (
          <TurnMetricContributions metrics={metrics} metricProps={metricProps} />
        ) : null}
      </View>
    </AnchoredSurface>
  );
}

function StatsRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      {typeof children === "string" ? <Text style={styles.value}>{children}</Text> : children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  triggerFrame: { flexShrink: 1, minWidth: 0 },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: 24,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  triggerLabel: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
  highlight: { backgroundColor: theme.colors.surface2 },
  chevronUp: { transform: [{ rotate: "180deg" }] },
  panel: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  heading: {
    color: theme.colors.foreground,
    fontSize: 13,
    fontWeight: "600",
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: theme.spacing[2],
  },
  rowLabel: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: 13,
  },
  value: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
}));
