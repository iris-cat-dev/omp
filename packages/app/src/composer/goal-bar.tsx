import type { AgentGoalAction, AgentGoalSnapshot } from "@omp-desktop/protocol/messages";
import { Pause, Pencil, Play, Target, Trash2, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { MAX_CONTENT_WIDTH } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { formatDuration } from "@/utils/time";
import { NUMERIC_GOAL_LIMITS, parseGoalLimits, readGoalDraft, type GoalDraft } from "./goal";

const BAR = "agentControls.features.workflow.goalBar";
const ThemedTarget = withUnistyles(Target, (theme: Theme) => ({ color: theme.colors.accent }));
const ThemedTrash = withUnistyles(Trash2, (theme: Theme) => ({ color: theme.colors.destructive }));
const muted = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ThemedPencil = withUnistyles(Pencil, muted);
const ThemedX = withUnistyles(X, muted);

export function DraftGoalBar({
  featureValues,
  onSetFeature,
  disabled,
}: {
  featureValues?: Record<string, unknown>;
  onSetFeature?: (id: string, value: unknown) => void;
  disabled: boolean;
}) {
  const draft = readGoalDraft(featureValues);
  const save = useCallback(
    ({ objective, limits }: GoalDraft) => {
      onSetFeature?.("goal_objective", objective || undefined);
      onSetFeature?.("goal_limits", limits);
    },
    [onSetFeature],
  );
  const remove = useCallback(() => onSetFeature?.("workflow_mode", "standard"), [onSetFeature]);
  if (!draft || !onSetFeature) return null;
  return <GoalBar draft={draft} disabled={disabled} onSave={save} onDelete={remove} />;
}

interface GoalBarProps {
  draft: GoalDraft;
  goal?: AgentGoalSnapshot | null;
  disabled: boolean;
  onSave?: (draft: GoalDraft) => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  onToggle?: (action: Exclude<AgentGoalAction, "delete">) => Promise<void>;
}

export function GoalBar({ draft, goal, disabled, onSave, onDelete, onToggle }: GoalBarProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = goal?.status;
  const readOnly = status === "active" || status === "complete";
  const locked = disabled || busy;
  const initial = useMemo(
    () => (goal ? { objective: goal.objective, limits: goal } : draft),
    [goal, draft],
  );
  const { objective } = initial;
  const editLabel = t(`${BAR}.edit`);
  const editHint = objective ? `${editLabel}: ${objective}` : editLabel;

  const perform = useCallback(
    async (action: () => void | Promise<void>) => {
      if (locked) return;
      setBusy(true);
      setError(null);
      try {
        await action();
        setEditing(false);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t("common.errors.unableToSave"));
      } finally {
        setBusy(false);
      }
    },
    [locked, t],
  );
  const edit = useCallback(() => {
    setError(null);
    setEditing(true);
  }, []);
  const cancel = useCallback(() => {
    setError(null);
    setEditing(false);
  }, []);
  const save = useCallback(
    (next: GoalDraft) => void perform(() => onSave?.(next)),
    [onSave, perform],
  );
  const remove = useCallback(() => void perform(onDelete), [onDelete, perform]);
  const toggle = useCallback(
    () => void perform(() => onToggle?.(status === "active" ? "pause" : "start")),
    [onToggle, perform, status],
  );

  return (
    <View style={styles.rail} testID="agent-goal-bar">
      <View style={styles.bar}>
        <View style={styles.row}>
          <ThemedTarget size={16} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={readOnly ? objective : editHint}
            disabled={locked || readOnly}
            onPress={edit}
            style={styles.edit}
            testID="agent-goal-edit"
          >
            <Text style={styles.objective} numberOfLines={2}>
              {objective || t("agentControls.features.workflow.goalPlaceholder")}
            </Text>
            {!readOnly ? <ThemedPencil size={14} /> : null}
          </Pressable>
          {onToggle && objective ? (
            <GoalToggle status={status} disabled={locked} onPress={toggle} />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              status === "complete" ? t("common.actions.dismiss") : t(`${BAR}.delete`)
            }
            disabled={locked}
            style={styles.iconButton}
            onPress={remove}
            testID={status === "complete" ? "agent-goal-dismiss" : "agent-goal-delete"}
          >
            {status === "complete" ? <ThemedX size={16} /> : <ThemedTrash size={16} />}
          </Pressable>
        </View>
        <GoalProgress goal={goal} draft={draft} newConversation={!onToggle} />
        {!editing && error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
      {editing && !readOnly && onSave ? (
        <GoalEditor
          initial={initial}
          newConversation={!onToggle}
          disabled={locked}
          error={error}
          onCancel={cancel}
          onSave={save}
        />
      ) : null}
    </View>
  );
}

function GoalToggle({
  status,
  disabled,
  onPress,
}: {
  status?: AgentGoalSnapshot["status"];
  disabled: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  if (status === "complete" || status === "budget-limited") return null;
  const active = status === "active";
  const startLabel = status ? t(`${BAR}.resume`) : t(`${BAR}.start`);
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      onPress={onPress}
      leftIcon={active ? Pause : Play}
      testID="agent-goal-toggle"
    >
      {active ? t(`${BAR}.pause`) : startLabel}
    </Button>
  );
}

const REASONS = [
  "iterations",
  "time",
  "tokens",
  "blocked",
  "no-progress",
  "review-failed",
  "error",
] as const;

function useGoalDuration(goal: GoalBarProps["goal"], budget?: number) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  const activeSince =
    goal?.status === "active" && goal.updatedAt ? Date.parse(goal.updatedAt) : NaN;
  useEffect(() => {
    if (!Number.isFinite(activeSince)) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [activeSince]);
  if (!goal && !budget) return null;
  const elapsed =
    (goal?.timeUsedSeconds ?? 0) * 1000 +
    (Number.isFinite(activeSince) ? Math.max(0, now - activeSince) : 0);
  const duration = (ms: number) =>
    formatDuration(ms, (count, unit) => t(`agentStream.turnMetadata.duration.${unit}`, { count }));
  return budget ? `${duration(elapsed)} / ${duration(budget * 1000)}` : duration(elapsed);
}

function useGoalStatus(goal: GoalBarProps["goal"], firstPrompt: boolean) {
  const { t } = useTranslation();
  if (!goal) return firstPrompt ? t(`${BAR}.firstPrompt`) : t(`${BAR}.saved`);
  const reason = REASONS.find((id) => id === goal.stopReason);
  const limited = goal.status === "budget-limited";
  const parts: string[] = [];
  if (!limited || !reason) parts.push(t(`${BAR}.status.${goal.status}`));
  if (reason) parts.push(t(`${BAR}.reason.${reason}`));
  if (limited) parts.push(t(`${BAR}.restart`));
  return parts.join(" · ");
}

function GoalProgress({
  goal,
  draft,
  newConversation,
}: Pick<GoalBarProps, "goal" | "draft"> & { newConversation: boolean }) {
  const { t, i18n } = useTranslation();
  const limits = goal ?? draft.limits;
  const duration = useGoalDuration(goal, limits.timeBudgetSeconds);
  const status = useGoalStatus(goal, newConversation || !draft.objective);
  const parts = [status];
  if (goal || limits.maxIterations) {
    const count = String(goal?.iterations ?? 0);
    parts.push(
      t(`${BAR}.iterations`, {
        value: limits.maxIterations ? `${count}/${limits.maxIterations}` : count,
      }),
    );
  }
  if (duration) parts.push(duration);
  if (goal || limits.tokenBudget) {
    const used = (goal?.tokensUsed ?? 0).toLocaleString(i18n.language);
    const budget = limits.tokenBudget?.toLocaleString(i18n.language);
    parts.push(`${budget ? `${used}/${budget}` : used} ${t("agentStream.turnMetadata.tokens")}`);
  }
  return (
    <View style={styles.progress}>
      <Text style={styles.meta} testID="agent-goal-progress">
        {parts.join(" · ")}
      </Text>
      {limits.acceptanceCommand ? (
        <Text selectable style={styles.meta} numberOfLines={2}>
          {t(`${BAR}.acceptanceCommand`)}: {limits.acceptanceCommand}
        </Text>
      ) : null}
    </View>
  );
}

function GoalEditor({
  initial,
  newConversation,
  disabled,
  error,
  onSave,
  onCancel,
}: {
  initial: GoalDraft;
  newConversation: boolean;
  disabled: boolean;
  error: string | null;
  onSave: (value: GoalDraft) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [objective, setObjective] = useState(initial.objective);
  const [command, setCommand] = useState(initial.limits.acceptanceCommand ?? "");
  const [fields, setFields] = useState(() => ({
    maxIterations: String(initial.limits.maxIterations ?? ""),
    timeBudgetSeconds: String(initial.limits.timeBudgetSeconds ?? ""),
    tokenBudget: String(initial.limits.tokenBudget ?? ""),
  }));
  const limits = parseGoalLimits(fields, command);
  const valid = limits !== null && (newConversation || objective.trim().length > 0);
  const label = t(`${BAR}.objective`);
  const checkLabel = t(`${BAR}.acceptanceCommand`);
  const setters = useMemo(() => {
    const update = (key: keyof typeof fields) => (text: string) =>
      setFields((current) => ({ ...current, [key]: text }));
    return {
      maxIterations: update("maxIterations"),
      timeBudgetSeconds: update("timeBudgetSeconds"),
      tokenBudget: update("tokenBudget"),
    };
  }, []);
  const save = useCallback(() => {
    if (valid) onSave({ objective: objective.trim(), limits });
  }, [limits, objective, onSave, valid]);
  const header = useMemo(() => ({ title: t(`${BAR}.edit`) }), [t]);
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        <Button size="sm" variant="ghost" onPress={onCancel} disabled={disabled}>
          {t("common.actions.cancel")}
        </Button>
        <Button size="sm" disabled={disabled || !valid} onPress={save} testID="agent-goal-save">
          {t(`${BAR}.save`)}
        </Button>
      </View>
    ),
    [disabled, onCancel, save, t, valid],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={onCancel}
      presentation="push"
      sizeContentToCurrentSnapPoint
      desktopMaxWidth={560}
      testID="agent-goal-editor"
      footer={footer}
    >
      <View style={styles.form}>
        <Field label={label} hint={newConversation ? t(`${BAR}.firstPrompt`) : t(`${BAR}.saved`)}>
          <FormTextInput
            autoFocus
            multiline
            numberOfLines={3}
            accessibilityLabel={label}
            initialValue={initial.objective}
            onChangeText={setObjective}
            editable={!disabled}
            placeholder={t("agentControls.features.workflow.goalPlaceholder")}
            testID="agent-goal-objective-input"
          />
        </Field>
        <Text style={styles.meta}>{t(`${BAR}.optional`)}</Text>
        <View style={styles.limits}>
          {NUMERIC_GOAL_LIMITS.map((key) => (
            <View key={key} style={styles.limit}>
              <Field label={t(`${BAR}.${key}`)}>
                <FormTextInput
                  accessibilityLabel={t(`${BAR}.${key}`)}
                  keyboardType="number-pad"
                  initialValue={String(initial.limits[key] ?? "")}
                  onChangeText={setters[key]}
                  editable={!disabled}
                  testID={`agent-goal-${key}`}
                />
              </Field>
            </View>
          ))}
        </View>
        {!limits ? <Text style={styles.error}>{t(`${BAR}.invalid`)}</Text> : null}
        <Field label={checkLabel} hint={t(`${BAR}.checkHint`)}>
          <FormTextInput
            accessibilityLabel={checkLabel}
            initialValue={initial.limits.acceptanceCommand}
            onChangeText={setCommand}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!disabled}
            testID="agent-goal-acceptanceCommand"
          />
        </Field>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: {
    width: "100%",
    paddingHorizontal: theme.spacing[4],
    marginBottom: theme.spacing[2],
    alignItems: "center",
  },
  bar: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  edit: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  objective: { flexShrink: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  iconButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  progress: { gap: theme.spacing[1] },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  form: { gap: theme.spacing[3] },
  limits: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: theme.spacing[2] },
  limit: { flexGrow: 1, flexBasis: 120 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
