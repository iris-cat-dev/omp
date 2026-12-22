import { Zap } from "lucide-react-native";
import React, { memo } from "react";
import { Platform, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { PluginTurnMetricProps } from "@omp-desktop/plugin";
import type { Theme } from "@/styles/theme";
import {
  calculateCompletedOutputRate,
  formatOutputTokenSpeed,
  useNativeOutputRate,
  type NativeOutputRate,
} from "./token-output-speed";

const ThemedZap = withUnistyles(Zap);
const mutedIconColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
// Keep the Web tooltip wrapper from adding its own text line box around the label.
const webLiveLabelStyle = { display: "flex" } as const;

const sourceLabels = {
  en: {
    measured: "Measured",
    estimated: "Estimated",
    agentReference: "own-agent reference",
    modelReference: "same-model own-agent reference",
    formula: "valid own output / measured request duration",
  },
  zh: {
    measured: "实测",
    estimated: "估算",
    agentReference: "自身请求参考",
    modelReference: "同模型自身请求参考",
    formula: "有效自身 output / 实测请求时长",
  },
};

function describeOutputSpeed(
  label: string,
  rate: NativeOutputRate | null,
  active: boolean,
  language: string,
) {
  const labels = language.startsWith("zh") ? sourceLabels.zh : sourceLabels.en;
  const estimatedRate = active && rate && rate.estimated > 0 ? rate : null;
  const source = estimatedRate ? labels.estimated : labels.measured;
  const referenceLabel =
    rate?.reference === "agent" ? labels.agentReference : labels.modelReference;
  const tooltip = estimatedRate
    ? `${source}: ${label}; ${labels.measured} ${formatOutputTokenSpeed(estimatedRate.measured)} t/s + ${labels.estimated} ${formatOutputTokenSpeed(estimatedRate.estimated)} t/s (${referenceLabel})`
    : `${source}: ${label}; ${labels.formula}`;
  return { source, tooltip };
}

export function getCompletedTurnOutputRate(props: PluginTurnMetricProps): number | null {
  return props.visible && !props.active && !props.cancelling
    ? calculateCompletedOutputRate(props.recordedUsage, props.replayedUsage)
    : null;
}

export const TurnOutputSpeed = memo(function TurnOutputSpeed(props: PluginTurnMetricProps) {
  const live = props.visible && props.active && !props.cancelling;
  const rate = useNativeOutputRate(
    JSON.stringify([props.hostId, props.agentId, props.turnId]),
    live,
    props.recordedUsage?.scope === "session" ? null : props.recordedUsage?.nativeMetrics,
  );
  if (!props.visible || props.cancelling) return null;
  const value = props.active ? (rate?.output ?? null) : getCompletedTurnOutputRate(props);
  if (value === null) return null;
  return <TurnOutputSpeedValue value={value} rate={rate} active={props.active} />;
});

export function TurnOutputSpeedValue({
  value,
  rate = null,
  active = false,
}: {
  value: number;
  rate?: NativeOutputRate | null;
  active?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const speed = formatOutputTokenSpeed(value);
  const label = t("agentStream.turnMetadata.tokensPerSecond", { speed });
  const { source, tooltip } = describeOutputSpeed(label, rate, active, i18n.language);
  const text = (
    <Text
      style={styles.text}
      accessibilityLabel={`${label}, ${source}`}
      accessibilityHint={tooltip}
      testID={active ? "turn-token-output-speed" : "turn-avg-speed"}
    >
      {active ? `${speed} t/s` : label}
    </Text>
  );
  return (
    <View style={active ? styles.live : undefined}>
      {active ? <ThemedZap size={13} uniProps={mutedIconColorMapping} aria-hidden /> : null}
      {Platform.OS === "web"
        ? React.createElement(
            "div",
            { title: tooltip, style: active ? webLiveLabelStyle : undefined },
            text,
          )
        : text}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  live: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  text: {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
}));
