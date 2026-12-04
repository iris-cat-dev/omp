import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { ComposerSendStatus } from "@/composer/types";

export function MessageDivider({
  label,
  icon,
  testID,
  selectable,
  announce = false,
}: {
  label: string;
  icon?: ReactNode;
  testID?: string;
  selectable?: boolean;
  announce?: boolean;
}) {
  return (
    <View style={styles.container} testID={testID}>
      <View style={styles.line} />
      <View style={styles.label}>
        {icon}
        <Text
          style={styles.text}
          selectable={selectable}
          role={announce ? "status" : undefined}
          accessibilityLiveRegion={announce ? "polite" : undefined}
        >
          {label}
        </Text>
      </View>
      <View style={styles.line} />
    </View>
  );
}

export function MessageSendStatusDivider({ status }: { status: ComposerSendStatus }) {
  const { t } = useTranslation();
  return (
    <MessageDivider
      testID="agent-send-status-divider"
      label={t(
        status === "restoring"
          ? "composer.input.restoringConversation"
          : "composer.input.waitingForMessageConfirmation",
      )}
      announce
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[2],
  },
  line: {
    flex: 1,
    height: 1,
    backgroundColor: theme.colors.border,
  },
  label: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  text: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 13,
    color: theme.colors.foregroundMuted,
  },
}));
