import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { OmpPluginManagement } from "@omp-desktop/protocol/messages";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";

export interface NativePluginSaveAction {
  disabled: boolean;
  busy: boolean;
  label: string;
  onPress: () => void;
}

export interface NativePluginDetailsProps {
  client: DaemonClient;
  name: string;
  scope?: "user" | "project";
  cwd?: string;
  onChanged?: () => void;
  onSaveActionChange?: (action: NativePluginSaveAction | null) => void;
}

type FeatureMode = "default" | "custom";

const clientIds = new WeakMap<DaemonClient, number>();
let nextClientId = 0;

export function NativePluginDetails(props: NativePluginDetailsProps) {
  let clientId = clientIds.get(props.client);
  if (clientId === undefined) {
    clientId = ++nextClientId;
    clientIds.set(props.client, clientId);
  }
  return (
    <NativePluginDetailsForm
      key={JSON.stringify([clientId, props.name, props.scope ?? "active", props.cwd ?? ""])}
      {...props}
    />
  );
}

function NativePluginDetailsForm({
  client,
  name,
  scope,
  cwd,
  onChanged,
  onSaveActionChange,
}: NativePluginDetailsProps) {
  const { t } = useTranslation();
  const [management, setManagement] = useState<OmpPluginManagement | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [deleted, setDeleted] = useState<Set<string>>(new Set());
  const [features, setFeatures] = useState<string[] | null>(null);
  const [featureDirty, setFeatureDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epoch = useRef(0);
  const [resetVersion, setResetVersion] = useState(0);

  const reset = (value: OmpPluginManagement) => {
    setResetVersion((previous) => previous + 1);
    setManagement(value);
    setDrafts(
      Object.fromEntries(Object.entries(value.settings).map(([key, item]) => [key, String(item)])),
    );
    setFeatures(value.enabledFeatures);
    setDirty(new Set());
    setDeleted(new Set());
    setFeatureDirty(false);
  };

  useEffect(() => {
    const generation = ++epoch.current;
    setManagement(null);
    setError(null);
    client
      .getOmpPluginManagement({ name, scope, cwd })
      .then(({ management: value }) => {
        if (epoch.current === generation) reset(value);
      })
      .catch((failure: unknown) => {
        if (epoch.current === generation) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      });
    return () => {
      epoch.current++;
    };
  }, [client, name, scope, cwd]);

  const edit = (key: string, value: string) => {
    setDrafts((previous) => ({ ...previous, [key]: value }));
    setDirty((previous) => new Set(previous).add(key));
    setDeleted((previous) => {
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  };

  const save = async () => {
    if (!management || busy) return;
    const settings: Record<string, string | number | boolean> = {};
    for (const key of dirty) {
      const definition = management.schema[key];
      const text = drafts[key] ?? "";
      const value =
        definition.type === "number"
          ? Number(text)
          : definition.type === "boolean"
            ? text === "true"
            : text;
      if (
        (definition.type === "number" &&
          (text.trim() === "" ||
            !Number.isFinite(value) ||
            (definition.min !== undefined && Number(value) < definition.min) ||
            (definition.max !== undefined && Number(value) > definition.max))) ||
        (definition.type === "enum" && !definition.values?.includes(text))
      ) {
        setError(t("nativePlugin.details.invalidValue", { defaultValue: "配置值无效：{{key}}", key }));
        return;
      }
      settings[key] = value;
    }
    const generation = epoch.current;
    setBusy(true);
    setError(null);
    try {
      const result = await client.updateOmpPluginManagement({
        name,
        scope: management.scope,
        cwd,
        patch: {
          settings,
          deleteSettings: [...deleted],
          ...(featureDirty ? { enabledFeatures: features } : {}),
        },
      });
      if (epoch.current === generation) {
        reset(result.management);
        onChanged?.();
      }
    } catch (failure) {
      if (epoch.current === generation) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (epoch.current === generation) setBusy(false);
    }
  };

  const featureEntries = management ? Object.entries(management.availableFeatures) : [];
  const schemaEntries = management ? Object.entries(management.schema) : [];
  const featureMode: FeatureMode = features === null ? "default" : "custom";
  const hasDefaultMetadata = featureEntries.some(([, feature]) => feature.default !== undefined);
  const defaultFeatures =
    management && (management.featuresOverridden || hasDefaultMetadata)
      ? featureEntries.filter(([, feature]) => Boolean(feature.default)).map(([key]) => key)
      : (management?.effectiveFeatures ?? []);
  const activeFeatures = management ? (features ?? defaultFeatures) : [];
  const activeFeatureSet = new Set(activeFeatures);
  const enabledFeatureCount = featureEntries.filter(([key]) => activeFeatureSet.has(key)).length;
  const hasEditableConfig =
    featureEntries.length > 0 || schemaEntries.some(([, definition]) => !definition.secret);
  const saveDisabled = busy || (!dirty.size && !deleted.size && !featureDirty);
  const saveLabel = busy
    ? t("nativePlugin.details.saving", { defaultValue: "正在保存…" })
    : t("nativePlugin.details.save", { defaultValue: "保存原生配置" });
  const saveRef = useRef(save);
  saveRef.current = save;
  const saveActionCallbackRef = useRef(onSaveActionChange);
  saveActionCallbackRef.current = onSaveActionChange;

  useEffect(() => {
    const report = saveActionCallbackRef.current;
    if (!report) return;
    if (!management || !hasEditableConfig) {
      report(null);
      return;
    }
    report({
      disabled: saveDisabled,
      busy,
      label: saveLabel,
      onPress: () => {
        void saveRef.current();
      },
    });
  }, [management, hasEditableConfig, saveDisabled, busy, saveLabel]);

  useEffect(
    () => () => {
      saveActionCallbackRef.current?.(null);
    },
    [],
  );
  const handleFeatureModeChange = (mode: FeatureMode) => {
    if (!management || busy) return;
    if (mode === "default") {
      if (features !== null) {
        setFeatures(null);
        setFeatureDirty(true);
      }
      return;
    }
    if (features === null) {
      setFeatures(defaultFeatures);
      setFeatureDirty(true);
    }
  };

  const toggleFeature = (key: string, enabled: boolean) => {
    setFeatures((previous) => {
      const current = previous ?? defaultFeatures;
      if (enabled) return current.includes(key) ? current : [...current, key];
      return current.filter((item) => item !== key);
    });
    setFeatureDirty(true);
  };

  return (
    <View style={styles.container}>
      {error ? (
        <Text accessibilityRole="alert" style={settingsStyles.rowError}>
          {error}
        </Text>
      ) : null}
      {!management ? (
        <Text style={settingsStyles.rowHint}>
          {error
            ? t("nativePlugin.details.unavailable", {
                defaultValue: "选定 OMP 运行时不支持此配置操作，请使用该配置档案的 OMP CLI。",
              })
            : t("nativePlugin.details.loading", { defaultValue: "正在读取原生配置…" })}
        </Text>
      ) : (
        <>
          <Text style={styles.introHint}>
            {t("nativePlugin.details.appliesTo", {
              defaultValue: "更改在新建或恢复的会话中生效，运行中的对话不会重启。",
            })}
          </Text>
          {management.featuresOverridden ? (
            <Text style={styles.introHint}>
              {t("nativePlugin.details.featureOverride", {
                defaultValue: "此工作区的功能覆盖仍优先；这里修改的是安装项自身的功能选择。",
              })}
            </Text>
          ) : null}
          {featureEntries.length > 0 ? (
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>
                  {t("nativePlugin.details.features", { defaultValue: "可选功能" })}
                </Text>
                <Text style={styles.sectionCount}>
                  {enabledFeatureCount}/{featureEntries.length}
                </Text>
              </View>
              <SegmentedControl<FeatureMode>
                size="sm"
                value={featureMode}
                onValueChange={handleFeatureModeChange}
                testID="native-plugin-features-mode"
                options={[
                  {
                    value: "default",
                    label: t("nativePlugin.details.defaults", { defaultValue: "使用默认功能" }),
                    disabled: busy,
                    testID: "native-plugin-features-mode-default",
                  },
                  {
                    value: "custom",
                    label: t("nativePlugin.details.custom", { defaultValue: "自定义（可全部关闭）" }),
                    disabled: busy,
                    testID: "native-plugin-features-mode-custom",
                  },
                ]}
              />
              <View style={styles.listCard} testID="native-plugin-features-list">
                {featureEntries.map(([key, feature], index) => {
                  const enabled = activeFeatureSet.has(key);
                  return (
                    <View
                      key={key}
                      style={[styles.featureRow, index > 0 && styles.rowDivider]}
                      testID={`native-plugin-feature-${key}`}
                    >
                      <View style={styles.rowContent}>
                        <Text style={styles.rowTitle}>{key}</Text>
                        {feature.description ? (
                          <Text style={styles.rowDescription}>{feature.description}</Text>
                        ) : null}
                      </View>
                      <Switch
                        value={enabled}
                        disabled={busy}
                        accessibilityLabel={key}
                        testID={`native-plugin-feature-${key}-switch`}
                        onValueChange={(next) => toggleFeature(key, next)}
                      />
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}
          {schemaEntries.length > 0 ? (
            <View style={styles.listCard} testID="native-plugin-settings-list">
              {schemaEntries.map(([key, definition], index) => (
                <View
                  key={key}
                  style={[styles.settingItem, index > 0 && styles.rowDivider]}
                  testID={`native-plugin-setting-${key}`}
                >
                  {definition.secret ? (
                    <View style={styles.settingBlock}>
                      <Text style={styles.rowTitle}>{key}</Text>
                      {definition.description ? (
                        <Text style={styles.rowDescription}>{definition.description}</Text>
                      ) : null}
                      {management.overriddenSettings.includes(key) ? (
                        <Text style={styles.rowDescription}>
                          {t("nativePlugin.details.settingOverride", {
                            defaultValue: "此工作区的配置覆盖仍优先；这里修改的是安装项自身的配置。",
                          })}
                        </Text>
                      ) : null}
                      <Text style={styles.rowDescription}>
                        {management.secretConfigured[key]
                          ? t("nativePlugin.details.secretConfigured", { defaultValue: "已配置" })
                          : t("nativePlugin.details.secretNotConfigured", { defaultValue: "未配置" })}{" "}
                        ·{" "}
                        {t("nativePlugin.details.secretUnavailable", {
                          defaultValue:
                            "Desktop 不支持敏感输入，请使用选定 OMP CLI；不会显示密钥。",
                        })}
                      </Text>
                    </View>
                  ) : definition.type === "boolean" ? (
                    <View style={styles.settingBlock}>
                      <View style={styles.settingHeaderRow}>
                        <View style={styles.rowContent}>
                          <Text style={styles.rowTitle}>{key}</Text>
                          {definition.description ? (
                            <Text style={styles.rowDescription}>{definition.description}</Text>
                          ) : null}
                        </View>
                        <Switch
                          value={drafts[key] === "true"}
                          disabled={busy || deleted.has(key)}
                          accessibilityLabel={key}
                          testID={`native-plugin-setting-${key}-switch`}
                          onValueChange={(value) => edit(key, String(value))}
                        />
                      </View>
                      {management.overriddenSettings.includes(key) ? (
                        <Text style={styles.rowDescription}>
                          {t("nativePlugin.details.settingOverride", {
                            defaultValue: "此工作区的配置覆盖仍优先；这里修改的是安装项自身的配置。",
                          })}
                        </Text>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        style={styles.resetButton}
                        disabled={busy}
                        onPress={() => {
                          setDeleted((previous) => new Set(previous).add(key));
                          setDirty((previous) => {
                            const next = new Set(previous);
                            next.delete(key);
                            return next;
                          });
                        }}
                      >
                        {t("nativePlugin.details.reset", {
                          defaultValue: "移除此配置值，使用环境或默认值",
                        })}
                      </Button>
                    </View>
                  ) : (
                    <View style={styles.settingBlock}>
                      <View style={styles.settingHeading}>
                        <Text style={styles.rowTitle}>{key}</Text>
                        {definition.description ? (
                          <Text style={styles.rowDescription}>{definition.description}</Text>
                        ) : null}
                      </View>
                      {management.overriddenSettings.includes(key) ? (
                        <Text style={styles.rowDescription}>
                          {t("nativePlugin.details.settingOverride", {
                            defaultValue: "此工作区的配置覆盖仍优先；这里修改的是安装项自身的配置。",
                          })}
                        </Text>
                      ) : null}
                      {definition.type === "enum" ? (
                        <View style={styles.enumRow}>
                          {definition.values?.map((value) => (
                            <Button
                              key={value}
                              size="sm"
                              variant={drafts[key] === value ? "default" : "outline"}
                              disabled={busy || deleted.has(key)}
                              onPress={() => edit(key, value)}
                            >
                              {value}
                            </Button>
                          ))}
                        </View>
                      ) : (
                        <FormTextInput
                          resetKey={`${resetVersion}:${deleted.has(key)}`}
                          initialValue={deleted.has(key) ? "" : (drafts[key] ?? "")}
                          editable={!busy && !deleted.has(key)}
                          onChangeText={(value) => edit(key, value)}
                        />
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        style={styles.resetButton}
                        disabled={busy}
                        onPress={() => {
                          setDeleted((previous) => new Set(previous).add(key));
                          setDirty((previous) => {
                            const next = new Set(previous);
                            next.delete(key);
                            return next;
                          });
                        }}
                      >
                        {t("nativePlugin.details.reset", {
                          defaultValue: "移除此配置值，使用环境或默认值",
                        })}
                      </Button>
                    </View>
                  )}
                </View>
              ))}
            </View>
          ) : null}
          {hasEditableConfig && !onSaveActionChange ? (
            <Button
              variant="default"
              disabled={saveDisabled}
              onPress={() => void save()}
              testID="native-plugin-save"
            >
              {saveLabel}
            </Button>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[4],
  },
  introHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  section: {
    gap: theme.spacing[3],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  sectionCount: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  listCard: {
    backgroundColor: theme.colors.surface0,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    overflow: "hidden",
  },
  featureRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  rowDivider: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  rowContent: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[0.5],
  },
  rowTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  rowDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  settingItem: {
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  settingBlock: {
    gap: theme.spacing[2],
  },
  settingHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  settingHeading: {
    gap: theme.spacing[1],
  },
  enumRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  resetButton: {
    alignSelf: "flex-start",
  },
}));
