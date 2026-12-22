import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";

const translation = "settings.host.orchestration.enableTools.capabilities.browser";
const snapPoints = ["72%"];

export function BrowserScriptApproval({
  script,
  tab,
  onCancel,
  onApprove,
}: {
  script: string;
  tab: { url: string; tabTitle: string };
  onCancel(): void;
  onApprove(): Promise<void>;
}) {
  const { t } = useTranslation();
  const { error: showError } = useToast();
  const [approving, setApproving] = useState(false);
  const approve = useCallback(async () => {
    setApproving(true);
    try {
      await onApprove();
    } catch (error) {
      showError(error instanceof Error ? error.message : String(error));
      setApproving(false);
    }
  }, [onApprove, showError]);
  const cancel = useCallback(() => {
    if (!approving) onCancel();
  }, [approving, onCancel]);
  const header = useMemo(() => ({ title: t(`${translation}.approvalTitle`) }), [t]);
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        <Button onPress={cancel} disabled={approving}>
          {t(`${translation}.deny`)}
        </Button>
        <Button variant="destructive" disabled={approving} onPress={approve}>
          {t(`${translation}.approve`)}
        </Button>
      </View>
    ),
    [approve, approving, cancel, t],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={cancel}
      dismissOnBackdropPress={false}
      snapPoints={snapPoints}
      desktopMaxWidth={680}
      scrollable
      contentStyle={styles.body}
      testID="browser-script-approval"
      footer={footer}
    >
      <Text style={styles.label}>{t(`${translation}.approvalBody`)}</Text>
      <Text selectable style={styles.code}>
        {tab.url}
      </Text>
      {tab.tabTitle ? (
        <Text selectable style={styles.label}>
          {tab.tabTitle}
        </Text>
      ) : null}
      <Text selectable style={styles.code} testID="browser-script-approval-source">
        {script}
      </Text>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[3] },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  code: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    writingDirection: "ltr",
    backgroundColor: theme.colors.surface2,
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.sm,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
}));
