import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react-native";
import type { TeamWorkerProvider } from "@omp-desktop/protocol/agent-team";
import {
  MenuHint,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuSubTrigger,
  MenuSurface,
  MenuTextField,
  MenuTrigger,
  useMenuContext,
  type MenuPageDefinition,
} from "@/components/ui/menu";
import type { ProviderSelectionModelRow } from "@/provider-selection/provider-selection";
import type { Theme } from "@/styles/theme";

const ThemedChevronDown = withUnistyles(ChevronDown);
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const AGY_THINKING_CHOICES = [
  { id: null, labelKey: "teamSetup.antigravityDefault" },
  { id: "low", label: "CLI · Low" },
  { id: "medium", label: "CLI · Medium" },
  { id: "high", label: "CLI · High" },
] as const;

export interface TeamModelSelectionValue {
  provider: TeamWorkerProvider;
  modelId: string | null;
  thinkingOptionId?: string | null;
}

interface ProviderGroup {
  id: string;
  label: string;
  rows: ProviderSelectionModelRow[];
}

function groupOmpModels(rows: readonly ProviderSelectionModelRow[]): ProviderGroup[] {
  const byLabel = new Map<string, ProviderSelectionModelRow[]>();
  for (const row of rows) {
    const label = row.providerLabel || "OMP";
    const list = byLabel.get(label);
    if (list) list.push(row);
    else byLabel.set(label, [row]);
  }
  return [...byLabel.entries()].map(([label, groupRows], index) => ({
    id: `omp-group-${index}`,
    label,
    rows: groupRows,
  }));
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
    const base = value.modelId ? `agy · ${value.modelId}` : t("teamSetup.agyDefaultShort");
    return value.thinkingOptionId ? `${base} (${value.thinkingOptionId})` : base;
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

function AgyChoiceRow({
  thinkingOptionId,
  label,
  selected,
  onPick,
}: {
  thinkingOptionId: string | null;
  label: string;
  selected: boolean;
  onPick: (thinkingOptionId: string | null) => void;
}) {
  const handleSelect = useCallback(() => onPick(thinkingOptionId), [onPick, thinkingOptionId]);
  return (
    <MenuItem
      selected={selected}
      onSelect={handleSelect}
      testID={`team-model-agy-choice-${thinkingOptionId ?? "default"}`}
    >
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
  agyModelOptions,
  agyThinkingOptions,
  isAgyActive,
  selectedModelId,
  selectedThinkingOptionId,
  requireNullModelForDefaultThinking,
  onPickModel,
  onPickThinking,
}: {
  agyModelOptions?: readonly { id: string; label: string }[];
  agyThinkingOptions?: readonly { id: string; label: string }[];
  isAgyActive: boolean;
  selectedModelId: string | null;
  selectedThinkingOptionId: string | null;
  requireNullModelForDefaultThinking: boolean;
  onPickModel: (modelId: string) => void;
  onPickThinking: (thinkingOptionId: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {agyModelOptions && agyModelOptions.length > 0 ? (
        <>
          {agyModelOptions.map((option) => (
            <AgyModelOptionRow
              key={`agy-model-${option.id}`}
              option={option}
              selected={isAgyActive && selectedModelId === option.id}
              onPick={onPickModel}
            />
          ))}
          <MenuSeparator />
        </>
      ) : null}
      {agyThinkingOptions && agyThinkingOptions.length > 0
        ? agyThinkingOptions.map((option) => (
            <AgyChoiceRow
              key={`agy-thinking-${option.id}`}
              thinkingOptionId={option.id}
              label={`CLI · ${option.label}`}
              selected={isAgyActive && selectedThinkingOptionId === option.id}
              onPick={onPickThinking}
            />
          ))
        : AGY_THINKING_CHOICES.map((choice) => (
            <AgyChoiceRow
              key={choice.id ?? "default"}
              thinkingOptionId={choice.id}
              label={"labelKey" in choice ? t(choice.labelKey) : choice.label}
              selected={
                isAgyActive &&
                (!requireNullModelForDefaultThinking || selectedModelId === null) &&
                selectedThinkingOptionId === choice.id
              }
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

export function TeamModelDropdown({
  value,
  ompRows,
  modelRows,
  allowInherit,
  inheritLabel,
  allowOmp = true,
  allowAntigravity,
  antigravityHint,
  antigravityAvailable,
  agyModelOptions,
  agyThinkingOptions,
  disabled,
  subSide = "left",
  accessibilityLabel,
  testID,
  onOpen,
  onSelect,
}: {
  value: TeamModelSelectionValue;
  ompRows: readonly ProviderSelectionModelRow[];
  modelRows: ReadonlyMap<string, ProviderSelectionModelRow>;
  allowInherit: boolean;
  inheritLabel?: string;
  allowOmp?: boolean;
  allowAntigravity: boolean;
  antigravityHint?: string;
  antigravityAvailable: boolean;
  agyModelOptions?: readonly { id: string; label: string }[];
  agyThinkingOptions?: readonly { id: string; label: string }[];
  disabled: boolean;
  subSide?: "left" | "right";
  accessibilityLabel: string;
  testID?: string;
  onOpen?: () => void;
  onSelect: (next: TeamModelSelectionValue) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) onOpen?.();
    },
    [onOpen],
  );

  const groups = useMemo(() => groupOmpModels(ompRows), [ompRows]);
  const triggerLabel = formatTriggerLabel({ value, modelRows, allowInherit, inheritLabel, t });
  const isInheritActive = allowInherit && value.provider === "omp" && value.modelId === null;
  const isAgyActive = value.provider === "antigravity";

  const handleSelectInherit = useCallback(() => {
    onSelect({ provider: "omp", modelId: null, thinkingOptionId: null });
  }, [onSelect]);

  const handleSelectOmpModel = useCallback(
    (modelId: string) => {
      onSelect({ provider: "omp", modelId, thinkingOptionId: null });
    },
    [onSelect],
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

  const handleCommitAgyCustom = useCallback(
    (modelId: string) => {
      onSelect({
        provider: "antigravity",
        modelId,
        thinkingOptionId:
          value.provider === "antigravity" ? (value.thinkingOptionId ?? null) : null,
      });
    },
    [onSelect, value.provider, value.thinkingOptionId],
  );

  const pages = useMemo<MenuPageDefinition[]>(() => {
    const result: MenuPageDefinition[] = [];
    if (allowAntigravity) {
      result.push({
        id: "antigravity",
        title: t("teamSetup.engineAntigravity"),
        content: (
          <>
            <AgyMenuItems
              agyModelOptions={agyModelOptions}
              agyThinkingOptions={agyThinkingOptions}
              isAgyActive={isAgyActive}
              selectedModelId={value.modelId}
              selectedThinkingOptionId={value.thinkingOptionId ?? null}
              requireNullModelForDefaultThinking
              onPickModel={handleCommitAgyCustom}
              onPickThinking={handleSelectAgyThinking}
            />
            <MenuSeparator />
            <AgyCustomModelEntry
              initialModelId={isAgyActive ? (value.modelId ?? "") : ""}
              onCommit={handleCommitAgyCustom}
            />
            <MenuHint>
              {antigravityAvailable
                ? (antigravityHint ??
                  t(allowInherit ? "teamSetup.antigravityHint" : "teamSetup.antigravityLeadHint"))
                : t("teamSetup.antigravityUnavailable")}
            </MenuHint>
          </>
        ),
      });
    }
    for (const group of groups) {
      result.push({
        id: group.id,
        title: group.label,
        content: (
          <>
            {group.rows.map((row) => (
              <ModelOptionRow
                key={row.modelId}
                row={row}
                selected={value.provider === "omp" && value.modelId === row.modelId}
                onPick={handleSelectOmpModel}
              />
            ))}
          </>
        ),
      });
    }
    return result;
  }, [
    agyModelOptions,
    agyThinkingOptions,
    antigravityHint,
    allowAntigravity,
    allowInherit,
    antigravityAvailable,
    groups,
    handleCommitAgyCustom,
    handleSelectAgyThinking,
    handleSelectOmpModel,
    isAgyActive,
    t,
    value.modelId,
    value.provider,
    value.thinkingOptionId,
  ]);

  const agySummaryValue = useMemo(() => {
    if (!isAgyActive) return undefined;
    if (value.modelId) return value.modelId;
    return value.thinkingOptionId ?? t("teamSetup.antigravityThinkingDefault");
  }, [isAgyActive, t, value.modelId, value.thinkingOptionId]);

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
    <MenuRoot open={open} onOpenChange={handleOpenChange} compactMode="sheet">
      <MenuTrigger
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={triggerStyle}
        testID={testID}
      >
        <Text
          style={[
            styles.triggerText,
            isAgyActive ? styles.triggerTextAgy : null,
            !value.modelId && !allowInherit ? styles.triggerPlaceholder : null,
          ]}
          numberOfLines={1}
        >
          {triggerLabel}
        </Text>
        <ThemedChevronDown size={14} uniProps={mutedIconProps} />
      </MenuTrigger>

      <MenuSurface
        side="bottom"
        align="end"
        subSide={subSide}
        offset={4}
        minWidth={210}
        maxWidth={280}
        maxHeight={360}
        scrollable
        sheetTitle={accessibilityLabel}
        pages={pages}
        testID={testID ? `${testID}-menu` : undefined}
      >
        {allowInherit ? (
          <>
            <MenuItem
              selected={isInheritActive}
              onSelect={handleSelectInherit}
              testID={testID ? `${testID}-inherit` : undefined}
            >
              {inheritLabel ?? t("teamSetup.inheritLead")}
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}

        {allowAntigravity ? (
          allowOmp ? (
            <>
              <MenuSubTrigger
                id="antigravity"
                indicator={isAgyActive}
                value={agySummaryValue}
                testID={testID ? `${testID}-sub-antigravity` : undefined}
              >
                {t("teamSetup.engineAntigravity")}
              </MenuSubTrigger>
              {groups.length > 0 ? <MenuSeparator /> : null}
            </>
          ) : (
            <>
              <AgyMenuItems
                agyModelOptions={agyModelOptions}
                agyThinkingOptions={agyThinkingOptions}
                isAgyActive={isAgyActive}
                selectedModelId={value.modelId}
                selectedThinkingOptionId={value.thinkingOptionId ?? null}
                requireNullModelForDefaultThinking={false}
                onPickModel={handleCommitAgyCustom}
                onPickThinking={handleSelectAgyThinking}
              />
              {!agyModelOptions?.length ? (
                <>
                  <MenuSeparator />
                  <AgyCustomModelEntry
                    initialModelId={isAgyActive ? (value.modelId ?? "") : ""}
                    onCommit={handleCommitAgyCustom}
                  />
                </>
              ) : null}
              {!antigravityAvailable ? (
                <MenuHint>{t("teamSetup.antigravityUnavailable")}</MenuHint>
              ) : null}
            </>
          )
        ) : null}

        {allowOmp ? (
          groups.length === 0 ? (
            <MenuHint>{t("teamSetup.noModelsAvailable")}</MenuHint>
          ) : (
            groups.map((group) => {
              const activeInGroup =
                value.provider === "omp" &&
                value.modelId !== null &&
                group.rows.some((row) => row.modelId === value.modelId);
              const activeLabel = activeInGroup
                ? group.rows.find((row) => row.modelId === value.modelId)?.modelLabel
                : undefined;
              return (
                <MenuSubTrigger
                  key={group.id}
                  id={group.id}
                  indicator={activeInGroup}
                  value={activeLabel}
                  testID={testID ? `${testID}-sub-${group.label}` : undefined}
                >
                  {group.label}
                </MenuSubTrigger>
              );
            })
          )
        ) : null}
      </MenuSurface>
    </MenuRoot>
  );
}

const styles = StyleSheet.create((theme) => ({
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
