import { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AgentProvider, ProviderSnapshotEntry } from "@omp-desktop/protocol/agent-types";
import {
  QUICK_ACTION_DEFAULT_DIAGNOSTIC_PROMPT,
  normalizeQuickActionSteps,
  resolveQuickActionMode,
  type ActionFile,
  type ActionModel,
} from "@omp-desktop/protocol/quick-actions";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ModelSettingsPanel } from "@/composer/agent-controls/model-settings-panel";
import {
  buildQuickActionModelSelectorProviders,
  getThinkingOptionsForModel,
  isDefaultFallbackDiagnosis,
  type QuickActionModelResolution,
} from "@/quick-actions/model-resolution";

export interface QuickActionConfirmModalProps {
  visible: boolean;
  action: ActionFile;
  workspaceName: string;
  cwd: string;
  resolution: QuickActionModelResolution;
  providerEntries: readonly ProviderSnapshotEntry[] | undefined;
  isLoadingProviders: boolean;
  isRetryingProvider: boolean;
  onRefreshProvider: (provider: AgentProvider) => void;
  onOpenModelSelector: () => void;
  isSubmitting: boolean;
  staleError: string | null;
  submitError: string | null;
  onEditInSettings: () => void;
  onCancel: () => void;
  onConfirm: (selection: ActionModel) => void;
}

export function QuickActionConfirmModal({
  visible,
  action,
  workspaceName,
  cwd,
  resolution,
  providerEntries,
  isLoadingProviders,
  isRetryingProvider,
  onRefreshProvider,
  onOpenModelSelector,
  isSubmitting,
  staleError,
  submitError,
  onEditInSettings,
  onCancel,
  onConfirm,
}: QuickActionConfirmModalProps) {
  const { t } = useTranslation();
  const mode = resolveQuickActionMode(action.definition);
  const steps = useMemo(() => normalizeQuickActionSteps(action.definition), [action.definition]);
  const defaultDiagnosis = isDefaultFallbackDiagnosis(action.definition);

  const initialSelection = useMemo<ActionModel | null>(() => {
    if (resolution.status === "resolved") return resolution.selection;
    if (resolution.status === "needs_omp_override") return resolution.suggestedSelection;
    return null;
  }, [resolution]);

  const [overrideSelection, setOverrideSelection] = useState<ActionModel | null>(initialSelection);

  useEffect(() => {
    setOverrideSelection(initialSelection);
  }, [action.id, action.revision, initialSelection]);

  const needsManualSelection =
    resolution.status === "needs_omp_override" || resolution.status === "needs_selection";
  const explicitInvalid = resolution.status === "explicit_invalid";

  const activeSelection = needsManualSelection
    ? overrideSelection
    : resolution.status === "resolved"
      ? resolution.selection
      : null;

  const selectableProviders = useMemo(
    () => buildQuickActionModelSelectorProviders(providerEntries, { ompOnly: defaultDiagnosis }),
    [defaultDiagnosis, providerEntries],
  );

  const thinkingOptions = useMemo(
    () =>
      activeSelection
        ? getThinkingOptionsForModel(providerEntries, activeSelection.provider, activeSelection.model)
        : [],
    [activeSelection, providerEntries],
  );

  const handleSelectModel = useCallback(
    (provider: AgentProvider, modelId: string) => {
      const nextThinking = getThinkingOptionsForModel(providerEntries, provider, modelId);
      setOverrideSelection((prev) => ({
        provider,
        model: modelId,
        ...(prev?.thinkingOptionId && nextThinking.some((opt) => opt.id === prev.thinkingOptionId)
          ? { thinkingOptionId: prev.thinkingOptionId }
          : {}),
      }));
    },
    [providerEntries],
  );

  const handleSelectThinking = useCallback((thinkingOptionId: string) => {
    setOverrideSelection((prev) => (prev ? { ...prev, thinkingOptionId } : prev));
  }, []);

  const handleConfirm = useCallback(() => {
    if (!activeSelection || explicitInvalid || isSubmitting) return;
    onConfirm(activeSelection);
  }, [activeSelection, explicitInvalid, isSubmitting, onConfirm]);

  const sheetHeader = useMemo<SheetHeader>(
    () => ({
      title: action.definition.name,
      subtitle: t("quickActions.confirm.subtitle"),
    }),
    [action.definition.name, t],
  );

  const selectorFooter = useMemo(() => {
    if (!activeSelection || thinkingOptions.length <= 1) return null;
    return (
      <ModelSettingsPanel
        thinkingOptions={thinkingOptions}
        selectedThinkingOptionId={activeSelection.thinkingOptionId}
        onSelectThinkingOption={handleSelectThinking}
        fastMode={null}
        disabled={isSubmitting}
      />
    );
  }, [activeSelection, handleSelectThinking, isSubmitting, thinkingOptions]);

  const runDisabled = isSubmitting || explicitInvalid || !activeSelection;

  return (
    <AdaptiveModalSheet
      visible={visible}
      header={sheetHeader}
      onClose={onCancel}
      testID="quick-action-confirm-modal"
      desktopMaxWidth={560}
    >
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {staleError ? (
          <Alert
            testID="quick-action-confirm-stale"
            variant="warning"
            title={t("quickActions.confirm.staleTitle")}
            description={staleError}
          />
        ) : null}

        {submitError ? (
          <Alert testID="quick-action-confirm-error" variant="error" description={submitError} />
        ) : null}

        <View style={styles.metaGrid}>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>{t("quickActions.confirm.workspace")}</Text>
            <Text style={styles.metaValue} numberOfLines={1}>
              {workspaceName}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>{t("quickActions.confirm.directory")}</Text>
            <Text style={styles.metaValueMono} numberOfLines={2}>
              {cwd}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>{t("quickActions.confirm.mode")}</Text>
            <Text style={styles.metaValue}>
              {mode === "agent"
                ? t("quickActions.modes.agent")
                : t("quickActions.modes.fallback")}
            </Text>
          </View>
        </View>

        {steps.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>{t("quickActions.confirm.commands")}</Text>
            <View style={styles.codeCard}>
              {steps.map((step, index) => (
                <View key={`${index}-${step.name}`} style={styles.stepPreview}>
                  {steps.length > 1 ? (
                    <Text style={styles.stepPreviewTitle}>
                      {index + 1}. {step.name}
                    </Text>
                  ) : null}
                  <Text style={styles.codeText}>{step.command}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>
            {defaultDiagnosis
              ? t("quickActions.confirm.defaultDiagnosticLabel")
              : t("quickActions.confirm.prompt")}
          </Text>
          <View style={styles.codeCard}>
            <Text style={styles.promptText}>
              {defaultDiagnosis
                ? QUICK_ACTION_DEFAULT_DIAGNOSTIC_PROMPT
                : action.definition.prompt}
            </Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>{t("quickActions.confirm.model")}</Text>
          {explicitInvalid ? (
            <Alert
              testID="quick-action-explicit-model-invalid"
              variant="error"
              title={t("quickActions.confirm.explicitModelInvalidTitle")}
              description={resolution.error}
            >
              <Button
                testID="quick-action-edit-settings"
                variant="outline"
                size="sm"
                onPress={onEditInSettings}
              >
                {t("quickActions.confirm.editAction")}
              </Button>
            </Alert>
          ) : needsManualSelection ? (
            <View style={styles.overrideBox}>
              <Text style={styles.hintText}>
                {resolution.status === "needs_omp_override"
                  ? t("quickActions.confirm.modelFallbackOverride")
                  : t("quickActions.confirm.modelSelectionRequired")}
              </Text>
              <CombinedModelSelector
                providers={selectableProviders}
                selectedProvider={activeSelection?.provider ?? ""}
                selectedModel={activeSelection?.model ?? ""}
                selectionDetail={activeSelection?.thinkingOptionId}
                onSelect={handleSelectModel}
                isLoading={isLoadingProviders}
                isRetryingProvider={isRetryingProvider}
                onOpen={onOpenModelSelector}
                onRetryProvider={onRefreshProvider}
                browseProviders={!defaultDiagnosis}
                footer={selectorFooter}
                disabled={isSubmitting}
              />
            </View>
          ) : activeSelection ? (
            <View style={styles.modelSummaryCard}>
              <Text style={styles.metaValueMono}>
                {activeSelection.provider} / {activeSelection.model}
                {activeSelection.thinkingOptionId ? ` (${activeSelection.thinkingOptionId})` : ""}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>{t("quickActions.confirm.permissionsTitle")}</Text>
          <View style={styles.permissionsCard}>
            {mode === "fallback" ? (
              <Text style={styles.permissionBullet}>
                • {t("quickActions.confirm.permissionsScript")}
              </Text>
            ) : null}
            <Text style={styles.permissionBullet}>
              •{" "}
              {defaultDiagnosis
                ? t("quickActions.confirm.permissionsReadOnly")
                : t("quickActions.confirm.permissionsCustomPrompt")}
            </Text>
            <Text style={styles.permissionBullet}>
              • {t("quickActions.confirm.redactionDisclaimer")}
            </Text>
          </View>
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <Button
          testID="quick-action-confirm-cancel"
          variant="ghost"
          size="md"
          disabled={isSubmitting}
          onPress={onCancel}
        >
          {t("quickActions.confirm.cancel")}
        </Button>
        <Button
          testID="quick-action-confirm-run"
          variant="default"
          size="md"
          disabled={runDisabled}
          loading={isSubmitting}
          onPress={handleConfirm}
        >
          {isSubmitting ? t("quickActions.confirm.starting") : t("quickActions.confirm.run")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  scroll: {
    maxHeight: 500,
  },
  content: {
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  metaGrid: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  metaRow: {
    gap: 2,
  },
  metaLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  metaValue: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  metaValueMono: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
  },
  section: {
    gap: theme.spacing[1.5],
  },
  sectionLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.medium,
  },
  codeCard: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    gap: theme.spacing[2],
  },
  stepPreview: {
    gap: 2,
  },
  stepPreviewTitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.medium,
  },
  codeText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
  },
  promptText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    lineHeight: 19,
  },
  overrideBox: {
    gap: theme.spacing[2],
  },
  hintText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: 18,
  },
  modelSummaryCard: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  permissionsCard: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    gap: theme.spacing[1.5],
  },
  permissionBullet: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: 18,
  },
  footer: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[3],
  },
}));
