import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { AlertTriangle } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { setCssColorAlpha } from "@/appearance/color";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useConfirmDialogStore } from "@/stores/confirm-dialog-store";
import type { Theme } from "@/styles/theme";

const DEFAULT_SNAP_POINTS = ["44%"];
const DETAILED_SNAP_POINTS = ["54%"];

const ThemedAlertTriangle = withUnistyles(AlertTriangle);
const destructiveIconMapping = (theme: Theme) => ({ color: theme.colors.destructive });
const warningIconMapping = (theme: Theme) => ({ color: theme.colors.statusWarning });

const styles = StyleSheet.create((theme) => ({
  iconBadge: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  iconBadgeDestructive: {
    backgroundColor: setCssColorAlpha(theme.colors.destructive, 0.14),
    borderColor: setCssColorAlpha(theme.colors.destructive, 0.26),
  },
  iconBadgeWarning: {
    backgroundColor: setCssColorAlpha(theme.colors.statusWarning, 0.14),
    borderColor: setCssColorAlpha(theme.colors.statusWarning, 0.26),
  },
  body: {
    gap: theme.spacing[3],
  },
  subjectCard: {
    backgroundColor:
      theme.colorScheme === "light"
        ? setCssColorAlpha(theme.colors.surface0, 0.75)
        : setCssColorAlpha(theme.colors.surface2, 0.65),
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[0.5],
  },
  subjectText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    lineHeight: Math.round(theme.fontSize.base * 1.45),
  },
  subjectMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    lineHeight: Math.round(theme.fontSize.sm * 1.4),
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.55),
  },
  detailsCard: {
    borderWidth: 1,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[1.5],
  },
  detailsCardDestructive: {
    backgroundColor: setCssColorAlpha(theme.colors.destructive, 0.1),
    borderColor: setCssColorAlpha(theme.colors.destructive, 0.24),
  },
  detailsCardWarning: {
    backgroundColor: setCssColorAlpha(theme.colors.statusWarning, 0.1),
    borderColor: setCssColorAlpha(theme.colors.statusWarning, 0.24),
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  detailDot: {
    width: 5,
    height: 5,
    borderRadius: theme.borderRadius.full,
    marginTop: Math.round((Math.round(theme.fontSize.sm * 1.45) - 5) / 2),
    flexShrink: 0,
  },
  detailDotDestructive: {
    backgroundColor: theme.colors.destructive,
  },
  detailDotWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  detailText: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.45),
  },
  footerContainer: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor:
      theme.colorScheme === "light"
        ? setCssColorAlpha(theme.colors.surface2, 0.45)
        : setCssColorAlpha(theme.colors.surface0, 0.35),
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  actions: {
    width: "100%",
    flexDirection: "row",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  action: {
    minWidth: 72,
  },
  confirmActionText: {
    fontWeight: theme.fontWeight.medium,
  },
}));

export function ConfirmDialogHost() {
  const { t } = useTranslation();
  const request = useConfirmDialogStore((state) => state.request);
  const respond = useConfirmDialogStore((state) => state.respond);
  const handleCancel = useCallback(() => respond(false), [respond]);
  const handleConfirm = useCallback(() => respond(true), [respond]);
  const isDestructive = Boolean(request?.destructive);
  const hasDetails = Boolean(request?.details && request.details.length > 0);
  const header = useMemo<SheetHeader>(
    () => ({
      title: request?.title ?? "",
      titleNumberOfLines: 2,
      leading: (
        <View
          style={[
            styles.iconBadge,
            isDestructive ? styles.iconBadgeDestructive : styles.iconBadgeWarning,
          ]}
        >
          <ThemedAlertTriangle
            size={15}
            uniProps={isDestructive ? destructiveIconMapping : warningIconMapping}
          />
        </View>
      ),
    }),
    [isDestructive, request?.title],
  );
  const cancelLabel = request?.cancelLabel ?? t("common.actions.cancel");
  const confirmLabel = request?.confirmLabel ?? "Confirm";
  const hasRequest = request !== null;
  const footer = useMemo(
    () =>
      hasRequest ? (
        <View style={styles.actions}>
          <Button
            style={styles.action}
            size="sm"
            variant="outline"
            onPress={handleCancel}
            testID="confirm-dialog-cancel"
          >
            {cancelLabel}
          </Button>
          <Button
            style={styles.action}
            textStyle={styles.confirmActionText}
            size="sm"
            variant={isDestructive ? "destructive" : "default"}
            onPress={handleConfirm}
            testID="confirm-dialog-confirm"
          >
            {confirmLabel}
          </Button>
        </View>
      ) : null,
    [cancelLabel, confirmLabel, handleCancel, handleConfirm, hasRequest, isDestructive],
  );

  return (
    <AdaptiveModalSheet
      visible={hasRequest}
      header={header}
      onClose={handleCancel}
      footer={footer}
      footerContainerStyle={styles.footerContainer}
      desktopMaxWidth={420}
      density="compact"
      snapPoints={hasDetails ? DETAILED_SNAP_POINTS : DEFAULT_SNAP_POINTS}
      scrollable={false}
      testID="confirm-dialog"
    >
      {request ? (
        <View style={styles.body}>
          {request.subject ? (
            <View style={styles.subjectCard} testID="confirm-dialog-subject">
              <Text style={styles.subjectText} numberOfLines={2}>
                {request.subject}
              </Text>
              {request.subjectMeta ? (
                <Text style={styles.subjectMeta} numberOfLines={1}>
                  {request.subjectMeta}
                </Text>
              ) : null}
            </View>
          ) : null}
          <Text style={styles.message}>{request.message}</Text>
          {request.details && request.details.length > 0 ? (
            <View
              style={[
                styles.detailsCard,
                isDestructive ? styles.detailsCardDestructive : styles.detailsCardWarning,
              ]}
              testID="confirm-dialog-details"
            >
              {request.details.map((item) => (
                <View key={item} style={styles.detailRow}>
                  <View
                    style={[
                      styles.detailDot,
                      isDestructive ? styles.detailDotDestructive : styles.detailDotWarning,
                    ]}
                  />
                  <Text style={styles.detailText}>{item}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </AdaptiveModalSheet>
  );
}
