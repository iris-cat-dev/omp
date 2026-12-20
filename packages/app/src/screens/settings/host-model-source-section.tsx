import { useCallback, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import { shouldUseDesktopDaemon } from "@/desktop/daemon/desktop-daemon";
import { useLocalModelBridgeStatus } from "@/runtime/local-model-bridge-runtime";
import { localModelBridgePolicies } from "@/runtime/local-model-bridge-policy";
import { getHostRuntimeStore, useHostMutations, useHosts } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import { SettingsSection } from "./settings-section";

export function HostModelSourceSection({ serverId }: { serverId: string }) {
  return <HostModelSourceSettings key={serverId} serverId={serverId} />;
}

function HostModelSourceSettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const bridge = useLocalModelBridgeStatus(serverId);
  const hosts = useHosts();
  const host = hosts.find((candidate) => candidate.serverId === serverId);
  const lock = useSyncExternalStore(
    localModelBridgePolicies.subscribe,
    () => localModelBridgePolicies.lockState(serverId),
    () => null,
  );
  const { setHostModelSource } = useHostMutations();
  const localServerId = useLocalDaemonServerId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useCallback(
    async (update: () => Promise<void>) => {
      if (saving) return;
      setSaving(true);
      setError(null);
      try {
        await update();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
    },
    [saving],
  );
  const handleSourceChange = useCallback(
    (enabled: boolean) => {
      if (!host) return;
      void save(() => setHostModelSource(serverId, enabled ? "local" : "remote"));
    },
    [host, save, serverId, setHostModelSource],
  );
  const handleOpenLocalSettings = useCallback(() => {
    if (localServerId) router.push(buildSettingsHostSectionRoute(localServerId, "providers"));
  }, [localServerId]);
  const handleUnlock = useCallback(() => {
    if (!localServerId) return;
    const readRemoteHosts = async () => {
      const ids = await getHostRuntimeStore().readKnownHostIds();
      return ids.filter((id) => id !== localServerId);
    };
    void save(() => localModelBridgePolicies.unlockHost(serverId, readRemoteHosts));
  }, [localServerId, save, serverId]);
  if (!shouldUseDesktopDaemon() || !host || serverId === localServerId) return null;
  const local = host.modelSource === "local";
  const displayError = error ?? bridge?.error;
  return (
    <SettingsSection title={t("settings.host.modelSource.title")}>
      <View style={[settingsStyles.card, styles.content]} testID="host-model-source-settings">
        <Text style={settingsStyles.rowTitle}>{t("settings.host.modelSource.useLocal")}</Text>
        <Switch
          value={local}
          disabled={saving}
          onValueChange={handleSourceChange}
          accessibilityLabel={t("settings.host.modelSource.useLocal")}
          testID="host-local-model-source-switch"
        />
        <Text style={settingsStyles.rowHint}>
          {t(
            local ? "settings.host.modelSource.localHint" : "settings.host.modelSource.remoteHint",
          )}
        </Text>
        <Text style={settingsStyles.rowHint} testID="host-model-source-status">
          {t(
            `settings.host.modelSource.status.${bridge?.status ?? (local ? "connecting" : "remote")}`,
            {
              count: bridge?.modelCount ?? 0,
            },
          )}
        </Text>
        {local && lock ? (
          <>
            <Text accessibilityRole="alert" style={settingsStyles.rowError}>
              {t(
                lock === "corrupted"
                  ? "settings.host.modelSource.corrupted"
                  : "settings.host.modelSource.locked",
              )}
            </Text>
            {lock !== "host" ? (
              <Text style={settingsStyles.rowHint}>
                {t("settings.host.modelSource.unlockAllHint")}
              </Text>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              disabled={saving || !localServerId}
              onPress={handleUnlock}
              testID="host-model-source-unlock"
            >
              {t("settings.host.modelSource.unlock")}
            </Button>
          </>
        ) : null}
        {displayError && displayError !== localModelBridgePolicies.lockMessage(serverId) ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {displayError}
          </Text>
        ) : null}
        {local ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={!localServerId}
            onPress={handleOpenLocalSettings}
            testID="host-local-model-settings-link"
          >
            {t("settings.host.modelSource.openLocalSettings")}
          </Button>
        ) : null}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
}));
