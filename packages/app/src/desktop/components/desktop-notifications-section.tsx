import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { RotateCw } from "lucide-react-native";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DesktopPermissionRow } from "@/desktop/components/desktop-permission-row";
import { getDesktopHost } from "@/desktop/host";
import { useDesktopPermissions } from "@/desktop/permissions/use-desktop-permissions";
import { useDesktopSettings } from "@/desktop/settings/desktop-settings";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";

const WINDOWS_NOTIFICATION_SWITCHES = [
  {
    key: "notifyOnChoice",
    label: "settings.notifications.notifyOnChoice",
    hint: "settings.notifications.notifyOnChoiceHint",
    testID: "desktop-notifications-choice-switch",
  },
  {
    key: "notifyOnFinished",
    label: "settings.notifications.notifyOnFinished",
    hint: "settings.notifications.notifyOnFinishedHint",
    testID: "desktop-notifications-finished-switch",
  },
] as const;

const ThemedRotateCw = withUnistyles(RotateCw, (theme) => ({
  size: theme.iconSize.md,
  color: theme.colors.foregroundMuted,
}));

export function DesktopNotificationsSection() {
  const { t } = useTranslation();
  const { settings, isLoading, isSaving, updateSettings } = useDesktopSettings();
  const {
    isDesktopApp,
    snapshot,
    isRefreshing,
    requestingPermission,
    testNotificationState,
    refreshPermissions,
    requestPermission,
    sendTestNotification,
  } = useDesktopPermissions();

  const handleRefreshPress = useCallback(() => {
    void refreshPermissions();
  }, [refreshPermissions]);

  const handleRequestNotifications = useCallback(() => {
    void requestPermission("notifications");
  }, [requestPermission]);

  const notificationChangeHandlers = useMemo(() => {
    const update = (key: keyof typeof settings.notifications, enabled: boolean) => {
      void updateSettings({ notifications: { [key]: enabled } }).catch(() => {
        // useDesktopSettings owns the user-visible IPC error.
      });
    };
    return {
      playSound: (enabled: boolean) => update("playSound", enabled),
      notifyOnChoice: (enabled: boolean) => update("notifyOnChoice", enabled),
      notifyOnFinished: (enabled: boolean) => update("notifyOnFinished", enabled),
    };
  }, [updateSettings]);

  const handleSendTestNotification = useCallback(() => {
    void sendTestNotification();
  }, [sendTestNotification]);

  const isPermissionBusy = isRefreshing || requestingPermission !== null;
  const isSendingTestNotification = testNotificationState.status === "sending";
  const refreshIcon = useMemo(() => <ThemedRotateCw />, []);
  const refreshButton = useMemo(
    () => (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={refreshIcon}
        onPress={handleRefreshPress}
        disabled={isPermissionBusy}
        accessibilityLabel={t("settings.notifications.refreshAccessibility")}
      >
        {isRefreshing
          ? t("settings.notifications.refreshing")
          : t("settings.notifications.refresh")}
      </Button>
    ),
    [handleRefreshPress, isPermissionBusy, isRefreshing, refreshIcon, t],
  );
  const permissionLabels = useMemo(
    () => ({
      granted: t("settings.notifications.actions.granted"),
      request: getDesktopHost()?.notification?.openSettings
        ? t("settings.notifications.actions.openSettings")
        : t("settings.notifications.actions.request"),
      requesting: t("settings.notifications.actions.requesting"),
    }),
    [t],
  );

  if (!isDesktopApp) {
    return null;
  }

  const canTestNotifications =
    snapshot !== null &&
    (snapshot.notifications.state === "granted" || snapshot.notifications.state === "unknown");

  return (
    <SettingsSection title={t("settings.notifications.title")} trailing={refreshButton}>
      <View style={settingsStyles.card}>
        <DesktopPermissionRow
          title={t("settings.notifications.permission")}
          status={snapshot?.notifications ?? null}
          isRequesting={requestingPermission === "notifications"}
          onRequest={handleRequestNotifications}
          labels={permissionLabels}
        />
        <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.notifications.playSound")}</Text>
            <Text style={settingsStyles.rowHint}>{t("settings.notifications.playSoundHint")}</Text>
          </View>
          <Switch
            value={settings.notifications.playSound}
            onValueChange={notificationChangeHandlers.playSound}
            disabled={isSaving}
            accessibilityLabel={t("settings.notifications.playSound")}
            testID="desktop-notifications-play-sound-switch"
          />
        </View>
        {getDesktopHost()?.platform === "win32"
          ? WINDOWS_NOTIFICATION_SWITCHES.map(({ key, label, hint, testID }) => (
              <View key={key} style={[settingsStyles.row, settingsStyles.rowBorder]}>
                <View style={settingsStyles.rowContent}>
                  <Text style={settingsStyles.rowTitle}>{t(label)}</Text>
                  <Text style={settingsStyles.rowHint}>{t(hint)}</Text>
                </View>
                <Switch
                  value={settings.notifications[key]}
                  onValueChange={notificationChangeHandlers[key]}
                  disabled={isLoading || isSaving}
                  accessibilityLabel={t(label)}
                  testID={testID}
                />
              </View>
            ))
          : null}
        <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{t("settings.notifications.test")}</Text>
            <Text style={settingsStyles.rowHint}>
              {canTestNotifications
                ? t("settings.notifications.testHint")
                : t("settings.notifications.permissionRequired")}
            </Text>
          </View>
          <Button
            variant="outline"
            size="sm"
            onPress={handleSendTestNotification}
            disabled={!canTestNotifications || isPermissionBusy || isSendingTestNotification}
          >
            {isSendingTestNotification
              ? t("settings.notifications.sending")
              : t("settings.notifications.send")}
          </Button>
        </View>
      </View>
      {testNotificationState.status === "success" ? (
        <Alert
          variant="success"
          title={t("settings.notifications.sentTitle")}
          description={t("settings.notifications.sentDescription")}
          testID="desktop-notifications-test-success"
        />
      ) : null}
      {testNotificationState.status === "error" ? (
        <Alert
          variant="error"
          title={t("settings.notifications.sendFailedTitle")}
          description={testNotificationState.message}
          testID="desktop-notifications-test-error"
        />
      ) : null}
    </SettingsSection>
  );
}
