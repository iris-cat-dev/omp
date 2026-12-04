import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  ProxyPolicySchema,
  type ProxyPolicy,
  type ProxyRoute,
} from "@omp-desktop/protocol/provider-config";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";

const COPY = "settings.host.orchestration.proxy";
const DIRECT_POLICY: ProxyPolicy = { enabled: false };
const CONNECTION_MODES = ["direct", "proxy"] as const;
const PROVIDER_MODES = ["inherit", ...CONNECTION_MODES] as const;
type ConnectionMode = (typeof CONNECTION_MODES)[number];
type ProviderMode = (typeof PROVIDER_MODES)[number];

const chevronProps = (theme: Theme) => ({
  size: theme.iconSize.sm,
  color: theme.colors.foregroundMuted,
});
const ThemedChevronDown = withUnistyles(ChevronDown, chevronProps);
const ThemedChevronUp = withUnistyles(ChevronUp, chevronProps);
const EXPANDED = { expanded: true };
const COLLAPSED = { expanded: false };
const advancedTriggerStyle = ({ hovered }: PressableStateCallbackType) => [
  settingsStyles.row,
  hovered && styles.hover,
];

function ProxyAddressField({
  url,
  onChange,
  issue,
  disabled,
  testID,
}: {
  url: string;
  onChange: (url: string) => void;
  issue: boolean;
  disabled: boolean;
  testID: string;
}) {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);
  const toggleVisibility = useCallback(() => setRevealed((current) => !current), []);
  const label = t(`${COPY}.accessibilityLabel`);
  const revealLabel = t(`${COPY}.${revealed ? "hideAddress" : "showAddress"}`);
  return (
    <View style={styles.fieldGroup}>
      <View style={styles.addressHeading}>
        <Text style={styles.label}>{label}</Text>
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={`${revealLabel}: ${label}`}
          onPress={toggleVisibility}
          testID={`${testID}-visibility`}
        >
          {revealLabel}
        </Button>
      </View>
      <FormTextInput
        initialValue={url}
        onChangeText={onChange}
        placeholder={t(`${COPY}.placeholder`)}
        accessibilityLabel={label}
        secureTextEntry={!revealed}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        editable={!disabled}
        testID={testID}
      />
      <Text style={issue && url.trim() ? styles.error : styles.hint}>
        {t(`${COPY}.${issue && url.trim() ? "invalidAddress" : "addressHint"}`)}
      </Text>
    </View>
  );
}

function ConnectionChoice({
  mode,
  selected,
  disabled,
  onChange,
  testID,
}: {
  mode: ConnectionMode;
  selected: boolean;
  disabled: boolean;
  onChange: (mode: ConnectionMode) => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const label = t(`${COPY}.${mode}`);
  const select = useCallback(() => onChange(mode), [mode, onChange]);
  const state = useMemo(() => ({ checked: selected, disabled }), [selected, disabled]);
  const choiceStyle = useCallback(
    ({ hovered }: PressableStateCallbackType) => [
      styles.choice,
      hovered && !disabled && styles.hover,
      selected && styles.selected,
    ],
    [disabled, selected],
  );
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={state}
      aria-checked={selected}
      disabled={disabled}
      onPress={select}
      style={choiceStyle}
      testID={`${testID}-default-${mode}`}
    >
      <View style={[styles.radio, selected && styles.radioSelected]}>
        {selected ? <View style={styles.radioDot} /> : null}
      </View>
      <Text style={styles.choiceLabel}>{label}</Text>
    </Pressable>
  );
}

function ProviderRouteRow({
  label,
  hint,
  route,
  previous,
  onChange,
  invalid,
  disabled,
  testID,
}: {
  label: string;
  hint?: string;
  route: ProxyRoute | undefined;
  previous: ProxyRoute | undefined;
  onChange: (label: string, route: ProxyRoute | undefined) => void;
  invalid: boolean;
  disabled: boolean;
  testID: string;
}) {
  const { t } = useTranslation();
  const mode = route?.mode ?? "inherit";
  const options = useMemo(
    () =>
      PROVIDER_MODES.map((value) => ({
        id: value,
        value,
        label: t(`${COPY}.${value}`),
      })),
    [t],
  );
  const changeMode = useCallback(
    (value: ProviderMode) => {
      if (value === mode) return;
      if (value === "inherit") onChange(label, undefined);
      else if (value === "direct") onChange(label, { mode: value });
      else onChange(label, previous?.mode === "proxy" ? previous : { mode: value, url: "" });
    },
    [label, mode, onChange, previous],
  );
  const changeAddress = useCallback(
    (url: string) => onChange(label, { mode: "proxy", url }),
    [label, onChange],
  );
  return (
    <View style={styles.providerRow}>
      <View style={styles.providerHeading}>
        <Text style={[styles.label, styles.providerLabel]}>{label}</Text>
        <View style={styles.providerControl}>
          <SelectField<ProviderMode>
            label={label}
            value={mode}
            selectedDisplay={options.find((option) => option.value === mode) ?? null}
            options={options}
            placeholder={t(`${COPY}.inherit`)}
            emptyText={t(`${COPY}.inherit`)}
            onChange={changeMode}
            disabled={disabled}
            size="sm"
            field={false}
            triggerTestID={testID}
          />
        </View>
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      {route?.mode === "proxy" ? (
        <ProxyAddressField
          url={route.url}
          onChange={changeAddress}
          issue={invalid}
          disabled={disabled}
          testID={`${testID}-url`}
        />
      ) : null}
    </View>
  );
}

function ProxyAdvancedSettings({
  serverId,
  draft,
  policy,
  open,
  toggle,
  onProviderChange,
  onAntigravityChange,
  onBypassChange,
  invalidProviders,
  invalidAntigravity,
  disabled,
  testID,
}: {
  serverId: string;
  draft: ProxyPolicy;
  policy: ProxyPolicy;
  open: boolean;
  toggle: () => void;
  onProviderChange: (id: string, route: ProxyRoute | undefined) => void;
  onAntigravityChange: (label: string, route: ProxyRoute | undefined) => void;
  onBypassChange: (value: string) => void;
  invalidProviders: ReadonlySet<PropertyKey>;
  invalidAntigravity: boolean;
  disabled: boolean;
  testID: string;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const management = useFetchQuery({
    queryKey: ["ompProxyModelProviders", serverId],
    queryFn: async () => {
      if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
      const result = await client.getOmpProviderManagement();
      return result.providerModels.map(({ id }) => id);
    },
    dataShape: "value",
    staleTimeMs: 0,
    enabled: Boolean(client && open),
  });
  const overrideIds = Object.keys(draft.providers ?? {});
  const overrideCount = overrideIds.length + Number(draft.antigravity !== undefined);
  const bypassCount = draft.noProxy?.length ?? 0;
  const providerIds = open ? [...new Set([...overrideIds, ...(management.data ?? [])])].sort() : [];
  let status = null;
  if (management.isLoading) status = t("settings.loading");
  else if (management.isError) status = t(`${COPY}.providersUnavailable`);
  const DisclosureIcon = open ? ThemedChevronUp : ThemedChevronDown;
  return (
    <View style={settingsStyles.card}>
      <Pressable
        style={advancedTriggerStyle}
        accessibilityRole="button"
        accessibilityLabel={t(`${COPY}.advanced`)}
        accessibilityState={open ? EXPANDED : COLLAPSED}
        onPress={toggle}
        testID={`${testID}-advanced`}
      >
        <View style={settingsStyles.rowContent}>
          <Text style={styles.title}>{t(`${COPY}.advanced`)}</Text>
          <Text style={settingsStyles.rowHint}>{t(`${COPY}.advancedHint`)}</Text>
          {!open && (overrideCount > 0 || bypassCount > 0) ? (
            <Text style={settingsStyles.rowHint}>
              {t(`${COPY}.advancedSummary`, { providers: overrideCount, hosts: bypassCount })}
            </Text>
          ) : null}
        </View>
        <DisclosureIcon />
      </Pressable>
      {open ? (
        <View style={[styles.body, settingsStyles.rowBorder]}>
          <ProviderRouteRow
            label="Antigravity CLI"
            hint={t(`${COPY}.antigravityHint`)}
            route={draft.antigravity}
            previous={policy.antigravity}
            onChange={onAntigravityChange}
            invalid={invalidAntigravity}
            disabled={disabled}
            testID={`${testID}-antigravity`}
          />
          {providerIds.length > 0 || status ? (
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>{t(`${COPY}.providerRoutes`)}</Text>
              {status ? <Text style={styles.hint}>{status}</Text> : null}
              {providerIds.map((id) => (
                <ProviderRouteRow
                  key={id}
                  label={id}
                  route={draft.providers?.[id]}
                  previous={policy.providers?.[id]}
                  onChange={onProviderChange}
                  invalid={invalidProviders.has(id)}
                  disabled={disabled}
                  testID={`${testID}-provider-${id}`}
                />
              ))}
            </View>
          ) : null}
          <Field label={t(`${COPY}.noProxy`)} hint={t(`${COPY}.noProxyHint`)}>
            <FormTextInput
              initialValue={draft.noProxy?.join(", ") ?? ""}
              onChangeText={onBypassChange}
              accessibilityLabel={t(`${COPY}.noProxy`)}
              editable={!disabled}
              autoCapitalize="none"
              autoCorrect={false}
              testID={`${testID}-no-proxy`}
            />
          </Field>
        </View>
      ) : null}
    </View>
  );
}

interface EditorProps {
  serverId: string;
  policy: ProxyPolicy | undefined;
  onSave: (policy: ProxyPolicy) => Promise<void>;
  testID: string;
}

export function ProxyPolicyEditor({ onSave, ...props }: EditorProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);
  const toggleAdvanced = useCallback(() => setAdvancedOpen((current) => !current), []);
  const discard = useCallback(() => {
    setSaved(false);
    setRevision((current) => current + 1);
  }, []);
  const save = useCallback(
    async (policy: ProxyPolicy) => {
      await onSave(policy);
      setSaved(true);
    },
    [onSave],
  );
  return (
    <ProxyPolicyEditorForm
      key={JSON.stringify([props.policy, revision])}
      {...props}
      advancedOpen={advancedOpen}
      toggleAdvanced={toggleAdvanced}
      saved={saved}
      onDiscard={discard}
      onSave={save}
    />
  );
}

function ProxyPolicyEditorForm({
  serverId,
  policy = DIRECT_POLICY,
  onSave,
  testID,
  advancedOpen,
  toggleAdvanced,
  saved,
  onDiscard,
}: EditorProps & {
  advancedOpen: boolean;
  toggleAdvanced: () => void;
  saved: boolean;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(policy);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const { parsed, invalidDefault, invalidAntigravity, invalidProviders, invalidAdvanced } =
    useMemo(() => {
      const result = ProxyPolicySchema.safeParse(draft);
      const issues = result.error?.issues ?? [];
      const invalidAgyRoute = issues.some(({ path }) => path[0] === "antigravity");
      const invalidProviderRoutes = new Set(
        issues.flatMap(({ path }) =>
          path[0] === "providers" && typeof path[1] === "string" ? [path[1]] : [],
        ),
      );
      return {
        parsed: result,
        invalidDefault: issues.some(({ path }) => path[0] === "default"),
        invalidAntigravity: invalidAgyRoute,
        invalidProviders: invalidProviderRoutes,
        invalidAdvanced: invalidAgyRoute || invalidProviderRoutes.size > 0,
      };
    }, [draft]);
  const changed = JSON.stringify(draft) !== JSON.stringify(policy);
  const defaultMode = draft.default?.mode ?? "direct";
  let feedback = saved && !changed ? "saved" : "saveHint";
  if (!parsed.success)
    feedback = invalidAdvanced && !advancedOpen ? "invalidAdvanced" : "needsAddress";

  const setEnabled = useCallback(
    (enabled: boolean) => setDraft((current) => ({ ...current, enabled })),
    [],
  );
  const setDefaultMode = useCallback(
    (mode: ConnectionMode) => {
      if (mode === defaultMode) return;
      const previous = policy.default;
      setDraft((current) => {
        const next = { ...current };
        if (previous?.mode === mode) next.default = previous;
        else if (mode === "proxy") next.default = { mode, url: "" };
        else delete next.default;
        return next;
      });
    },
    [defaultMode, policy.default],
  );
  const setDefaultAddress = useCallback((url: string) => {
    setDraft((current) => ({ ...current, default: { mode: "proxy", url } }));
  }, []);
  const setProviderRoute = useCallback((id: string, route: ProxyRoute | undefined) => {
    setDraft((current) => {
      const providers = { ...current.providers, ...(route ? { [id]: route } : {}) };
      if (!route) delete providers[id];
      const next = { ...current };
      if (Object.keys(providers).length) next.providers = providers;
      else delete next.providers;
      return next;
    });
  }, []);
  const setAntigravityRoute = useCallback((_label: string, route: ProxyRoute | undefined) => {
    setDraft((current) => {
      const next = { ...current };
      if (route) next.antigravity = route;
      else delete next.antigravity;
      return next;
    });
  }, []);
  const setBypass = useCallback((text: string) => {
    const noProxy = text
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    setDraft((current) => {
      const next = { ...current };
      if (noProxy.length) next.noProxy = noProxy;
      else delete next.noProxy;
      return next;
    });
  }, []);

  const save = useCallback(async () => {
    if (!parsed.success) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      await onSave(parsed.data);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }, [onSave, parsed]);

  return (
    <View style={styles.editor} testID={testID}>
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={styles.title}>{t(`${COPY}.enabled`)}</Text>
            <Text style={settingsStyles.rowHint}>
              {t(`${COPY}.${draft.enabled ? "hint" : "offHint"}`)}
            </Text>
          </View>
          <Switch
            value={draft.enabled}
            onValueChange={setEnabled}
            disabled={saving}
            accessibilityLabel={t(`${COPY}.enabled`)}
            testID={`${testID}-switch`}
          />
        </View>
        {draft.enabled || invalidDefault ? (
          <View style={[styles.body, settingsStyles.rowBorder]}>
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>{t(`${COPY}.defaultRoute`)}</Text>
              <Text style={styles.hint}>{t(`${COPY}.defaultHint`)}</Text>
            </View>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={t(`${COPY}.defaultRoute`)}
              style={styles.choices}
            >
              {CONNECTION_MODES.map((mode) => (
                <ConnectionChoice
                  key={mode}
                  mode={mode}
                  selected={defaultMode === mode}
                  disabled={saving}
                  onChange={setDefaultMode}
                  testID={testID}
                />
              ))}
            </View>
            {draft.default?.mode === "proxy" ? (
              <ProxyAddressField
                url={draft.default.url}
                onChange={setDefaultAddress}
                issue={invalidDefault}
                disabled={saving}
                testID={`${testID}-default-url`}
              />
            ) : null}
          </View>
        ) : null}
      </View>

      <ProxyAdvancedSettings
        serverId={serverId}
        draft={draft}
        policy={policy}
        open={advancedOpen}
        toggle={toggleAdvanced}
        onProviderChange={setProviderRoute}
        onAntigravityChange={setAntigravityRoute}
        onBypassChange={setBypass}
        invalidProviders={invalidProviders}
        invalidAntigravity={invalidAntigravity}
        disabled={saving}
        testID={testID}
      />

      {saveFailed ? <Alert variant="error" title={t(`${COPY}.saveError`)} /> : null}
      <View style={styles.footer}>
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.hint, styles.footerHint, !parsed.success && styles.error]}
        >
          {t(`${COPY}.${feedback}`)}
        </Text>
        <View style={styles.actions}>
          {changed ? (
            <Button
              variant="ghost"
              size="sm"
              onPress={onDiscard}
              disabled={saving}
              testID={`${testID}-discard`}
            >
              {t(`${COPY}.discard`)}
            </Button>
          ) : null}
          <Button
            size="sm"
            onPress={save}
            disabled={!changed || !parsed.success || saving}
            loading={saving}
            testID={`${testID}-save`}
          >
            {t(`${COPY}.${saving ? "saving" : "save"}`)}
          </Button>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  editor: { gap: theme.spacing[3] },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  body: { padding: theme.spacing[4], gap: theme.spacing[4] },
  fieldGroup: { gap: theme.spacing[1] },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  choice: {
    flexGrow: 1,
    flexBasis: "42%",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
  },
  choiceLabel: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  hover: { backgroundColor: theme.colors.surface2 },
  selected: { borderColor: theme.colors.accent, backgroundColor: theme.colors.surface2 },
  radio: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  radioSelected: { borderColor: theme.colors.accent },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.accent },
  addressHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  providerRow: { gap: theme.spacing[2], paddingTop: theme.spacing[2] },
  providerHeading: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  providerLabel: { flex: 1, minWidth: 0 },
  providerControl: { width: "54%", maxWidth: 220 },
  footer: {
    paddingHorizontal: theme.spacing[1],
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  footerHint: { flexGrow: 1, flexShrink: 1 },
  actions: { flexDirection: "row", gap: theme.spacing[2], marginStart: "auto" },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
