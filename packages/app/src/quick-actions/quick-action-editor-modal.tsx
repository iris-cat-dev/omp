import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react-native";
import type { AgentProvider } from "@omp-desktop/protocol/agent-types";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  isValidQuickActionId,
  suggestQuickActionId,
  type ActionFile,
} from "@omp-desktop/protocol/quick-actions";
import {
  AdaptiveModalSheet,
  SHEET_HORIZONTAL_PADDING_SCALE,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  EditingTextInput as TextInput,
  type EditingTextInputHandle,
} from "@/components/ui/text-input";
import { ModelSettingsPanel } from "@/composer/agent-controls/model-settings-panel";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import {
  buildDefinitionFromDraft,
  buildFormDraftFromDefinition,
  buildInitialFormDraft,
  nextStepKey,
  parseStrictQuickActionYamlDraft,
  serializeDraftToYaml,
  type FormDraft,
  type QuickActionEditorTarget,
} from "@/quick-actions/editor-draft";
import {
  buildQuickActionModelSelectorProviders,
  getThinkingOptionsForModel,
} from "@/quick-actions/model-resolution";

export type { QuickActionEditorTarget };

function extractRpcCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : null;
  }
  return null;
}

export interface QuickActionEditorModalProps {
  visible: boolean;
  serverId: string;
  projectId: string;
  client: DaemonClient;
  target: QuickActionEditorTarget;
  existingIds: readonly string[];
  latestDiskRevision: string | null | undefined;
  onClose: () => void;
  onSaved: (saved: ActionFile) => void;
}

export function QuickActionEditorModal({
  visible,
  serverId,
  projectId,
  client,
  target,
  existingIds,
  latestDiskRevision,
  onClose,
  onSaved,
}: QuickActionEditorModalProps) {
  const { t } = useTranslation();
  const isCreateLike = target.kind === "create" || target.kind === "copy";
  const isRepair = target.kind === "repair";
  const initialTab: "form" | "yaml" = isRepair
    ? "yaml"
    : target.kind === "edit" && target.initialTab === "yaml"
      ? "yaml"
      : "form";

  const [tab, setTab] = useState<"form" | "yaml">(initialTab);
  const [formKey, setFormKey] = useState(0);
  const [draft, setDraft] = useState<FormDraft>(() => buildInitialFormDraft(target, existingIds));
  const [yamlText, setYamlText] = useState<string>(() => {
    if (isRepair) return "";
    const initialDraft = buildInitialFormDraft(target, existingIds);
    const fileName = `${initialDraft.id || "action"}.yaml`;
    return serializeDraftToYaml(initialDraft, null, fileName);
  });
  const [yamlLoading, setYamlLoading] = useState<boolean>(
    isRepair || (target.kind === "edit" && initialTab === "yaml"),
  );
  const [expectedRevision, setExpectedRevision] = useState<string | null>(() => {
    if (target.kind === "edit") return target.action.revision;
    if (target.kind === "repair") return target.revision;
    return null;
  });
  const [observedDiskRevision, setObservedDiskRevision] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isStaleConflict, setIsStaleConflict] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Baseline YAML matching expectedRevision (for preserving comments when editing via form),
  // plus user-edited YAML preservation when toggling YAML -> Form -> Save.
  const baseYamlRef = useRef<string | null>(null);
  const baseYamlHasUserEditsRef = useRef(false);
  const formDirtyRef = useRef(false);
  const yamlDirtyRef = useRef(false);
  const loadSeqRef = useRef(0);
  const expectedRevisionRef = useRef<string | null>(expectedRevision);
  expectedRevisionRef.current = expectedRevision;

  const idInputRef = useRef<EditingTextInputHandle | null>(null);
  const snapshot = useProvidersSnapshot(serverId);
  const providerEntries = snapshot.entries;
  const selectorProviders = useMemo(
    () => buildQuickActionModelSelectorProviders(providerEntries),
    [providerEntries],
  );
  const thinkingOptions = useMemo(
    () =>
      draft.modelMode === "specify" && draft.provider && draft.model
        ? getThinkingOptionsForModel(providerEntries, draft.provider, draft.model)
        : [],
    [draft.model, draft.modelMode, draft.provider, providerEntries],
  );

  const effectiveDiskRevision = observedDiskRevision ?? latestDiskRevision;
  const externalChanged =
    !isCreateLike &&
    expectedRevision !== null &&
    effectiveDiskRevision !== undefined &&
    effectiveDiskRevision !== null &&
    effectiveDiskRevision !== expectedRevision;

  const updateDraft = useCallback((updater: (prev: FormDraft) => FormDraft) => {
    formDirtyRef.current = true;
    setDraft(updater);
  }, []);

  const handleYamlTextChange = useCallback((nextText: string) => {
    yamlDirtyRef.current = true;
    setYamlText(nextText);
  }, []);

  // Capture the baseline raw YAML for existing files ONCE on mount (for comment preservation and
  // initial YAML/repair display). NEVER silently overwrite expectedRevision or user edits if disk
  // changed externally — external changes must trigger conflict handling until explicit reload.
  useEffect(() => {
    if (!visible) return;
    if (target.kind !== "edit" && target.kind !== "repair") return;

    const actionId = target.kind === "edit" ? target.action.id : target.id;
    const pinnedRevision = target.kind === "edit" ? target.action.revision : target.revision;
    const seq = ++loadSeqRef.current;

    if (target.kind === "repair" || initialTab === "yaml") {
      setYamlLoading(true);
    }

    let cancelled = false;
    void (async () => {
      try {
        const result = await client.readQuickAction({ projectId, id: actionId });
        if (cancelled || seq !== loadSeqRef.current) return;

        if (pinnedRevision === null) {
          // Repair target whose initial revision was unavailable (e.g. list read error):
          // establish the initial baseline from the first successful read.
          if (expectedRevisionRef.current === null) {
            setExpectedRevision(result.revision);
          }
          if (!yamlDirtyRef.current) {
            baseYamlRef.current = result.yaml;
            setYamlText(result.yaml);
            setFormKey((k) => k + 1);
          }
          return;
        }

        if (result.revision !== pinnedRevision) {
          // Disk changed externally since modal opened: keep expectedRevision pinned to the user's
          // baseline so saving cannot silently overwrite external changes.
          setObservedDiskRevision(result.revision);
          if (target.kind === "repair" && !yamlDirtyRef.current) {
            setYamlText(result.yaml);
            setFormKey((k) => k + 1);
          }
          return;
        }

        if (!baseYamlHasUserEditsRef.current) {
          baseYamlRef.current = result.yaml;
        }
        if (!formDirtyRef.current && !yamlDirtyRef.current) {
          setYamlText(result.yaml);
          setFormKey((k) => k + 1);
        }
      } catch (err) {
        if (cancelled || seq !== loadSeqRef.current) return;
        if (target.kind === "repair" || initialTab === "yaml") {
          setSaveError(err instanceof Error ? err.message : "Failed to load YAML source.");
        }
      } finally {
        if (!cancelled && seq === loadSeqRef.current) {
          setYamlLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [client, initialTab, projectId, target, visible]);

  const handleReloadFromDisk = useCallback(async () => {
    const actionId =
      target.kind === "edit"
        ? target.action.id
        : target.kind === "repair"
          ? target.id
          : draft.id.trim();
    if (!actionId) return;
    const seq = ++loadSeqRef.current;
    setYamlLoading(true);
    try {
      const [source, listed] = await Promise.all([
        client.readQuickAction({ projectId, id: actionId }),
        client.listQuickActions({ projectId }),
      ]);
      if (seq !== loadSeqRef.current) return;
      baseYamlRef.current = source.yaml;
      baseYamlHasUserEditsRef.current = false;
      formDirtyRef.current = false;
      yamlDirtyRef.current = false;
      setYamlText(source.yaml);
      setExpectedRevision(source.revision);
      setObservedDiskRevision(null);
      const found = listed.files.find(
        (entry): entry is ActionFile => entry.id === actionId && "definition" in entry,
      );
      if (found) {
        setDraft(buildFormDraftFromDefinition(found.id, true, found.definition));
      } else {
        const parsed = parseStrictQuickActionYamlDraft(source.yaml, `${actionId}.yaml`);
        if (parsed.ok) {
          setDraft(buildFormDraftFromDefinition(actionId, true, parsed.definition));
        }
      }
      setIsStaleConflict(false);
      setSaveError(null);
      setValidationError(null);
      setFormKey((k) => k + 1);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setSaveError(err instanceof Error ? err.message : "Failed to reload file from disk.");
    } finally {
      if (seq === loadSeqRef.current) {
        setYamlLoading(false);
      }
    }
  }, [client, draft.id, projectId, target]);

  const handleNameChange = useCallback(
    (name: string) => {
      updateDraft((prev) => {
        if (!isCreateLike || prev.idTouched) {
          return { ...prev, name };
        }
        const suggested = name.trim().length > 0 ? suggestQuickActionId(name, existingIds) : "";
        idInputRef.current?.replaceText(suggested);
        return { ...prev, name, id: suggested };
      });
    },
    [existingIds, isCreateLike, updateDraft],
  );

  const handleIdChange = useCallback(
    (id: string) => {
      updateDraft((prev) => ({ ...prev, id, idTouched: true }));
    },
    [updateDraft],
  );

  const handleSelectModel = useCallback(
    (provider: AgentProvider, modelId: string) => {
      const opts = getThinkingOptionsForModel(providerEntries, provider, modelId);
      updateDraft((prev) => ({
        ...prev,
        provider,
        model: modelId,
        thinkingOptionId: opts.some((opt) => opt.id === prev.thinkingOptionId)
          ? prev.thinkingOptionId
          : "",
      }));
    },
    [providerEntries, updateDraft],
  );

  const handleAddStep = useCallback(() => {
    updateDraft((prev) => ({
      ...prev,
      steps: [...prev.steps, { key: nextStepKey(), name: "", command: "" }],
    }));
  }, [updateDraft]);

  const handleRemoveStep = useCallback(
    (key: string) => {
      updateDraft((prev) => ({
        ...prev,
        steps: prev.steps.length > 1 ? prev.steps.filter((s) => s.key !== key) : prev.steps,
      }));
    },
    [updateDraft],
  );

  const handleMoveStep = useCallback(
    (index: number, delta: -1 | 1) => {
      updateDraft((prev) => {
        const targetIndex = index + delta;
        if (targetIndex < 0 || targetIndex >= prev.steps.length) return prev;
        const next = [...prev.steps];
        const item = next[index];
        if (!item) return prev;
        next[index] = next[targetIndex]!;
        next[targetIndex] = item;
        return { ...prev, steps: next };
      });
    },
    [updateDraft],
  );

  const handleTabChange = useCallback(
    (nextTab: "form" | "yaml") => {
      if (nextTab === tab) return;
      if (isRepair && nextTab === "form") return;
      const fileName = `${draft.id.trim() || "action"}.yaml`;

      if (nextTab === "yaml") {
        // Form -> YAML: serialize the authoritative form draft while preserving comments from baseYaml.
        const orderText = draft.orderText.trim();
        if (orderText.length > 0 && !/^-?\d+$/.test(orderText)) {
          setValidationError(t("quickActions.editor.orderInvalid"));
          return;
        }
        if (formDirtyRef.current || !yamlDirtyRef.current) {
          const nextYaml = serializeDraftToYaml(draft, baseYamlRef.current, fileName);
          setYamlText(nextYaml);
          formDirtyRef.current = false;
          setFormKey((k) => k + 1);
        }
        setValidationError(null);
        setTab("yaml");
        return;
      }

      // Untouched YAML was serialized from the current form draft (or is still loading);
      // never trap the user on the YAML tab when there are no YAML edits to validate or lose.
      if (!yamlDirtyRef.current) {
        setValidationError(null);
        setTab("form");
        return;
      }

      // YAML -> Form: parse & validate current YAML; block switching without discarding edits if invalid.
      const parsed = parseStrictQuickActionYamlDraft(yamlText, fileName);
      if (!parsed.ok) {
        setValidationError(parsed.error);
        return;
      }
      if (yamlDirtyRef.current) {
        baseYamlRef.current = yamlText;
        baseYamlHasUserEditsRef.current = true;
      }
      setDraft(buildFormDraftFromDefinition(draft.id, draft.idTouched, parsed.definition));
      formDirtyRef.current = false;
      yamlDirtyRef.current = false;
      setValidationError(null);
      setFormKey((k) => k + 1);
      setTab("form");
    },
    [draft, isRepair, t, tab, yamlText],
  );

  const validateBeforeSave = useCallback((): string | null => {
    const id = draft.id.trim();
    if (!id) return t("quickActions.editor.idRequired");
    if (!isValidQuickActionId(id)) return t("quickActions.editor.idInvalid");
    if (isCreateLike && existingIds.includes(id)) {
      return t("quickActions.editor.idDuplicate", { id });
    }
    if (tab === "yaml") {
      if (yamlText.trim().length === 0) return t("quickActions.editor.yamlRequired");
      const parsed = parseStrictQuickActionYamlDraft(yamlText, `${id}.yaml`);
      if (!parsed.ok) return parsed.error;
      return null;
    }
    if (draft.name.trim().length === 0) return t("quickActions.editor.nameRequired");
    const orderText = draft.orderText.trim();
    if (orderText.length > 0 && !/^-?\d+$/.test(orderText)) {
      return t("quickActions.editor.orderInvalid");
    }
    if (draft.mode === "agent") {
      if (draft.prompt.trim().length === 0) return t("quickActions.editor.promptRequired");
    } else if (draft.scriptStructure === "command") {
      if (draft.command.trim().length === 0) return t("quickActions.editor.commandRequired");
    } else {
      const validSteps =
        draft.steps.length > 0 &&
        draft.steps.every((s) => s.name.trim().length > 0 && s.command.trim().length > 0);
      if (!validSteps) return t("quickActions.editor.stepsRequired");
    }
    if (draft.modelMode === "specify" && (!draft.provider.trim() || !draft.model.trim())) {
      return t("quickActions.editor.modelRequired");
    }
    return null;
  }, [draft, existingIds, isCreateLike, t, tab, yamlText]);

  const handleSave = useCallback(async () => {
    const error = validateBeforeSave();
    if (error) {
      setValidationError(error);
      return;
    }
    setValidationError(null);
    setSaveError(null);
    setIsSaving(true);
    try {
      const id = draft.id.trim();
      const saveRevision = isCreateLike ? null : expectedRevision;
      let saved: ActionFile;
      if (tab === "yaml") {
        saved = await client.saveQuickAction({
          projectId,
          id,
          expectedRevision: saveRevision,
          yaml: yamlText,
        });
      } else if (baseYamlHasUserEditsRef.current && baseYamlRef.current !== null) {
        // User edited raw YAML (e.g. comments) before switching to Form: serialize with their baseYaml.
        const mergedYaml = serializeDraftToYaml(draft, baseYamlRef.current, `${id}.yaml`);
        saved = await client.saveQuickAction({
          projectId,
          id,
          expectedRevision: saveRevision,
          yaml: mergedYaml,
        });
      } else {
        saved = await client.saveQuickAction({
          projectId,
          id,
          expectedRevision: saveRevision,
          definition: buildDefinitionFromDraft(draft),
        });
      }
      onSaved(saved);
    } catch (err) {
      const code = extractRpcCode(err);
      if (code === "action_stale") {
        setIsStaleConflict(true);
        setSaveError(
          err instanceof Error ? err.message : t("quickActions.editor.staleConflictDescription"),
        );
      } else {
        setSaveError(err instanceof Error ? err.message : "Failed to save quick action.");
      }
    } finally {
      setIsSaving(false);
    }
  }, [
    client,
    draft,
    expectedRevision,
    isCreateLike,
    onSaved,
    projectId,
    t,
    tab,
    validateBeforeSave,
    yamlText,
  ]);

  const sheetHeader = useMemo<SheetHeader>(() => {
    if (target.kind === "repair") {
      return {
        title: t("quickActions.editor.repairTitle", { fileName: `${target.id}.yaml` }),
      };
    }
    if (target.kind === "edit") {
      return {
        title: t("quickActions.editor.editTitle", { name: target.action.definition.name }),
      };
    }
    if (target.kind === "copy") {
      return { title: t("quickActions.editor.copyTitle") };
    }
    return { title: t("quickActions.editor.createTitle") };
  }, [t, target]);

  const tabOptions = useMemo(
    () => [
      { value: "form" as const, label: t("quickActions.editor.formTab"), disabled: isRepair },
      { value: "yaml" as const, label: t("quickActions.editor.yamlTab") },
    ],
    [isRepair, t],
  );

  const modeOptions = useMemo(
    () => [
      { value: "fallback" as const, label: t("quickActions.modes.fallback") },
      { value: "agent" as const, label: t("quickActions.modes.agent") },
    ],
    [t],
  );

  const scriptStructureOptions = useMemo(
    () => [
      { value: "command" as const, label: t("quickActions.editor.singleCommandMode") },
      { value: "steps" as const, label: t("quickActions.editor.multiStepMode") },
    ],
    [t],
  );

  const modelModeOptions = useMemo(
    () => [
      { value: "follow" as const, label: t("quickActions.editor.modelFollowWorkspace") },
      { value: "specify" as const, label: t("quickActions.editor.modelSpecify") },
    ],
    [t],
  );

  const modelSelectorFooter = useMemo(() => {
    if (thinkingOptions.length <= 1) return null;
    return (
      <ModelSettingsPanel
        thinkingOptions={thinkingOptions}
        selectedThinkingOptionId={draft.thinkingOptionId || undefined}
        onSelectThinkingOption={(thinkingOptionId) =>
          updateDraft((prev) => ({ ...prev, thinkingOptionId }))
        }
        fastMode={null}
        disabled={isSaving}
      />
    );
  }, [draft.thinkingOptionId, isSaving, thinkingOptions, updateDraft]);

  const sheetFooter = useMemo(
    () => (
      <View style={styles.footerActions}>
        <Button
          testID="quick-action-editor-cancel"
          variant="ghost"
          size="md"
          disabled={isSaving}
          onPress={onClose}
        >
          {t("quickActions.editor.cancel")}
        </Button>
        <Button
          testID="quick-action-editor-save"
          variant="default"
          size="md"
          disabled={isSaving || yamlLoading || isStaleConflict}
          loading={isSaving}
          onPress={() => void handleSave()}
        >
          {isSaving ? t("quickActions.editor.saving") : t("quickActions.editor.save")}
        </Button>
      </View>
    ),
    [handleSave, isSaving, isStaleConflict, onClose, t, yamlLoading],
  );

  return (
    <AdaptiveModalSheet
      visible={visible}
      header={sheetHeader}
      footer={sheetFooter}
      onClose={onClose}
      scrollable={false}
      contentStyle={styles.sheetBody}
      testID="quick-action-editor-modal"
      desktopMaxWidth={560}
    >
      {!isRepair ? (
        <View style={styles.topControls}>
          <SegmentedControl
            testID="quick-action-editor-tab"
            options={tabOptions}
            value={tab}
            onValueChange={handleTabChange}
            size="sm"
          />
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
      >
        <View style={[styles.content, isRepair && styles.contentNoTabs]}>
        {target.kind === "copy" ? (
          <Alert
            testID="quick-action-copy-notice"
            variant="info"
            description={t("quickActions.editor.copyNotice")}
          />
        ) : null}

        {isRepair ? (
          <Alert
            testID="quick-action-repair-error"
            variant="error"
            title={t("quickActions.settings.invalidBadge")}
            description={target.error}
          />
        ) : null}

        {externalChanged && !isStaleConflict ? (
          <Alert
            testID="quick-action-external-change"
            variant="warning"
            title={t("quickActions.editor.externalChangeTitle")}
            description={t("quickActions.editor.externalChangeDescription")}
          >
            <Button
              testID="quick-action-reload-disk"
              variant="outline"
              size="sm"
              onPress={() => void handleReloadFromDisk()}
            >
              {t("quickActions.editor.reloadFromDisk")}
            </Button>
          </Alert>
        ) : null}

        {isStaleConflict ? (
          <Alert
            testID="quick-action-stale-conflict"
            variant="error"
            title={t("quickActions.editor.staleConflictTitle")}
            description={t("quickActions.editor.staleConflictDescription")}
          >
            <Button
              testID="quick-action-stale-reload"
              variant="outline"
              size="sm"
              onPress={() => void handleReloadFromDisk()}
            >
              {t("quickActions.editor.reloadFromDisk")}
            </Button>
          </Alert>
        ) : null}

        {validationError ? (
          <Alert testID="quick-action-validation-error" variant="error" description={validationError} />
        ) : null}

        {saveError && !isStaleConflict ? (
          <Alert testID="quick-action-save-error" variant="error" description={saveError} />
        ) : null}

        {tab === "yaml" ? (
          yamlLoading ? (
            <View style={styles.centered}>
              <LoadingSpinner color={styles.iconColor.color} />
            </View>
          ) : (
            <View style={styles.section}>
              {isCreateLike ? (
                <View style={styles.section}>
                  <Text style={styles.label}>{t("quickActions.editor.id")}</Text>
                  <TextInput
                    key={`yaml-id-${formKey}`}
                    ref={idInputRef}
                    testID="quick-action-id-input"
                    initialValue={draft.id}
                    onChangeText={handleIdChange}
                    placeholder={t("quickActions.editor.idPlaceholder")}
                    placeholderTextColor={styles.placeholderColor.color}
                    style={styles.input}
                  />
                  <Text style={styles.hint}>
                    {t("quickActions.editor.idHint", { id: draft.id.trim() || "action" })}
                  </Text>
                </View>
              ) : (
                <Text style={styles.hint}>
                  {t("quickActions.editor.idLockedHint", { id: draft.id })}
                </Text>
              )}
              <Text style={styles.label}>{t("quickActions.editor.yamlLabel")}</Text>
              <TextInput
                key={`yaml-body-${formKey}`}
                testID="quick-action-yaml-input"
                multiline
                initialValue={yamlText}
                onChangeText={handleYamlTextChange}
                placeholder="name: Project checks"
                placeholderTextColor={styles.placeholderColor.color}
                style={styles.yamlInput}
              />
              <Text style={styles.hint}>{t("quickActions.editor.yamlHint")}</Text>
            </View>
          )
        ) : (
          <View key={`form-body-${formKey}`} style={styles.formBody}>
            <View style={styles.section}>
              <Text style={styles.label}>{t("quickActions.editor.modeLabel")}</Text>
              <SegmentedControl
                testID="quick-action-mode-control"
                options={modeOptions}
                value={draft.mode}
                onValueChange={(mode) => updateDraft((prev) => ({ ...prev, mode }))}
                size="sm"
              />
            </View>

            <View style={styles.section}>
              <Text style={styles.label}>{t("quickActions.editor.name")}</Text>
              <TextInput
                testID="quick-action-name-input"
                initialValue={draft.name}
                onChangeText={handleNameChange}
                placeholder={t("quickActions.editor.namePlaceholder")}
                placeholderTextColor={styles.placeholderColor.color}
                style={styles.input}
              />
            </View>

            <View style={styles.section}>
              <Text style={styles.label}>{t("quickActions.editor.id")}</Text>
              {isCreateLike ? (
                <>
                  <TextInput
                    ref={idInputRef}
                    testID="quick-action-id-input"
                    initialValue={draft.id}
                    onChangeText={handleIdChange}
                    placeholder={t("quickActions.editor.idPlaceholder")}
                    placeholderTextColor={styles.placeholderColor.color}
                    style={styles.input}
                  />
                  <Text style={styles.hint}>
                    {t("quickActions.editor.idHint", { id: draft.id.trim() || "action" })}
                  </Text>
                </>
              ) : (
                <Text style={styles.lockedId} testID="quick-action-id-locked">
                  {t("quickActions.editor.idLockedHint", { id: draft.id })}
                </Text>
              )}
            </View>

            <View style={styles.rowFields}>
              <View style={styles.flexField}>
                <Text style={styles.label}>{t("quickActions.editor.description")}</Text>
                <TextInput
                  testID="quick-action-description-input"
                  initialValue={draft.description}
                  onChangeText={(description) => updateDraft((prev) => ({ ...prev, description }))}
                  placeholder={t("quickActions.editor.descriptionPlaceholder")}
                  placeholderTextColor={styles.placeholderColor.color}
                  style={styles.input}
                />
              </View>
              <View style={styles.orderField}>
                <Text style={styles.label}>{t("quickActions.editor.order")}</Text>
                <TextInput
                  testID="quick-action-order-input"
                  initialValue={draft.orderText}
                  onChangeText={(orderText) => updateDraft((prev) => ({ ...prev, orderText }))}
                  placeholder="0"
                  placeholderTextColor={styles.placeholderColor.color}
                  style={styles.input}
                />
              </View>
            </View>

            {draft.mode === "fallback" ? (
              <>
                <View style={styles.section}>
                  <Text style={styles.label}>{t("quickActions.editor.scriptStructure")}</Text>
                  <SegmentedControl
                    testID="quick-action-script-structure"
                    options={scriptStructureOptions}
                    value={draft.scriptStructure}
                    onValueChange={(scriptStructure) =>
                      updateDraft((prev) => ({ ...prev, scriptStructure }))
                    }
                    size="sm"
                  />
                </View>

                {draft.scriptStructure === "command" ? (
                  <View style={styles.section}>
                    <Text style={styles.label}>{t("quickActions.editor.command")}</Text>
                    <TextInput
                      testID="quick-action-command-input"
                      multiline
                      initialValue={draft.command}
                      onChangeText={(command) => updateDraft((prev) => ({ ...prev, command }))}
                      placeholder={t("quickActions.editor.commandPlaceholder")}
                      placeholderTextColor={styles.placeholderColor.color}
                      style={styles.multilineInput}
                    />
                  </View>
                ) : (
                  <View style={styles.section}>
                    <View style={styles.sectionHeaderRow}>
                      <Text style={styles.label}>{t("quickActions.editor.steps")}</Text>
                      <Button
                        testID="quick-action-add-step"
                        variant="ghost"
                        size="xs"
                        leftIcon={Plus}
                        onPress={handleAddStep}
                      >
                        {t("quickActions.editor.addStep")}
                      </Button>
                    </View>
                    <View style={styles.stepsList}>
                      {draft.steps.map((step, index) => (
                        <View key={step.key} style={styles.stepCard}>
                          <View style={styles.stepHeader}>
                            <Text style={styles.stepIndex}>#{index + 1}</Text>
                            <View style={styles.stepActions}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t("quickActions.editor.moveUp")}
                                disabled={index === 0}
                                onPress={() => handleMoveStep(index, -1)}
                                style={styles.iconBtn}
                              >
                                <ArrowUp size={13} color={styles.iconColor.color} />
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t("quickActions.editor.moveDown")}
                                disabled={index === draft.steps.length - 1}
                                onPress={() => handleMoveStep(index, 1)}
                                style={styles.iconBtn}
                              >
                                <ArrowDown size={13} color={styles.iconColor.color} />
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t("quickActions.editor.removeStep")}
                                disabled={draft.steps.length <= 1}
                                onPress={() => handleRemoveStep(step.key)}
                                style={styles.iconBtn}
                              >
                                <Trash2 size={13} color={styles.iconColor.color} />
                              </Pressable>
                            </View>
                          </View>
                          <TextInput
                            testID={`quick-action-step-name-${index}`}
                            initialValue={step.name}
                            onChangeText={(text) =>
                              updateDraft((prev) => ({
                                ...prev,
                                steps: prev.steps.map((item) =>
                                  item.key === step.key ? { ...item, name: text } : item,
                                ),
                              }))
                            }
                            placeholder={t("quickActions.editor.stepNamePlaceholder")}
                            placeholderTextColor={styles.placeholderColor.color}
                            style={styles.input}
                          />
                          <TextInput
                            testID={`quick-action-step-command-${index}`}
                            initialValue={step.command}
                            onChangeText={(text) =>
                              updateDraft((prev) => ({
                                ...prev,
                                steps: prev.steps.map((item) =>
                                  item.key === step.key ? { ...item, command: text } : item,
                                ),
                              }))
                            }
                            placeholder={t("quickActions.editor.stepCommandPlaceholder")}
                            placeholderTextColor={styles.placeholderColor.color}
                            style={styles.monoInput}
                          />
                        </View>
                      ))}
                    </View>
                  </View>
                )}

                <View style={styles.section}>
                  <Text style={styles.label}>{t("quickActions.editor.promptOptional")}</Text>
                  <TextInput
                    testID="quick-action-prompt-input"
                    multiline
                    initialValue={draft.prompt}
                    onChangeText={(prompt) => updateDraft((prev) => ({ ...prev, prompt }))}
                    placeholder={t("quickActions.editor.fallbackPromptPlaceholder")}
                    placeholderTextColor={styles.placeholderColor.color}
                    style={styles.multilineInput}
                  />
                  <Text style={styles.hint}>{t("quickActions.editor.fallbackPromptHint")}</Text>
                </View>
              </>
            ) : (
              <View style={styles.section}>
                <Text style={styles.label}>{t("quickActions.editor.prompt")}</Text>
                <TextInput
                  testID="quick-action-prompt-input"
                  multiline
                  initialValue={draft.prompt}
                  onChangeText={(prompt) => updateDraft((prev) => ({ ...prev, prompt }))}
                  placeholder={t("quickActions.editor.promptPlaceholder")}
                  placeholderTextColor={styles.placeholderColor.color}
                  style={styles.multilineInput}
                />
              </View>
            )}

            <View style={styles.section}>
              <Text style={styles.label}>{t("quickActions.editor.modelLabel")}</Text>
              <SegmentedControl
                testID="quick-action-model-mode"
                options={modelModeOptions}
                value={draft.modelMode}
                onValueChange={(modelMode) => updateDraft((prev) => ({ ...prev, modelMode }))}
                size="sm"
              />
              {draft.modelMode === "follow" ? (
                <Text style={styles.hint}>{t("quickActions.editor.modelHintFollow")}</Text>
              ) : (
                <CombinedModelSelector
                  providers={selectorProviders}
                  selectedProvider={draft.provider}
                  selectedModel={draft.model}
                  selectionDetail={draft.thinkingOptionId || undefined}
                  onSelect={handleSelectModel}
                  isLoading={snapshot.isLoading}
                  isRetryingProvider={snapshot.isRefreshing}
                  onOpen={() => snapshot.refetchIfStale()}
                  onRetryProvider={(provider) => void snapshot.refresh([provider])}
                  footer={modelSelectorFooter}
                  disabled={isSaving}
                />
              )}
            </View>
          </View>
        )}
        </View>
      </ScrollView>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  sheetBody: {
    padding: 0,
    gap: 0,
  },
  topControls: {
    flexShrink: 0,
    paddingHorizontal: theme.spacing[SHEET_HORIZONTAL_PADDING_SCALE],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[2],
  },
  scroll: {
    flexShrink: 1,
    minHeight: 0,
  },
  content: {
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[SHEET_HORIZONTAL_PADDING_SCALE],
    paddingTop: theme.spacing[1.5],
    paddingBottom: theme.spacing[4],
  },
  contentNoTabs: {
    paddingTop: theme.spacing[4],
  },
  formBody: {
    gap: theme.spacing[3],
  },
  centered: {
    padding: theme.spacing[6],
    alignItems: "center",
    justifyContent: "center",
  },
  section: {
    gap: theme.spacing[1.5],
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  rowFields: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  flexField: {
    flex: 1,
    gap: theme.spacing[1.5],
  },
  orderField: {
    width: 96,
    gap: theme.spacing[1.5],
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
  lockedId: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
  },
  input: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  monoInput: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  multilineInput: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    minHeight: 88,
    textAlignVertical: "top",
  },
  yamlInput: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    minHeight: 240,
    textAlignVertical: "top",
  },
  stepsList: {
    gap: theme.spacing[2],
  },
  stepCard: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[1.5],
  },
  stepHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  stepIndex: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.medium,
  },
  stepActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  iconBtn: {
    padding: 4,
  },
  iconColor: {
    color: theme.colors.foregroundMuted,
  },
  placeholderColor: {
    color: theme.colors.foregroundMuted,
  },
  footerActions: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
