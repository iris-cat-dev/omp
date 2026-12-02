import { useCallback, useMemo, useState } from "react";
import { Keyboard, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Layers } from "lucide-react-native";
import type { AgentProvider, ProviderSnapshotEntry } from "@omp-desktop/protocol/agent-types";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { resolveAntigravityCreateError } from "@/provider-selection/provider-selection";
import { AgentControlTrigger } from "./control";

const ANTIGRAVITY_SETUP_URL = "https://antigravity.google/docs/getting-started?tab=cli";

export function DraftEngineSelector({
  antigravity,
  omp,
  selectedProvider,
  selectedLabel,
  onSelect,
  onRefresh,
  onClose,
  refreshing,
  disabled,
}: {
  antigravity: ProviderSnapshotEntry;
  omp?: ProviderSnapshotEntry;
  selectedProvider: AgentProvider | null;
  selectedLabel?: string;
  onSelect: (provider: AgentProvider) => void;
  onRefresh?: (provider: AgentProvider) => void;
  onClose?: () => void;
  refreshing: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const header = useMemo(() => ({ title: t("agentControls.engine.title") }), [t]);
  const displayLabel = selectedLabel ?? header.title;
  const ompChecked = useMemo(() => ({ checked: selectedProvider === "omp" }), [selectedProvider]);
  const antigravityChecked = useMemo(
    () => ({ checked: selectedProvider === "antigravity" }),
    [selectedProvider],
  );
  const antigravityError = resolveAntigravityCreateError(antigravity);
  const openPicker = useCallback(() => {
    Keyboard.dismiss();
    setOpen(true);
  }, []);
  const closePicker = useCallback(() => {
    setOpen(false);
    onClose?.();
  }, [onClose]);
  const selectOmp = useCallback(() => {
    onSelect("omp");
    closePicker();
  }, [closePicker, onSelect]);
  const selectAntigravity = useCallback(() => {
    onSelect("antigravity");
    closePicker();
  }, [closePicker, onSelect]);
  const refreshAntigravity = useCallback(() => onRefresh?.("antigravity"), [onRefresh]);

  return (
    <>
      <AgentControlTrigger
        icon={Layers}
        surface="toolbar"
        label={displayLabel}
        disabled={disabled}
        open={open}
        showCaret
        onPress={openPicker}
        accessibilityLabel={t("agentControls.engine.select", { engine: displayLabel })}
        testID="draft-agent-engine-selector"
      />
      <AdaptiveModalSheet
        header={header}
        visible={open}
        onClose={closePicker}
        presentation="push"
        desktopMaxWidth={400}
        testID="draft-agent-engine-picker"
      >
        <View
          style={styles.engineList}
          accessibilityRole="radiogroup"
          accessibilityLabel={header.title}
        >
          {omp?.enabled ? (
            <Button
              variant={selectedProvider === "omp" ? "outline" : "secondary"}
              accessibilityRole="radio"
              aria-checked={selectedProvider === "omp"}
              accessibilityState={ompChecked}
              disabled={disabled || omp.status !== "ready"}
              onPress={selectOmp}
              style={styles.engineOption}
              testID="draft-agent-engine-omp"
            >
              {omp.label ?? "OMP"}
            </Button>
          ) : null}
          <Button
            variant={selectedProvider === "antigravity" ? "outline" : "secondary"}
            accessibilityRole="radio"
            aria-checked={selectedProvider === "antigravity"}
            accessibilityState={antigravityChecked}
            disabled={disabled || antigravityError !== null}
            onPress={selectAntigravity}
            style={styles.engineOption}
            testID="draft-agent-engine-antigravity"
          >
            {antigravity.label ?? "Google Antigravity"}
          </Button>
        </View>
        <View style={styles.setup}>
          {antigravityError ? (
            <Text style={styles.hint} accessibilityLiveRegion="polite">
              {antigravityError}
            </Text>
          ) : null}
          <Text style={styles.hint}>{t("agentControls.engine.antigravity.signIn")}</Text>
          <View style={styles.actions}>
            <ExternalLink
              label={t("agentControls.engine.antigravity.officialInstall")}
              href={ANTIGRAVITY_SETUP_URL}
              testID="draft-agent-engine-antigravity-setup"
            />
            {onRefresh && (antigravityError || refreshing) ? (
              <Button variant="ghost" size="sm" loading={refreshing} onPress={refreshAntigravity}>
                {t("agentControls.engine.antigravity.refresh")}
              </Button>
            ) : null}
          </View>
        </View>
      </AdaptiveModalSheet>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  engineList: { gap: theme.spacing[2] },
  engineOption: { justifyContent: "flex-start" },
  setup: { marginTop: theme.spacing[3], gap: theme.spacing[2] },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
}));
