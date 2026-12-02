import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Info, Plus, UsersRound, X } from "lucide-react-native";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  defaultTeamSetup,
  TeamNameSchema,
  TeamRoutingPolicySchema,
  TeamSetupSchema,
  type TeamPreset,
  type TeamPresetLibrary,
  type TeamProfile,
  type TeamRequest,
  type TeamSetup,
  type TeamView,
} from "@omp-desktop/protocol/agent-team";
import { AgentControlTrigger } from "@/composer/agent-controls/control";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  getProviderModelRows,
  type ProviderSelectorProvider,
  type ProviderSelectionModelRow,
} from "@/provider-selection/provider-selection";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";

export type LiveTeamSetup = {
  client: DaemonClient | null;
  view: TeamView | null;
  ready: boolean;
  onRefresh: () => void;
};

export type DraftTeamSetup = {
  client: DaemonClient | null;
  ready: boolean;
  setup: TeamSetup | undefined;
  onApply: (setup: TeamSetup) => void;
};

export type TeamSetupSource = LiveTeamSetup | DraftTeamSetup;

type PresetEditor = { kind: "create" } | { kind: "rename"; preset: TeamPreset };
type PresetRequest = Extract<TeamRequest, { op: "savePreset" | "deletePreset" }>;
type SetupErrorArea = "presets" | "presetEditor" | "apply";
const DEFAULT_SETUP = defaultTeamSetup();
const NO_PRESET = "default";
const INHERIT_MODEL = ":team-inherit";
const MODEL_SELECTION_MODES = ["manual", ...TeamRoutingPolicySchema.options] as const;
const PARALLEL_OPTIONS = Array.from({ length: 8 }, (_, index) => {
  const id = String(index + 1);
  return { id, label: id };
});

function sameModels(a: TeamSetup, b: TeamSetup) {
  const ids = (setup: TeamSetup) => new Set(setup.workers.flatMap(({ modelId }) => modelId ?? []));
  const previous = ids(a);
  const next = ids(b);
  return previous.size === next.size && [...previous].every((id) => next.has(id));
}

async function requestPresets(
  client: DaemonClient,
  input: PresetRequest | { op: "presets" },
): Promise<TeamPresetLibrary> {
  const result = await client.requestAgentTeam(input);
  if (result.kind !== "presets") throw new Error("Unexpected Team preset response");
  return result;
}

function TeamSetupHelp({
  label,
  text,
  detail,
  testID,
}: {
  label: string;
  text: string;
  detail?: string;
  testID: string;
}) {
  const { theme } = useUnistyles();
  const { width } = useWindowDimensions();
  const descriptionId = useId();
  return (
    <Tooltip delayDuration={300} enabledOnMobile openOnPress interactive>
      <TooltipTrigger
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={detail ? `${text} ${detail}` : text}
        aria-describedby={descriptionId}
        style={styles.helpButton}
        hitSlop={6}
        testID={testID}
      >
        <Info size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" maxWidth={Math.min(320, width - 16)}>
        <View nativeID={descriptionId} style={styles.helpContent} testID={`${testID}-content`}>
          <Text style={styles.helpText}>{text}</Text>
          {detail ? <Text style={styles.helpText}>{detail}</Text> : null}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

function TeamWorkerSetupRow({
  worker,
  index,
  modelProviders,
  modelRows,
  modelCatalogReady,
  disabled,
  nameResetKey,
  canRemove,
  onChange,
  onRemove,
  onOpenModels,
}: {
  worker: TeamProfile;
  index: number;
  modelProviders: ProviderSelectorProvider[];
  modelRows: ReadonlyMap<string, ProviderSelectionModelRow>;
  modelCatalogReady: boolean;
  disabled: boolean;
  nameResetKey: string;
  canRemove: boolean;
  onChange: (worker: TeamProfile) => void;
  onRemove: (id: string) => void;
  onOpenModels?: () => void;
}) {
  const { t } = useTranslation();
  const nameLabel = t("teamSetup.workerName", { number: index + 1 });
  const unavailable =
    modelCatalogReady && worker.modelId !== null && !modelRows.has(worker.modelId);
  return (
    <View style={styles.worker} testID={`team-setup-worker-${index}`}>
      <View style={styles.workerLine}>
        <View style={styles.workerName}>
          <FormTextInput
            initialValue={worker.name}
            resetKey={nameResetKey}
            onChangeText={(name) => onChange({ ...worker, name })}
            maxLength={80}
            size="sm"
            editable={!disabled}
            accessibilityLabel={nameLabel}
            testID={`team-setup-worker-name-${index}`}
          />
        </View>
        {canRemove ? (
          <Button
            size="sm"
            variant="ghost"
            leftIcon={X}
            disabled={disabled}
            accessibilityLabel={t("teamSetup.removeWorker", { number: index + 1 })}
            onPress={() => onRemove(worker.id)}
          />
        ) : null}
      </View>
      <CombinedModelSelector
        providers={modelProviders}
        selectedProvider="omp"
        selectedModel={worker.modelId ?? INHERIT_MODEL}
        browseProviders={false}
        presentation="push"
        isLoading={false}
        disabled={disabled}
        onOpen={onOpenModels}
        onSelect={(_, modelId) =>
          onChange({ ...worker, modelId: modelId === INHERIT_MODEL ? null : modelId })
        }
        desktopMinWidth={280}
      />
      {unavailable ? <Text style={styles.hint}>{t("teamSetup.modelUnavailable")}</Text> : null}
    </View>
  );
}

interface TeamSetupDialogProps {
  source: TeamSetupSource;
  providers: ProviderSelectorProvider[];
  running?: boolean;
  disabled?: boolean;
  onOpenModels?: () => void;
}

export function TeamSetupControl({
  showLabel,
  ...dialogProps
}: TeamSetupDialogProps & { showLabel: boolean }) {
  const { t } = useTranslation();
  const title = t("teamSetup.title");
  const { isActiveComposer } = useComposerKeyboardScope();
  const [session, setSession] = useState(0);
  const [visible, setVisible] = useState(false);
  const [confirmed, setConfirmed] = useState<TeamView | null>(null);
  const open = useCallback(() => {
    setSession((previous) => previous + 1);
    setVisible(true);
  }, []);
  const close = useCallback(() => setVisible(false), []);
  useEffect(() => {
    if (!isActiveComposer) close();
  }, [close, isActiveComposer]);
  const acceptConfirmation = useCallback((next: TeamView) => {
    setConfirmed((previous) =>
      !previous || previous.leadId !== next.leadId || next.revision > previous.revision
        ? next
        : previous,
    );
  }, []);

  return (
    <>
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild triggerRefProp="ref">
          <AgentControlTrigger
            icon={UsersRound}
            surface="toolbar"
            label={title}
            accessibilityLabel={title}
            accessibilityState={{ expanded: visible }}
            aria-haspopup="dialog"
            showToolbarLabel={showLabel}
            open={visible}
            onPress={open}
            testID="team-setup-trigger"
          />
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.helpText}>{title}</Text>
        </TooltipContent>
      </Tooltip>
      {/* Keep the close animation; every new opening starts a fresh edit session. */}
      {session > 0 ? (
        <TeamSetupDialog
          key={session}
          {...dialogProps}
          visible={visible}
          onClose={close}
          confirmed={confirmed}
          onConfirmed={acceptConfirmation}
        />
      ) : null}
    </>
  );
}

function TeamSetupDialog({
  source,
  providers,
  running,
  disabled,
  onOpenModels,
  visible,
  onClose,
  confirmed,
  onConfirmed,
}: TeamSetupDialogProps & {
  visible: boolean;
  onClose: () => void;
  confirmed: TeamView | null;
  onConfirmed: (view: TeamView) => void;
}) {
  const { t } = useTranslation();
  const { client, ready } = source;
  const draft = "onApply" in source ? source : null;
  const live = "view" in source ? source : null;
  const liveView = live?.view ?? null;
  const current =
    confirmed &&
    liveView &&
    confirmed.leadId === liveView.leadId &&
    confirmed.revision > liveView.revision
      ? confirmed
      : liveView;
  const baseline = current?.setup ?? draft?.setup ?? DEFAULT_SETUP;
  const phase = current?.cycle?.phase;
  const locked = Boolean(
    live &&
    (running || (phase && phase !== "ready" && phase !== "completed" && phase !== "stopped")),
  );

  const [edited, setEdited] = useState<{
    setup: TeamSetup;
    original: TeamSetup;
    revision: number | null;
  } | null>(null);
  const setup = edited?.setup ?? baseline;
  const inputBaseline = edited?.original ?? baseline;
  const [workerInputVersion, setWorkerInputVersion] = useState(0);
  const [library, setLibrary] = useState<TeamPresetLibrary | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selection, setSelection] = useState(NO_PRESET);
  const [presetOpen, setPresetOpen] = useState(false);
  const [parallelOpen, setParallelOpen] = useState(false);
  const [presetEditor, setPresetEditor] = useState<PresetEditor | null>(null);
  const [presetName, setPresetName] = useState("");
  const [busyArea, setBusyArea] = useState<SetupErrorArea | null>(null);
  const busy = busyArea !== null;
  const [error, setError] = useState<{ area: SetupErrorArea; message: string } | null>(null);
  const [applied, setApplied] = useState(false);
  const busyRef = useRef(false);
  const presetAnchor = useRef<View>(null);
  const parallelAnchor = useRef<View>(null);
  const nameInput = useRef<EditingTextInputHandle>(null);
  const unavailable = !client || !ready || (!draft && !current);
  const canEdit = visible && !unavailable && !disabled && !locked;
  const selectedPreset = library?.presets.find(({ id }) => id === selection) ?? null;

  const catalog = providers.find(({ id }) => id === "omp");
  const inheritLabel = t("teamSetup.inheritLead");
  const { modelProviders, modelRows } = useMemo(() => {
    const label = catalog?.label ?? "OMP";
    const rows = catalog
      ? getProviderModelRows(catalog).filter(({ modelId }) => Boolean(modelId))
      : [];
    const inheritRow: ProviderSelectionModelRow = {
      provider: "omp",
      providerLabel: label,
      modelId: INHERIT_MODEL,
      favoriteKey: `omp:${INHERIT_MODEL}`,
      modelLabel: inheritLabel,
    };
    const provider: ProviderSelectorProvider = {
      id: "omp",
      label,
      modelSelection: { kind: "models", rows: [inheritRow, ...rows] },
    };
    return {
      modelProviders: [provider],
      modelRows: new Map(rows.map((row) => [row.modelId, row])),
    };
  }, [catalog, inheritLabel]);
  const modelCatalogReady =
    catalog?.modelSelection.kind === "models" && !catalog.modelSelection.error;
  const noScoredCandidates =
    modelCatalogReady &&
    setup.modelRouting === "score" &&
    !setup.workers.some(
      ({ modelId }) =>
        modelId !== null && Number.isFinite(modelRows.get(modelId)?.intelligenceScore),
    );
  const routingPolicy = setup.routingPolicy ?? "balanced";
  const modelSelection = setup.modelRouting === "score" ? routingPolicy : "manual";

  const acceptLibrary = useCallback((next: TeamPresetLibrary) => {
    setLibrary((currentLibrary) =>
      !currentLibrary || next.revision >= currentLibrary.revision ? next : currentLibrary,
    );
  }, []);
  useEffect(() => {
    if (!visible || !ready || !client) return;
    let canceled = false;
    void requestPresets(client, { op: "presets" }).then(
      (next) => {
        if (canceled) return;
        acceptLibrary(next);
        setLibraryError(null);
      },
      (failure) => {
        if (!canceled) setLibraryError(toErrorMessage(failure));
      },
    );
    return () => {
      canceled = true;
    };
  }, [acceptLibrary, client, ready, reload, visible]);

  const changeSetup = (next: TeamSetup) => {
    if (!canEdit || busyRef.current) return;
    setEdited((previous) => ({
      original: previous?.original ?? baseline,
      revision: previous ? previous.revision : (current?.revision ?? null),
      setup: next,
    }));
    setError(null);
    setApplied(false);
  };
  const selectPreset = (id: string) => {
    if (!canEdit || busyRef.current) return;
    const preset = library?.presets.find((item) => item.id === id);
    setSelection(preset?.id ?? NO_PRESET);
    setPresetEditor(null);
    setWorkerInputVersion((version) => version + 1);
    changeSetup(preset?.setup ?? DEFAULT_SETUP);
  };
  const changeWorker = (next: TeamProfile) => {
    changeSetup({
      ...setup,
      workers: setup.workers.map((item) => (item.id === next.id ? next : item)),
    });
  };
  const removeWorker = (id: string) => {
    changeSetup({ ...setup, workers: setup.workers.filter((item) => item.id !== id) });
  };
  const addWorker = () => {
    const names = new Set(setup.workers.map(({ name }) => name.trim().toLowerCase()));
    let index = 1;
    let name: string;
    do {
      name = t("teamSetup.workerDefaultName", { number: index++ });
    } while (names.has(name.toLowerCase()));
    changeSetup({
      ...setup,
      workers: [...setup.workers, { id: crypto.randomUUID(), name, modelId: null }],
    });
  };

  const validateSetup = (area: SetupErrorArea, previous?: TeamSetup): TeamSetup | null => {
    const parsed = TeamSetupSchema.safeParse(setup);
    if (!parsed.success) {
      setError({ area, message: t("teamSetup.invalidSetup") });
      return null;
    }
    if (
      noScoredCandidates &&
      (!previous || previous.modelRouting !== "score" || !sameModels(previous, parsed.data))
    ) {
      setError({ area, message: t("teamSetup.noScoredCandidates") });
      return null;
    }
    return parsed.data.modelRouting === "score" ? { ...parsed.data, routingPolicy } : parsed.data;
  };
  const run = async (
    area: SetupErrorArea,
    operation: () => Promise<void>,
    onFailure?: () => void,
  ) => {
    if (busyRef.current || !canEdit) return;
    busyRef.current = true;
    setBusyArea(area);
    setError(null);
    setApplied(false);
    try {
      await operation();
    } catch (failure) {
      setError({ area, message: toErrorMessage(failure) });
      onFailure?.();
    } finally {
      busyRef.current = false;
      setBusyArea(null);
    }
  };
  const apply = () => {
    if (!canEdit || busyRef.current) return;
    const next = validateSetup("apply", live ? baseline : draft?.setup);
    if (!next) return;
    void run(
      "apply",
      async () => {
        if (draft) {
          draft.onApply(next);
        } else if (live && current && client) {
          const result = await client.requestAgentTeam({
            op: "setup",
            leadId: current.leadId,
            setup: next,
            expectedRevision: edited?.revision ?? current.revision,
          });
          if (result.kind !== "team" || !result.team) throw new Error(t("teamTrack.unavailable"));
          onConfirmed(result.team);
          live.onRefresh();
        }
        setEdited(null);
        setApplied(true);
      },
      () => {
        setEdited((previous) => (previous ? { ...previous, revision: null } : previous));
        live?.onRefresh();
      },
    );
  };
  const writePreset = async (request: PresetRequest) => {
    if (!client) throw new Error(t("teamSetup.unavailable"));
    const next = await requestPresets(client, request);
    acceptLibrary(next);
    setLibraryError(null);
    return next;
  };
  const refreshPresets = () => setReload((value) => value + 1);
  const openPresetEditor = (editor: PresetEditor) => {
    setPresetName(editor.kind === "rename" ? editor.preset.name : "");
    setPresetEditor(editor);
    setError(null);
  };
  const savePreset = () => {
    if (!presetEditor || !library) return;
    const name = TeamNameSchema.safeParse(presetName);
    if (!name.success) {
      setError({ area: "presetEditor", message: t("teamSetup.invalidPresetName") });
      nameInput.current?.focus();
      return;
    }
    const preset =
      presetEditor.kind === "rename"
        ? library.presets.find(({ id }) => id === presetEditor.preset.id)
        : undefined;
    if (presetEditor.kind === "rename" && !preset) {
      setError({ area: "presetEditor", message: t("teamSetup.presetUnavailable") });
      return;
    }
    const next = preset?.setup ?? validateSetup("presetEditor");
    if (!next) return;
    void run(
      "presetEditor",
      async () => {
        const result = await writePreset({
          op: "savePreset",
          ...(preset ? { id: preset.id } : {}),
          name: name.data,
          setup: next,
          expectedRevision: library.revision,
        });
        const saved = result.presets.find(
          (item) => item.name.toLowerCase() === name.data.toLowerCase(),
        );
        setSelection(saved?.id ?? NO_PRESET);
        setPresetEditor(null);
      },
      () => {
        refreshPresets();
        nameInput.current?.focus();
      },
    );
  };
  const updatePreset = () => {
    if (!selectedPreset || !library) return;
    const next = validateSetup("presets", selectedPreset.setup);
    if (!next) return;
    void run(
      "presets",
      async () => {
        await writePreset({
          op: "savePreset",
          id: selectedPreset.id,
          name: selectedPreset.name,
          setup: next,
          expectedRevision: library.revision,
        });
      },
      refreshPresets,
    );
  };
  const deletePreset = () => {
    if (!selectedPreset || !library) return;
    void run(
      "presets",
      async () => {
        const confirmedDelete = await confirmDialog({
          title: t("teamSetup.deleteTitle", { name: selectedPreset.name }),
          message: t("teamSetup.deleteMessage"),
          confirmLabel: t("common.actions.delete"),
          destructive: true,
        });
        if (!confirmedDelete) return;
        await writePreset({
          op: "deletePreset",
          id: selectedPreset.id,
          expectedRevision: library.revision,
        });
        setSelection(NO_PRESET);
        setPresetEditor(null);
      },
      refreshPresets,
    );
  };

  const renderError = (area: SetupErrorArea) =>
    error?.area === area ? (
      <Text style={styles.error} accessibilityRole="alert" testID="team-setup-error">
        {error.message}
      </Text>
    ) : null;

  const status = locked
    ? t("teamSetup.locked")
    : unavailable
      ? t("teamSetup.unavailable")
      : applied
        ? t("teamSetup.applied")
        : null;

  return (
    <AdaptiveModalSheet
      header={{ title: t("teamSetup.title") }}
      visible={visible}
      onClose={onClose}
      testID="team-setup-dialog"
      sizeContentToCurrentSnapPoint
      footer={
        <View style={styles.footer} testID="team-setup-footer">
          {status ? (
            <Text style={styles.hint} role="status" accessibilityLiveRegion="polite">
              {status}
            </Text>
          ) : null}
          {renderError("apply")}
          <Button
            size="sm"
            style={styles.applyButton}
            onPress={apply}
            disabled={!canEdit || busy}
            loading={busyArea === "apply"}
            testID="team-setup-apply"
          >
            {t("teamSetup.apply")}
          </Button>
        </View>
      }
    >
      <View style={styles.form} testID="team-setup-form">
        <View style={styles.section}>
          <Text style={styles.heading} role="heading">
            {t("teamSetup.presets")}
          </Text>
          <ComboboxTrigger
            ref={presetAnchor}
            style={styles.select}
            block
            accessibilityRole="button"
            accessibilityLabel={t("teamSetup.presets")}
            accessibilityState={{ expanded: presetOpen }}
            onPress={() => setPresetOpen(!presetOpen)}
            disabled={!canEdit || busy || !library}
            testID="team-setup-presets"
          >
            <Text style={[styles.selectText, styles.presetValue]} numberOfLines={1}>
              {selectedPreset?.name ?? t("teamSetup.noPreset")}
            </Text>
          </ComboboxTrigger>
          <Combobox
            anchorRef={presetAnchor}
            open={presetOpen && canEdit && !busy}
            onOpenChange={setPresetOpen}
            presentation="push"
            title={t("teamSetup.presets")}
            desktopPlacement="bottom-start"
            desktopMinWidth={220}
            searchable={false}
            value={selectedPreset?.id ?? NO_PRESET}
            onSelect={selectPreset}
            options={[
              { id: NO_PRESET, label: t("teamSetup.noPreset") },
              ...(library?.presets.map(({ id, name }) => ({ id, label: name })) ?? []),
            ]}
          />
          <View style={styles.actions}>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => openPresetEditor({ kind: "create" })}
              disabled={!canEdit || busy || !library || presetEditor?.kind === "create"}
              testID="team-setup-save-as"
            >
              {t("teamSetup.saveAs")}
            </Button>
            {selectedPreset ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={updatePreset}
                  disabled={!canEdit || busy}
                  testID="team-setup-preset-update"
                >
                  {t("teamSetup.updatePreset")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => openPresetEditor({ kind: "rename", preset: selectedPreset })}
                  disabled={!canEdit || busy || presetEditor?.kind === "rename"}
                  testID="team-setup-preset-rename"
                >
                  {t("teamSetup.renamePreset")}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onPress={deletePreset}
                  disabled={!canEdit || busy}
                  testID="team-setup-preset-delete"
                >
                  {t("common.actions.delete")}
                </Button>
              </>
            ) : null}
          </View>
          {libraryError ? (
            <View style={styles.workerLine}>
              <Text style={styles.error} accessibilityRole="alert">
                {libraryError}
              </Text>
              <Button variant="ghost" size="sm" disabled={!ready} onPress={refreshPresets}>
                {t("common.actions.retry")}
              </Button>
            </View>
          ) : null}
          {renderError("presets")}
          {presetEditor ? (
            <Field label={t("teamSetup.presetName")}>
              <FormTextInput
                key={presetEditor.kind}
                ref={nameInput}
                initialValue={presetEditor.kind === "rename" ? presetEditor.preset.name : ""}
                onChangeText={setPresetName}
                maxLength={80}
                autoFocus
                editable={canEdit}
                onSubmitEditing={savePreset}
                accessibilityLabel={t("teamSetup.presetName")}
                testID="team-setup-preset-name"
              />
              {renderError("presetEditor")}
              <View style={styles.actions}>
                <Button
                  size="sm"
                  onPress={savePreset}
                  disabled={!canEdit || busy}
                  testID="team-setup-save-preset"
                >
                  {t("teamSetup.savePreset")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    setPresetEditor(null);
                    if (error?.area === "presetEditor") setError(null);
                  }}
                  disabled={busy}
                >
                  {t("common.actions.cancel")}
                </Button>
              </View>
            </Field>
          ) : null}
        </View>
        <View style={[styles.section, styles.divider]}>
          <Text style={styles.heading} role="heading">
            {t("teamSetup.workerProfiles")}
          </Text>
          {setup.workers.map((worker, index) => (
            <TeamWorkerSetupRow
              key={worker.id}
              worker={worker}
              index={index}
              nameResetKey={`${workerInputVersion}:${inputBaseline.workers.find(({ id }) => id === worker.id)?.name ?? ""}`}
              modelProviders={modelProviders}
              modelRows={modelRows}
              modelCatalogReady={modelCatalogReady}
              disabled={!canEdit || busy}
              canRemove={setup.workers.length > 1}
              onChange={changeWorker}
              onRemove={removeWorker}
              onOpenModels={onOpenModels}
            />
          ))}
          <Button
            variant="ghost"
            size="sm"
            leftIcon={Plus}
            onPress={addWorker}
            disabled={!canEdit || busy || setup.workers.length >= 8}
            testID="team-setup-add-worker"
          >
            {t("teamSetup.addWorker")}
          </Button>
        </View>
        <View style={[styles.section, styles.divider]}>
          <Text style={styles.heading} role="heading">
            {t("teamSetup.executionRules")}
          </Text>
          <View
            role="group"
            accessibilityLabel={t("teamSetup.modelSelection")}
            style={styles.setting}
            testID="team-setup-routing-policy-field"
          >
            <View style={styles.settingLabel}>
              <Text style={styles.label}>{t("teamSetup.modelSelection")}</Text>
              <TeamSetupHelp
                label={t("teamSetup.modelSelectionHelpLabel")}
                text={t("teamSetup.scoreHelp")}
                detail={t("teamSetup.pricingHelp")}
                testID="team-setup-routing-help"
              />
            </View>
            <SegmentedControl
              size="sm"
              value={modelSelection}
              options={MODEL_SELECTION_MODES.map((value) => ({
                value,
                label: t(`teamSetup.selectionMode.${value}`),
                disabled: !canEdit || busy,
                testID: `team-setup-routing-policy-${value}`,
              }))}
              onValueChange={(value) =>
                changeSetup(
                  value === "manual"
                    ? { ...setup, modelRouting: "manual" }
                    : { ...setup, modelRouting: "score", routingPolicy: value },
                )
              }
              style={styles.policyOptions}
              testID="team-setup-routing-policy"
            />
            {noScoredCandidates ? (
              <Text
                style={styles.error}
                accessibilityRole="alert"
                testID="team-setup-routing-policy-error"
              >
                {t("teamSetup.noScoredCandidates")}
              </Text>
            ) : null}
          </View>
          <View style={styles.settingLine}>
            <Text style={styles.label}>{t("teamSetup.maxParallel")}</Text>
            <ComboboxTrigger
              ref={parallelAnchor}
              style={[styles.select, styles.parallelSelect]}
              accessibilityRole="button"
              accessibilityLabel={`${t("teamSetup.maxParallel")}: ${setup.maxParallel}`}
              accessibilityState={{ expanded: parallelOpen }}
              onPress={() => setParallelOpen(!parallelOpen)}
              disabled={!canEdit || busy}
              testID="team-setup-max-parallel"
            >
              <Text style={styles.selectText}>{setup.maxParallel}</Text>
            </ComboboxTrigger>
            <Combobox
              anchorRef={parallelAnchor}
              open={parallelOpen && canEdit && !busy}
              onOpenChange={setParallelOpen}
              presentation="push"
              title={t("teamSetup.maxParallel")}
              desktopPlacement="bottom-start"
              searchable={false}
              value={String(setup.maxParallel)}
              onSelect={(value) => changeSetup({ ...setup, maxParallel: Number(value) })}
              options={PARALLEL_OPTIONS}
            />
          </View>
          <View style={styles.settingLine}>
            <View style={styles.settingLabel}>
              <Text style={styles.label}>{t("teamSetup.reviewGate")}</Text>
              <TeamSetupHelp
                label={t("teamSetup.reviewGateHelpLabel")}
                text={t("teamSetup.reviewGateHelp")}
                testID="team-setup-review-help"
              />
            </View>
            <Switch
              accessibilityLabel={t("teamSetup.reviewGate")}
              value={setup.reviewGate === true}
              onValueChange={(reviewGate) => changeSetup({ ...setup, reviewGate })}
              disabled={!canEdit || busy}
              testID="team-setup-review-gate"
            />
          </View>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[2] },
  heading: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  form: { gap: theme.spacing[4] },
  footer: { flex: 1, gap: theme.spacing[2] },
  applyButton: { alignSelf: "flex-end" },
  worker: {
    gap: theme.spacing[1],
    backgroundColor: theme.colors.surface0,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[2],
  },
  workerLine: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  workerName: { flex: 1, minWidth: 0 },
  select: {
    minHeight: 34,
    paddingHorizontal: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    justifyContent: "center",
  },
  selectText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  presetValue: { flex: 1, minWidth: 0 },
  parallelSelect: { flexShrink: 0 },
  divider: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[4],
  },
  setting: { gap: theme.spacing[1], minWidth: 0 },
  settingLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    minHeight: 34,
  },
  settingLabel: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  policyOptions: { flexWrap: "wrap", maxWidth: "100%" },
  label: { flexShrink: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  helpButton: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    minWidth: theme.spacing[6],
    minHeight: theme.spacing[6],
    borderRadius: theme.borderRadius.md,
  },
  helpContent: { gap: theme.spacing[1] },
  helpText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
  error: { flexShrink: 1, color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
