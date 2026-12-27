import { useCallback, useMemo, useState, type ComponentProps } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react-native";
import {
  isTeamCodexModel,
  TeamWorkerSpeedSchema,
  type TeamWorkerProvider,
  type TeamWorkerSpeed,
} from "@omp-desktop/protocol/agent-team";
import type { AgentModelDefinition } from "@omp-desktop/protocol/agent-types";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import {
  MenuHint,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuSurface,
  MenuTextField,
  MenuTrigger,
  useMenuContext,
} from "@/components/ui/menu";
import { findModelByReference } from "@/provider-selection/model-catalog";
import { resolveOmpModelProviderNamespace } from "@/provider-selection/omp-model-provider";
import type { ProviderSelectionModelRow } from "@/provider-selection/provider-selection";
import { resolveDefaultModel } from "@/provider-selection/resolve-agent-form";
import type { Theme } from "@/styles/theme";

const ThemedChevronDown = withUnistyles(ChevronDown);
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const AGY_FALLBACK_THINKING_OPTIONS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "XHigh" },
] as const;

export interface TeamModelSelectionValue {
  provider: TeamWorkerProvider;
  modelId: string | null;
  thinkingOptionId?: string | null;
  accountId?: string;
}

export interface TeamAccountOption {
  id: string;
  label: string;
  plan: string | null;
  quotaSummary: string;
}

interface ProviderGroup {
  id: string;
  label: string;
  rows: ProviderSelectionModelRow[];
}

function groupOmpModels(rows: readonly ProviderSelectionModelRow[]): ProviderGroup[] {
  const groups = new Map<string, ProviderGroup>();
  for (const row of rows) {
    const id = resolveOmpModelProviderNamespace(row.modelId);
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else groups.set(id, { id, label: row.providerLabel || id, rows: [row] });
  }
  const result = [...groups.values()];
  const labelCounts = new Map<string, number>();
  for (const { label } of result) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  for (const group of result) {
    if ((labelCounts.get(group.label) ?? 0) > 1) group.label += ` (${group.id})`;
  }
  return result;
}

function formatTriggerLabel(input: {
  value: TeamModelSelectionValue;
  modelRows: ReadonlyMap<string, ProviderSelectionModelRow>;
  allowInherit: boolean;
  inheritLabel?: string;
  t: (key: string) => string;
}): string {
  const { value, modelRows, allowInherit, inheritLabel, t } = input;
  if (value.provider === "antigravity") {
    return value.modelId ? `agy · ${value.modelId}` : t("teamSetup.agyDefaultShort");
  }
  if (!value.modelId) {
    return allowInherit
      ? (inheritLabel ?? t("teamSetup.inheritLead"))
      : t("teamSetup.selectModelPlaceholder");
  }
  const found = modelRows.get(value.modelId);
  if (found?.modelLabel) return found.modelLabel;
  const slash = value.modelId.indexOf("/");
  return slash >= 0 ? value.modelId.slice(slash + 1) : value.modelId;
}

function ModelOptionRow({
  row,
  selected,
  onPick,
}: {
  row: ProviderSelectionModelRow;
  selected: boolean;
  onPick: (modelId: string) => void;
}) {
  const handleSelect = useCallback(() => onPick(row.modelId), [onPick, row.modelId]);
  const description =
    row.intelligenceScore !== undefined ? `Score ${row.intelligenceScore}` : undefined;
  return (
    <MenuItem
      selected={selected}
      description={description}
      onSelect={handleSelect}
      testID={`team-model-option-${row.modelId}`}
    >
      {row.modelLabel}
    </MenuItem>
  );
}

function ThinkingChoiceRow({
  thinkingOptionId,
  label,
  selected,
  testID,
  onPick,
}: {
  thinkingOptionId: string | null;
  label: string;
  selected: boolean;
  testID?: string;
  onPick: (thinkingOptionId: string | null) => void;
}) {
  const handleSelect = useCallback(() => onPick(thinkingOptionId), [onPick, thinkingOptionId]);
  return (
    <MenuItem selected={selected} onSelect={handleSelect} testID={testID}>
      {label}
    </MenuItem>
  );
}

function AgyModelOptionRow({
  option,
  selected,
  onPick,
}: {
  option: { id: string; label: string };
  selected: boolean;
  onPick: (modelId: string) => void;
}) {
  const handleSelect = useCallback(() => onPick(option.id), [onPick, option.id]);
  return (
    <MenuItem
      selected={selected}
      onSelect={handleSelect}
      testID={`team-model-agy-live-model-${option.id}`}
    >
      {option.label}
    </MenuItem>
  );
}

function AgyMenuItems({
  agyModels,
  selectedModelId,
  selectedThinkingOptionId,
  onPickModel,
  onPickThinking,
}: {
  agyModels: AgentModelDefinition[] | null;
  selectedModelId: string | null;
  selectedThinkingOptionId: string | null;
  onPickModel: (modelId: string) => void;
  onPickThinking: (thinkingOptionId: string | null) => void;
}) {
  const { t } = useTranslation();
  const hasModels = Boolean(agyModels?.length);
  const selectedModel = selectedModelId
    ? findModelByReference(agyModels, selectedModelId)
    : resolveDefaultModel(agyModels);
  const thinkingOptions = hasModels
    ? selectedModel?.thinkingOptions
    : AGY_FALLBACK_THINKING_OPTIONS;
  return (
    <>
      {agyModels?.map((option) => (
        <AgyModelOptionRow
          key={option.id}
          option={option}
          selected={selectedModelId !== null && selectedModel?.id === option.id}
          onPick={onPickModel}
        />
      ))}
      {hasModels && thinkingOptions?.length ? <MenuSeparator /> : null}
      {!hasModels ? (
        <ThinkingChoiceRow
          thinkingOptionId={null}
          label={t("teamSetup.antigravityThinkingDefault")}
          selected={selectedThinkingOptionId === null}
          testID="team-model-agy-choice-default"
          onPick={onPickThinking}
        />
      ) : null}
      {thinkingOptions?.map(({ id, label }) => (
        <ThinkingChoiceRow
          key={id}
          thinkingOptionId={id}
          label={`CLI · ${label}`}
          selected={selectedThinkingOptionId === id}
          testID={`team-model-agy-choice-${id}`}
          onPick={onPickThinking}
        />
      ))}
    </>
  );
}

function AgyCustomModelEntry({
  initialModelId,
  onCommit,
}: {
  initialModelId: string;
  onCommit: (modelId: string) => void;
}) {
  const { t } = useTranslation();
  const { setOpen } = useMenuContext("AgyCustomModelEntry");
  const [draft, setDraft] = useState(initialModelId);
  const handleSubmit = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onCommit(trimmed);
    setOpen(false);
  }, [draft, onCommit, setOpen]);

  return (
    <View style={styles.customFieldWrap}>
      <MenuTextField
        initialValue={initialModelId}
        onChangeText={setDraft}
        onSubmitEditing={handleSubmit}
        placeholder={t("teamSetup.antigravityModelPlaceholder")}
        testID="team-model-agy-custom-input"
      />
      {draft.trim().length > 0 ? (
        <MenuItem onSelect={handleSubmit} testID="team-model-agy-custom-apply">
          {t("teamSetup.agyCustomSubmit")}: {draft.trim()}
        </MenuItem>
      ) : null}
    </View>
  );
}

function OmpThinkingMenu({
  options,
  selectedId,
  disabled,
  triggerStyle,
  testID,
  onPick,
}: {
  options: NonNullable<ProviderSelectionModelRow["thinkingOptions"]>;
  selectedId: string | null;
  disabled: boolean;
  triggerStyle: ComponentProps<typeof MenuTrigger>["style"];
  testID?: string;
  onPick: (thinkingOptionId: string | null) => void;
}) {
  const { t } = useTranslation();
  const title = t("agentControls.thinking.title");
  const defaultLabel = t("providerSelection.defaultModel");
  const selected = options.find(({ id }) => id === selectedId);
  let label = selectedId === null ? defaultLabel : t("agentControls.thinking.unknown");
  if (selected) label = formatThinkingOptionLabel(selected);

  return (
    <MenuRoot compactMode="sheet">
      <MenuTrigger
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={t("agentControls.thinking.selectWithValue", { value: label })}
        style={triggerStyle}
        testID={testID ? `${testID}-thinking` : undefined}
      >
        <Text style={styles.triggerText} numberOfLines={1}>
          {title}: {label}
        </Text>
        <ThemedChevronDown size={14} uniProps={mutedIconProps} />
      </MenuTrigger>
      <MenuSurface
        side="bottom"
        align="end"
        offset={4}
        minWidth={210}
        maxHeight={360}
        scrollable
        sheetTitle={title}
      >
        <ThinkingChoiceRow
          selected={selectedId === null}
          thinkingOptionId={null}
          label={defaultLabel}
          onPick={onPick}
        />
        {options.map((option) => (
          <ThinkingChoiceRow
            key={option.id}
            selected={selectedId === option.id}
            thinkingOptionId={option.id}
            label={formatThinkingOptionLabel(option)}
            onPick={onPick}
          />
        ))}
      </MenuSurface>
    </MenuRoot>
  );
}

interface SpeedMenuProps {
  speed?: TeamWorkerSpeed;
  speedOptions?: readonly TeamWorkerSpeed[];
  onSelectSpeed?: (speed?: TeamWorkerSpeed) => void;
}

function SpeedChoice({
  speed,
  selected,
  disabled,
  onPick,
}: {
  speed?: TeamWorkerSpeed;
  selected: boolean;
  disabled: boolean;
  onPick: (speed?: TeamWorkerSpeed) => void;
}) {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => onPick(speed), [onPick, speed]);
  return (
    <MenuItem
      selected={selected}
      disabled={disabled}
      description={disabled ? t("teamSetup.speed.unsupported") : undefined}
      onSelect={handleSelect}
      testID={`team-speed-${speed ?? "default"}`}
    >
      {t(`teamSetup.speed.${speed ?? "default"}`)}
    </MenuItem>
  );
}

function WorkerSpeedMenu({
  speed,
  speedOptions,
  onSelectSpeed,
  disabled,
  triggerStyle,
  testID,
}: SpeedMenuProps & {
  disabled: boolean;
  triggerStyle: ComponentProps<typeof MenuTrigger>["style"];
  testID?: string;
}) {
  const { t } = useTranslation();
  if (!onSelectSpeed) return null;
  const title = t("teamSetup.speed.label");
  const label = `${title}: ${t(`teamSetup.speed.${speed ?? "default"}`)}`;
  return (
    <MenuRoot compactMode="sheet">
      <MenuTrigger
        disabled={disabled}
        accessibilityLabel={label}
        style={triggerStyle}
        testID={`${testID}-speed`}
      >
        <Text style={styles.triggerText} numberOfLines={1}>
          {label}
        </Text>
        <ThemedChevronDown size={14} uniProps={mutedIconProps} />
      </MenuTrigger>
      <MenuSurface
        side="bottom"
        align="end"
        offset={4}
        minWidth={240}
        maxWidth={300}
        maxHeight={360}
        scrollable
        sheetTitle={title}
      >
        <Text style={styles.speedDescription}>{t("teamSetup.speed.description")}</Text>
        <SpeedChoice selected={!speed} disabled={false} onPick={onSelectSpeed} />
        {TeamWorkerSpeedSchema.options.map((option) => (
          <SpeedChoice
            key={option}
            speed={option}
            selected={speed === option}
            disabled={!speedOptions?.includes(option)}
            onPick={onSelectSpeed}
          />
        ))}
      </MenuSurface>
    </MenuRoot>
  );
}

export function TeamModelDropdown({
  value,
  speed,
  speedOptions,
  onSelectSpeed,
  ompRows,
  modelRows,
  accountOptions,
  accountDisabled,
  allowInherit,
  inheritLabel,
  allowOmp = true,
  allowOmpThinking = false,
  allowAntigravity,
  antigravityHint,
  antigravityAvailable,
  agyModels = null,
  disabled,
  accessibilityLabel,
  testID,
  onOpen,
  onSelect,
}: SpeedMenuProps & {
  value: TeamModelSelectionValue;
  ompRows: readonly ProviderSelectionModelRow[];
  modelRows: ReadonlyMap<string, ProviderSelectionModelRow>;
  accountOptions?: readonly TeamAccountOption[];
  accountDisabled?: boolean;
  allowInherit: boolean;
  inheritLabel?: string;
  allowOmp?: boolean;
  allowOmpThinking?: boolean;
  allowAntigravity: boolean;
  antigravityHint?: string;
  antigravityAvailable: boolean;
  agyModels?: AgentModelDefinition[] | null;
  disabled: boolean;
  accessibilityLabel: string;
  testID?: string;
  onOpen?: () => void;
  onSelect: (next: TeamModelSelectionValue) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [providerDraft, setProviderDraft] = useState<{
    id: string;
    modelId: string | null;
    provider: TeamWorkerProvider;
  }>();

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) onOpen?.();
    },
    [onOpen],
  );

  const groups = useMemo(() => groupOmpModels(ompRows), [ompRows]);
  const activeGroup = groups.find((group) =>
    group.rows.some((row) => row.modelId === value.modelId),
  );
  const pendingGroup =
    providerDraft?.modelId === value.modelId && providerDraft?.provider === value.provider
      ? groups.find((group) => group.id === providerDraft.id)
      : undefined;
  const selectedGroup = pendingGroup ?? activeGroup;
  const isActiveSelection = selectedGroup === activeGroup;
  const triggerLabel = isActiveSelection
    ? formatTriggerLabel({ value, modelRows, allowInherit, inheritLabel, t })
    : t("teamSetup.selectModelPlaceholder");
  const isInheritActive = allowInherit && value.provider === "omp" && value.modelId === null;
  const isAgyActive = value.provider === "antigravity";
  const thinkingSuffix =
    isActiveSelection && (isAgyActive || value.modelId) && value.thinkingOptionId
      ? ` (${value.thinkingOptionId})`
      : "";
  const ompThinkingOptions =
    allowOmpThinking && isActiveSelection && !isAgyActive && value.modelId
      ? modelRows.get(value.modelId)?.thinkingOptions
      : undefined;
  const ompThinkingId = value.thinkingOptionId ?? null;
  const showAccount =
    accountOptions !== undefined &&
    isActiveSelection &&
    isTeamCodexModel(value.provider, value.modelId);
  const accountTitle = t("agentControls.features.oauthAccount.title");
  const automaticAccount = t("agentControls.quota.automatic");
  const selectedAccount = value.accountId
    ? accountOptions?.find(({ id }) => id === value.accountId)
    : undefined;
  const accountLabel =
    selectedAccount?.label ??
    (value.accountId ? t("teamSetup.accountUnavailable") : automaticAccount);
  const accountAccessibilityLabel = selectedAccount
    ? `${accountTitle}: ${accountLabel} · ${selectedAccount.quotaSummary}`
    : `${accountTitle}: ${accountLabel}`;

  const handleSelectAccount = (accountId?: string) => {
    if (accountId !== value.accountId) onSelect({ ...value, accountId });
  };

  const handleSelectInherit = useCallback(() => {
    setProviderDraft(undefined);
    onSelect({ provider: "omp", modelId: null, thinkingOptionId: null });
  }, [onSelect]);

  const handleSelectOmpModel = useCallback(
    (modelId: string) => {
      setProviderDraft(undefined);
      onSelect({
        provider: "omp",
        modelId,
        thinkingOptionId:
          allowOmpThinking && value.provider === "omp" && value.modelId === modelId
            ? ompThinkingId
            : null,
        accountId:
          isTeamCodexModel(value.provider, value.modelId) && isTeamCodexModel("omp", modelId)
            ? value.accountId
            : undefined,
      });
    },
    [allowOmpThinking, ompThinkingId, onSelect, value.accountId, value.modelId, value.provider],
  );

  const handleSelectOmpThinking = useCallback(
    (thinkingOptionId: string | null) => onSelect({ ...value, thinkingOptionId }),
    [onSelect, value],
  );

  const handleSelectAgyThinking = useCallback(
    (thinkingOptionId: string | null) => {
      onSelect({
        provider: "antigravity",
        modelId: value.provider === "antigravity" ? (value.modelId ?? null) : null,
        thinkingOptionId,
      });
    },
    [onSelect, value.modelId, value.provider],
  );

  const handleSelectAgyModel = useCallback(
    (modelId: string) => {
      const currentThinking = isAgyActive ? (value.thinkingOptionId ?? null) : null;
      const nextModel = findModelByReference(agyModels, modelId);
      const keepThinking = nextModel
        ? nextModel.thinkingOptions?.some(({ id }) => id === currentThinking)
        : modelId === value.modelId;
      onSelect({
        provider: "antigravity",
        modelId,
        thinkingOptionId: keepThinking ? currentThinking : null,
      });
    },
    [agyModels, isAgyActive, onSelect, value.modelId, value.thinkingOptionId],
  );

  const triggerStyle = useCallback(
    ({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
      styles.trigger,
      hovered ? styles.triggerHovered : null,
      pressed || open ? styles.triggerOpen : null,
      disabled ? styles.triggerDisabled : null,
    ],
    [disabled, open],
  );

  return (
    <View style={styles.controls}>
      <MenuRoot
        onOpenChange={(nextOpen) => {
          if (nextOpen) onOpen?.();
        }}
        compactMode="sheet"
      >
        <MenuTrigger
          disabled={disabled}
          accessibilityLabel={t("teamSetup.selectProvider")}
          style={triggerStyle}
          testID={testID ? `${testID}-provider` : undefined}
        >
          <Text style={styles.triggerText} numberOfLines={1}>
            {pendingGroup?.label ??
              (isAgyActive ? t("teamSetup.engineAntigravity") : selectedGroup?.label) ??
              (isInheritActive
                ? (inheritLabel ?? t("teamSetup.inheritLead"))
                : t("teamSetup.selectProvider"))}
          </Text>
          <ThemedChevronDown size={14} uniProps={mutedIconProps} />
        </MenuTrigger>
        <MenuSurface side="bottom" align="end" offset={4} minWidth={210} maxHeight={360} scrollable>
          {allowInherit ? (
            <MenuItem
              selected={isInheritActive && !pendingGroup}
              onSelect={handleSelectInherit}
              testID={testID ? `${testID}-inherit` : undefined}
            >
              {inheritLabel ?? t("teamSetup.inheritLead")}
            </MenuItem>
          ) : null}
          {allowAntigravity ? (
            <MenuItem
              selected={isAgyActive && !pendingGroup}
              onSelect={() => {
                setProviderDraft(undefined);
                if (!isAgyActive) handleSelectAgyThinking(null);
              }}
            >
              {t("teamSetup.engineAntigravity")}
            </MenuItem>
          ) : null}
          {allowOmp
            ? groups.map((group) => (
                <MenuItem
                  key={group.id}
                  selected={selectedGroup === group && (!isAgyActive || Boolean(pendingGroup))}
                  onSelect={() =>
                    setProviderDraft({
                      id: group.id,
                      modelId: value.modelId,
                      provider: value.provider,
                    })
                  }
                >
                  {group.label}
                </MenuItem>
              ))
            : null}
          {allowOmp && groups.length === 0 ? (
            <MenuHint>{t("teamSetup.noModelsAvailable")}</MenuHint>
          ) : null}
        </MenuSurface>
      </MenuRoot>
      <MenuRoot open={open} onOpenChange={handleOpenChange} compactMode="sheet">
        <MenuTrigger
          disabled={disabled || (!selectedGroup && !isAgyActive)}
          accessibilityRole="button"
          accessibilityLabel={`${accessibilityLabel}: ${triggerLabel}${thinkingSuffix}`}
          style={triggerStyle}
          testID={testID}
        >
          <View style={styles.modelLabel}>
            <Text
              style={[
                styles.modelLabelText,
                isAgyActive ? styles.triggerTextAgy : null,
                !value.modelId && !allowInherit ? styles.triggerPlaceholder : null,
              ]}
              numberOfLines={1}
            >
              {triggerLabel}
            </Text>
            {thinkingSuffix ? (
              <Text
                style={[styles.modelLabelText, isAgyActive && styles.triggerTextAgy]}
                numberOfLines={1}
              >
                {thinkingSuffix}
              </Text>
            ) : null}
          </View>
          <ThemedChevronDown size={14} uniProps={mutedIconProps} />
        </MenuTrigger>

        <MenuSurface
          side="bottom"
          align="end"
          offset={4}
          minWidth={210}
          maxWidth={280}
          maxHeight={360}
          scrollable
          sheetTitle={accessibilityLabel}
          testID={testID ? `${testID}-menu` : undefined}
        >
          {isAgyActive && !pendingGroup ? (
            <>
              <AgyMenuItems
                agyModels={agyModels}
                selectedModelId={value.modelId}
                selectedThinkingOptionId={value.thinkingOptionId ?? null}
                onPickModel={handleSelectAgyModel}
                onPickThinking={handleSelectAgyThinking}
              />
              {!agyModels?.length ? (
                <>
                  <MenuSeparator />
                  <AgyCustomModelEntry
                    initialModelId={isAgyActive ? (value.modelId ?? "") : ""}
                    onCommit={handleSelectAgyModel}
                  />
                </>
              ) : null}
              <MenuHint>
                {antigravityAvailable
                  ? (antigravityHint ??
                    t(allowInherit ? "teamSetup.antigravityHint" : "teamSetup.antigravityLeadHint"))
                  : t("teamSetup.antigravityUnavailable")}
              </MenuHint>
            </>
          ) : null}

          {(!isAgyActive || pendingGroup) &&
            selectedGroup?.rows.map((row) => (
              <ModelOptionRow
                key={row.modelId}
                row={row}
                selected={value.provider === "omp" && value.modelId === row.modelId}
                onPick={handleSelectOmpModel}
              />
            ))}
        </MenuSurface>
      </MenuRoot>
      {ompThinkingOptions?.length ? (
        <OmpThinkingMenu
          options={ompThinkingOptions}
          selectedId={ompThinkingId}
          disabled={disabled}
          triggerStyle={triggerStyle}
          testID={testID}
          onPick={handleSelectOmpThinking}
        />
      ) : null}
      <WorkerSpeedMenu
        speed={speed}
        speedOptions={speedOptions}
        onSelectSpeed={onSelectSpeed}
        disabled={disabled || !isActiveSelection || speedOptions === undefined}
        triggerStyle={triggerStyle}
        testID={testID}
      />
      {showAccount ? (
        <MenuRoot compactMode="sheet">
          <MenuTrigger
            disabled={disabled || accountDisabled}
            accessibilityLabel={accountAccessibilityLabel}
            style={triggerStyle}
            testID={testID ? `${testID}-account` : undefined}
          >
            <View style={styles.accountTriggerContent}>
              <Text style={styles.triggerText} numberOfLines={1}>
                {accountLabel}
              </Text>
              {selectedAccount ? (
                <Text style={styles.accountQuotaText}>{selectedAccount.quotaSummary}</Text>
              ) : null}
            </View>
            <ThemedChevronDown size={14} uniProps={mutedIconProps} />
          </MenuTrigger>
          <MenuSurface
            side="bottom"
            align="end"
            offset={4}
            minWidth={210}
            maxWidth={280}
            maxHeight={360}
            scrollable
            sheetTitle={accountTitle}
          >
            <MenuItem
              selected={!value.accountId}
              onSelect={() => handleSelectAccount()}
              testID={testID ? `${testID}-account-automatic` : undefined}
            >
              {automaticAccount}
            </MenuItem>
            {accountOptions.map(({ id, label, plan, quotaSummary }) => (
              <MenuItem
                key={id}
                selected={value.accountId === id}
                description={plan ? `${quotaSummary} · ${plan}` : quotaSummary}
                onSelect={() => handleSelectAccount(id)}
                testID={testID ? `${testID}-account-${id}` : undefined}
              >
                {label}
              </MenuItem>
            ))}
          </MenuSurface>
        </MenuRoot>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  speedDescription: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  controls: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  trigger: {
    flex: 1,
    minWidth: 0,
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  triggerHovered: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
  },
  triggerOpen: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface1,
  },
  triggerDisabled: {
    opacity: 0.55,
  },
  triggerText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  modelLabel: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[1],
  },
  modelLabelText: {
    maxWidth: "100%",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  accountTriggerContent: {
    flex: 1,
    minWidth: 0,
    paddingVertical: theme.spacing[1],
  },
  accountQuotaText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  triggerTextAgy: {
    color: theme.colors.accent,
    fontWeight: theme.fontWeight.medium,
  },
  triggerPlaceholder: {
    color: theme.colors.foregroundMuted,
  },
  customFieldWrap: {
    paddingHorizontal: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    gap: theme.spacing[1],
  },
}));
