import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { LocalPluginSnapshot } from "@omp-desktop/protocol/desktop-local-plugins";
import { Button } from "@/components/ui/button";
import { useBackgroundSelection } from "@/plugins/background-selection";
import { settingsStyles } from "@/styles/settings";

type LocalEntry = LocalPluginSnapshot["installations"][number];

export function BackgroundProviderCard({ entry }: { entry: LocalEntry }) {
  const { t } = useTranslation();
  const { providers, current, active, saving, select, error } = useBackgroundSelection();
  const options = providers.filter((provider) => provider.installationId === entry.id);
  const selected = current?.installationId === entry.id;
  if (!selected && !options.length && !entry.declaredCapabilities.includes("ui.background"))
    return null;

  let status = t("plugins.background.inactive");
  if (selected) {
    status = active
      ? `${t("plugins.background.active")} · ${active.title}`
      : t("plugins.background.unavailable");
  } else if (!options.length) {
    status =
      entry.enabled && entry.status === "active"
        ? t("plugins.background.missing")
        : t("plugins.background.enable");
  }
  return (
    <View style={settingsStyles.card} testID="plugin-background-provider-card">
      <View style={[settingsStyles.row, { flexWrap: "wrap", gap: 8 }]}>
        <View style={[settingsStyles.rowContent, { flexBasis: 160 }]}>
          <Text style={settingsStyles.rowTitle}>{t("plugins.background.title")}</Text>
          <Text style={settingsStyles.rowHint}>{status}</Text>
          {error ? (
            <Text accessibilityRole="alert" style={settingsStyles.rowError}>
              {error}
            </Text>
          ) : null}
        </View>
        {selected ? (
          <Button
            testID="plugin-background-clear"
            size="sm"
            variant="outline"
            disabled={saving}
            onPress={() => void select(null)}
          >
            {t("plugins.background.clear")}
          </Button>
        ) : null}
        {options.map(({ key, extensionId, title, selected: isCurrent }) =>
          isCurrent ? null : (
            <Button
              key={key}
              size="sm"
              disabled={saving}
              testID={
                options.length === 1
                  ? "plugin-background-select"
                  : `plugin-background-select-${extensionId}`
              }
              onPress={() => void select({ installationId: entry.id, extensionId })}
            >
              {options.length > 1 || selected
                ? `${t("plugins.background.select")} · ${title}`
                : t("plugins.background.select")}
            </Button>
          ),
        )}
      </View>
    </View>
  );
}
