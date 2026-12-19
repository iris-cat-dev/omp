import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  CircleMinus,
  Crown,
  Gauge,
  Info,
  Minus,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  User,
  UsersRound,
  Wallet,
} from "lucide-react-native";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  defaultTeamSetup,
  isTeamCodexModel,
  TeamNameSchema,
  TeamRoutingPolicySchema,
  TeamSetupSchema,
  type TeamPreset,
  type TeamPresetLibrary,
  type TeamProfile,
  type TeamRequest,
  type TeamSetup,
  type TeamView,
  type TeamWorkerProvider,
} from "@omp-desktop/protocol/agent-team";
import { AgentControlTrigger } from "@/composer/agent-controls/control";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { formatOmpAccountSelectionLabel } from "@/components/omp-provider-accounts";
import {
  formatOmpAccountPlanLabel,
  resolveOmpRemainingQuotaPct,
  shouldShowOmpFiveHourQuota,
} from "@/components/omp-provider-quota";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useOmpProviderAccountQuota } from "@/hooks/use-omp-account-quota";
import {
  getProviderModelRows,
  type ProviderSelectorProvider,
  type ProviderSelectionModelRow,
} from "@/provider-selection/provider-selection";
import { formatPct } from "@/provider-usage/format";
import type { Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import {
  TeamModelDropdown,
  type TeamAccountOption,
  type TeamModelSelectionValue,
} from "./team-model-dropdown";

export interface LiveTeamSetup {
  client: DaemonClient | null;
  serverId: string;
  view: TeamView | null;
  ready: boolean;
  onRefresh: () => void;
  onOpenWorkbenchSetup?: () => void;
  leadProvider?: TeamWorkerProvider;
  leadModelId?: string | null;
  leadThinkingOptionId?: string | null;
  leadName?: string | null;
  onSelectLeadModel?: (selection: TeamModelSelectionValue) => void | Promise<void>;
  onRenameLead?: (name: string) => void | Promise<void>;
  liveAntigravityModelOptions?: readonly { id: string; label: string }[];
  liveAntigravityThinkingOptions?: readonly { id: string; label: string }[];
  antigravityAvailable?: boolean;
  externalWorkersSupported?: boolean;
  quotaProviders?: readonly ProviderSelectorProvider[];
}

export interface DraftTeamSetup {
  client: DaemonClient | null;
  serverId: string;
  ready: boolean;
  setup: TeamSetup | undefined;
  onApply: (setup: TeamSetup) => void;
  onOpenWorkbenchSetup?: () => void;
  leadProvider?: TeamWorkerProvider;
  leadModelId?: string | null;
  leadThinkingOptionId?: string | null;
  leadName?: string | null;
  onSelectLeadModel?: (selection: TeamModelSelectionValue) => void | Promise<void>;
  antigravityModelOptions?: readonly { id: string; label: string }[];
  antigravityThinkingOptions?: readonly { id: string; label: string }[];
  antigravityAvailable?: boolean;
  externalWorkersSupported?: boolean;
  quotaProviders?: readonly ProviderSelectorProvider[];
}
export type TeamSetupSource = LiveTeamSetup | DraftTeamSetup;

type PresetEditor = { kind: "create" } | { kind: "rename"; preset: TeamPreset };
type PresetRequest = Extract<TeamRequest, { op: "savePreset" | "deletePreset" }>;
type SetupErrorArea = "presets" | "presetEditor" | "apply";
const DEFAULT_SETUP = defaultTeamSetup();
const NO_PRESET = "default";
const MODEL_SELECTION_MODES = ["manual", ...TeamRoutingPolicySchema.options] as const;
const MODEL_SELECTION_ICONS: Record<
  (typeof MODEL_SELECTION_MODES)[number],
  (props: { color: string; size: number }) => ReactNode
> = {
  manual: ({ color, size }) => <SlidersHorizontal color={color} size={size} />,
  cheap: ({ color, size }) => <Wallet color={color} size={size} />,
  balanced: ({ color, size }) => <Gauge color={color} size={size} />,
  best: ({ color, size }) => <Sparkles color={color} size={size} />,
};

const ThemedCrown = withUnistyles(Crown);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedUser = withUnistyles(User);
const ThemedInfo = withUnistyles(Info);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const leadIconProps = (theme: Theme) => ({ color: theme.colors.accent });
const mutedIconProps = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const helpIconProps = (theme: Theme) => ({
  size: theme.iconSize.sm,
  color: theme.colors.foregroundMuted,
});

function sameModels(a: TeamSetup, b: TeamSetup) {
  const ids = (setup: TeamSetup) =>
    new Set(
      setup.workers.flatMap((worker) =>
        (worker.provider ?? "omp") === "omp" && worker.modelId !== null ? [worker.modelId] : [],
      ),
    );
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

function nextUniqueWorkerName(
  workers: readonly TeamProfile[],
  makeLabel: (index: number) => string,
): string {
  const names = new Set(workers.map(({ name }) => name.trim().toLowerCase()));
  let index = 1;
  let name: string;
  do {
    name = makeLabel(index++);
  } while (names.has(name.toLowerCase()));
  return name;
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
        <ThemedInfo uniProps={helpIconProps} />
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

function InlineCountControl({
  label,
  value,
  min,
  max,
  disabled,
  decreaseLabel,
  increaseLabel,
  testID,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  decreaseLabel: string;
  increaseLabel: string;
  testID: string;
  onChange: (next: number) => void;
}) {
  const handleDec = useCallback(() => onChange(Math.max(min, value - 1)), [min, onChange, value]);
  const handleInc = useCallback(() => onChange(Math.min(max, value + 1)), [max, onChange, value]);
  return (
    <View style={styles.countGroup} testID={testID}>
      <Text style={styles.countLabel}>{label}</Text>
      <View style={styles.countBox}>
        <Button
          size="xs"
          variant="ghost"
          leftIcon={Minus}
          disabled={disabled || value <= min}
          accessibilityLabel={decreaseLabel}
          onPress={handleDec}
          testID={`${testID}-dec`}
        />
        <Text style={styles.countValue} testID={`${testID}-value`}>
          {value}
        </Text>
        <Button
          size="xs"
          variant="ghost"
          leftIcon={Plus}
          disabled={disabled || value >= max}
          accessibilityLabel={increaseLabel}
          onPress={handleInc}
          testID={`${testID}-inc`}
        />
      </View>
    </View>
  );
}

function TeamWorkerRow({
  worker,
  index,
  ompRows,
  modelRows,
  accountOptions,
  modelCatalogReady,
  externalWorkersSupported,
  antigravityAvailable,
  agyModelOptions,
  agyThinkingOptions,
  disabled,
  nameResetKey,
  canRemove,
  onChange,
  onRemove,
  onOpenModels,
}: {
  worker: TeamProfile;
  index: number;
  ompRows: readonly ProviderSelectionModelRow[];
  modelRows: ReadonlyMap<string, ProviderSelectionModelRow>;
  accountOptions?: readonly TeamAccountOption[];
  modelCatalogReady: boolean;
  externalWorkersSupported: boolean;
  antigravityAvailable: boolean;
  agyModelOptions?: readonly { id: string; label: string }[];
  agyThinkingOptions?: readonly { id: string; label: string }[];
  disabled: boolean;
  nameResetKey: string;
  canRemove: boolean;
  onChange: (worker: TeamProfile) => void;
  onRemove: (id: string) => void;
  onOpenModels?: () => void;
}) {
  const { t } = useTranslation();
  const provider = worker.provider ?? "omp";
  const nameLabel = t("teamSetup.workerName", { number: index + 1 });
  const ompModelUnavailable =
    provider === "omp" &&
    modelCatalogReady &&
    worker.modelId !== null &&
    !modelRows.has(worker.modelId);
  const agyUnavailable = provider === "antigravity" && !antigravityAvailable;

  const modelValue = useMemo<TeamModelSelectionValue>(
    () => ({
      provider,
      modelId: worker.modelId,
      thinkingOptionId: worker.thinkingOptionId ?? null,
      accountId: worker.accountId,
    }),
    [provider, worker.accountId, worker.modelId, worker.thinkingOptionId],
  );

  const handleNameChange = useCallback(
    (name: string) => onChange({ ...worker, name }),
    [onChange, worker],
  );
  const handleModelSelect = useCallback(
    (next: TeamModelSelectionValue) => {
      onChange({
        id: worker.id,
        name: worker.name,
        ...(next.provider === "antigravity" ? { provider: "antigravity" as const } : {}),
        modelId: next.modelId,
        ...(next.thinkingOptionId ? { thinkingOptionId: next.thinkingOptionId } : {}),
        ...(next.accountId ? { accountId: next.accountId } : {}),
      });
    },
    [onChange, worker.id, worker.name],
  );
  const handleRemove = useCallback(() => onRemove(worker.id), [onRemove, worker.id]);

  return (
    <View style={styles.memberRowBlock} testID={`team-setup-worker-${index}`}>
      <View style={styles.memberRow}>
        <View style={styles.roleCol}>
          <ThemedUser size={15} uniProps={mutedIconProps} />
          <View style={styles.workerNameWrap}>
            <FormTextInput
              initialValue={worker.name}
              resetKey={nameResetKey}
              onChangeText={handleNameChange}
              maxLength={80}
              size="sm"
              editable={!disabled}
              accessibilityLabel={nameLabel}
              style={styles.inlineNameInput}
              testID={`team-setup-worker-name-${index}`}
            />
          </View>
        </View>

        <View style={styles.modelCol}>
          <TeamModelDropdown
            value={modelValue}
            ompRows={ompRows}
            modelRows={modelRows}
            accountOptions={accountOptions}
            allowInherit
            allowOmpThinking
            allowAntigravity={externalWorkersSupported || provider === "antigravity"}
            antigravityAvailable={antigravityAvailable}
            agyModelOptions={agyModelOptions}
            agyThinkingOptions={agyThinkingOptions}
            disabled={disabled}
            accessibilityLabel={`${worker.name} ${t("teamSetup.selectModelPlaceholder")}`}
            testID={`team-setup-worker-model-${index}`}
            onOpen={onOpenModels}
            onSelect={handleModelSelect}
          />
        </View>

        <View style={styles.trailingCol}>
          <Button
            size="xs"
            variant="ghost"
            leftIcon={CircleMinus}
            disabled={disabled || !canRemove}
            accessibilityLabel={t("teamSetup.removeWorker", { number: index + 1 })}
            onPress={handleRemove}
            testID={`team-setup-worker-remove-${index}`}
          />
        </View>
      </View>

      {ompModelUnavailable ? (
        <Text style={styles.rowWarning}>{t("teamSetup.modelUnavailable")}</Text>
      ) : null}
      {agyUnavailable ? (
        <Text style={styles.rowWarning} accessibilityRole="alert">
          {t("teamSetup.antigravityUnavailable")}
        </Text>
      ) : null}
    </View>
  );
}

export interface TeamSetupEditorProps {
  source: TeamSetupSource;
  providers: ProviderSelectorProvider[];
  running?: boolean;
  disabled?: boolean;
  onOpenModels?: () => void;
  embedded?: boolean;
  visible?: boolean;
  confirmed?: TeamView | null;
  onConfirmed?: (view: TeamView) => void;
}

export function TeamSetupEditor({
  source,
  providers,
  running,
  disabled,
  onOpenModels,
  embedded = true,
  visible = true,
  confirmed = null,
  onConfirmed,
}: TeamSetupEditorProps) {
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
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [library, setLibrary] = useState<TeamPresetLibrary | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selection, setSelection] = useState(NO_PRESET);
  const [presetOpen, setPresetOpen] = useState(false);
  const [presetEditor, setPresetEditor] = useState<PresetEditor | null>(null);
  const [presetName, setPresetName] = useState("");
  const [busyArea, setBusyArea] = useState<SetupErrorArea | null>(null);
  const busy = busyArea !== null;
  const [error, setError] = useState<{ area: SetupErrorArea; message: string } | null>(null);
  const [applied, setApplied] = useState(false);
  const busyRef = useRef(false);
  const presetAnchor = useRef<View>(null);
  const nameInput = useRef<EditingTextInputHandle>(null);
  const unavailable = !client || !ready || (!draft && !current);
  const canEdit = visible && !unavailable && !disabled && !locked;
  const selectedPreset = library?.presets.find(({ id }) => id === selection) ?? null;

  const antigravityEntry = providers.find(({ id }) => id === "antigravity");
  const antigravityAvailable =
    source.antigravityAvailable ??
    Boolean(
      antigravityEntry?.modelSelection.kind === "models" &&
      antigravityEntry.modelSelection.rows.length > 0,
    );
  const externalWorkersSupported =
    source.externalWorkersSupported ??
    (client?.getLastServerInfoMessage?.()?.features?.ompTeamExternalWorkers === true ||
      antigravityAvailable);
  const leadProvider: TeamWorkerProvider = source.leadProvider ?? "omp";
  const leadIsCodex = isTeamCodexModel(leadProvider, source.leadModelId);
  const supportsAccounts =
    client?.getLastServerInfoMessage?.()?.features?.ompTeamAccountSelection === true;
  const { accounts, error: accountQuotaError } = useOmpProviderAccountQuota(
    source.serverId,
    "openai-codex",
    visible &&
      ready &&
      supportsAccounts &&
      (leadIsCodex ||
        isTeamCodexModel(setup.reviewerProvider, setup.reviewerModelId) ||
        setup.workers.some(({ provider, modelId }) => isTeamCodexModel(provider, modelId))),
  );
  const accountOptions: TeamAccountOption[] | undefined = supportsAccounts
    ? accounts.map((account, index) => {
        const quota =
          !accountQuotaError && account.quota?.status === "available" ? account.quota : undefined;
        const fiveHour =
          quota?.fiveHourLimitReached === true
            ? 0
            : resolveOmpRemainingQuotaPct(quota?.fiveHourUsedPct);
        const weekly = resolveOmpRemainingQuotaPct(quota?.weeklyUsedPct);
        let quotaSummary = t("providerUsage.usageUnknown");
        if (fiveHour !== null || weekly !== null) {
          const weeklyLabel =
            weekly === null ? "—" : t("providerUsage.amountLeft", { amount: formatPct(weekly) });
          quotaSummary = `${t("agentControls.quota.weekly")} ${weeklyLabel}`;
          if (shouldShowOmpFiveHourQuota(quota)) {
            const fiveHourLabel =
              fiveHour === null
                ? "—"
                : t("providerUsage.amountLeft", { amount: formatPct(fiveHour) });
            quotaSummary = `${t("agentControls.quota.fiveHour")} ${fiveHourLabel} · ${quotaSummary}`;
          }
        }

        return {
          id: String(account.credentialId),
          label: formatOmpAccountSelectionLabel({
            note: account.note,
            identityKey: account.identityKey,
            fallback: t("agentControls.quota.account", {
              number: account.accountNumber ?? index + 1,
            }),
          }),
          plan: formatOmpAccountPlanLabel("openai-codex", account.quota?.planLabel),
          quotaSummary,
        };
      })
    : undefined;

  const fallbackAgyModelOptions = useMemo(() => {
    if (antigravityEntry?.modelSelection.kind !== "models") return undefined;
    const rows = antigravityEntry.modelSelection.rows.filter((row) => Boolean(row.modelId));
    return rows.length > 0
      ? rows.map((row) => ({ id: row.modelId, label: row.modelLabel }))
      : undefined;
  }, [antigravityEntry]);
  const agyModelOptions =
    live?.liveAntigravityModelOptions ?? draft?.antigravityModelOptions ?? fallbackAgyModelOptions;
  const agyThinkingOptions =
    live?.liveAntigravityThinkingOptions ?? draft?.antigravityThinkingOptions;
  const catalog = providers.find(({ id }) => id === "omp");
  const { ompRows, modelRows } = useMemo(() => {
    const rows = catalog
      ? getProviderModelRows(catalog).filter(({ modelId }) => Boolean(modelId))
      : [];
    return {
      ompRows: rows,
      modelRows: new Map(rows.map((row) => [row.modelId, row])),
    };
  }, [catalog]);
  const modelCatalogReady =
    catalog?.modelSelection.kind === "models" && !catalog.modelSelection.error;
  const noScoredCandidates =
    modelCatalogReady &&
    setup.modelRouting === "score" &&
    !setup.workers.some(
      (worker) =>
        (worker.provider ?? "omp") === "omp" &&
        worker.modelId !== null &&
        Number.isFinite(modelRows.get(worker.modelId)?.intelligenceScore),
    );
  const routingPolicy = setup.routingPolicy ?? "balanced";
  const modelSelection = setup.modelRouting === "score" ? routingPolicy : "manual";
  const hasUnsavedChanges = edited !== null;

  const acceptLibrary = useCallback((next: TeamPresetLibrary) => {
    setLibrary((currentLibrary) =>
      !currentLibrary || next.revision >= currentLibrary.revision ? next : currentLibrary,
    );
  }, []);
  useEffect(() => {
    if (!visible || !ready || !client) return undefined;
    let canceled = false;
    void (async () => {
      try {
        const next = await requestPresets(client, { op: "presets" });
        if (canceled) return;
        acceptLibrary(next);
        setLibraryError(null);
      } catch (failure) {
        if (!canceled) setLibraryError(toErrorMessage(failure));
      }
    })();
    return () => {
      canceled = true;
    };
  }, [acceptLibrary, client, ready, reload, visible]);

  const changeSetup = useCallback(
    (next: TeamSetup) => {
      if (!canEdit || busyRef.current) return;
      setEdited((previous) => ({
        original: previous?.original ?? baseline,
        revision: previous ? previous.revision : (current?.revision ?? null),
        setup: next,
      }));
      setError(null);
      setApplied(false);
    },
    [baseline, canEdit, current?.revision],
  );
  const selectPreset = useCallback(
    (id: string) => {
      if (!canEdit || busyRef.current) return;
      const preset = library?.presets.find((item) => item.id === id);
      setSelection(preset?.id ?? NO_PRESET);
      setPresetEditor(null);
      setWorkerInputVersion((version) => version + 1);
      const next = preset?.setup ?? DEFAULT_SETUP;
      if (next.leadAccountId && !leadIsCodex) {
        const withoutPin = { ...next };
        delete withoutPin.leadAccountId;
        changeSetup(withoutPin);
      } else {
        changeSetup(next);
      }
    },
    [canEdit, changeSetup, leadIsCodex, library?.presets],
  );
  const changeWorker = useCallback(
    (next: TeamProfile) => {
      changeSetup({
        ...setup,
        workers: setup.workers.map((item) => (item.id === next.id ? next : item)),
      });
    },
    [changeSetup, setup],
  );
  const removeWorker = useCallback(
    (id: string) => {
      if (setup.workers.length <= 1) return;
      changeSetup({ ...setup, workers: setup.workers.filter((item) => item.id !== id) });
    },
    [changeSetup, setup],
  );
  const setWorkerCount = useCallback(
    (targetCount: number) => {
      const clamped = Math.max(1, Math.min(8, targetCount));
      if (clamped === setup.workers.length) return;
      if (clamped < setup.workers.length) {
        changeSetup({ ...setup, workers: setup.workers.slice(0, clamped) });
        return;
      }
      const nextWorkers = [...setup.workers];
      while (nextWorkers.length < clamped) {
        const name = nextUniqueWorkerName(nextWorkers, (index) =>
          t("teamSetup.workerDefaultName", { number: index }),
        );
        nextWorkers.push({ id: crypto.randomUUID(), name, modelId: null });
      }
      changeSetup({ ...setup, workers: nextWorkers });
    },
    [changeSetup, setup, t],
  );
  const setMaxParallel = useCallback(
    (maxParallel: number) => changeSetup({ ...setup, maxParallel }),
    [changeSetup, setup],
  );

  const leadModelValue = useMemo<TeamModelSelectionValue>(
    () => ({
      provider: leadProvider,
      modelId: source.leadModelId ?? null,
      thinkingOptionId: source.leadThinkingOptionId ?? null,
      accountId: leadIsCodex ? setup.leadAccountId : undefined,
    }),
    [
      leadIsCodex,
      leadProvider,
      setup.leadAccountId,
      source.leadModelId,
      source.leadThinkingOptionId,
    ],
  );
  const handleSelectLeadModel = useCallback(
    (next: TeamModelSelectionValue) => {
      if (
        next.provider !== leadModelValue.provider ||
        next.modelId !== leadModelValue.modelId ||
        (next.thinkingOptionId ?? null) !== leadModelValue.thinkingOptionId
      ) {
        void source.onSelectLeadModel?.(next);
      }
      if (next.accountId !== setup.leadAccountId) {
        const updated = { ...setup };
        if (next.accountId) updated.leadAccountId = next.accountId;
        else delete updated.leadAccountId;
        changeSetup(updated);
      }
    },
    [changeSetup, leadModelValue, setup, source],
  );
  const handleLeadNameChange = useCallback(
    (rawName: string) => {
      const trimmed = rawName.trim();
      if (!trimmed) {
        if (setup.leadName === undefined) return;
        const next = { ...setup };
        delete next.leadName;
        changeSetup(next);
        return;
      }
      if (setup.leadName === trimmed) return;
      changeSetup({ ...setup, leadName: trimmed });
    },
    [changeSetup, setup],
  );
  const reviewerProvider: TeamWorkerProvider = setup.reviewerProvider ?? "omp";
  const reviewerModelValue = useMemo<TeamModelSelectionValue>(
    () => ({
      provider: reviewerProvider,
      modelId: setup.reviewerModelId ?? null,
      thinkingOptionId: setup.reviewerThinkingOptionId ?? null,
      accountId: setup.reviewerAccountId,
    }),
    [
      reviewerProvider,
      setup.reviewerAccountId,
      setup.reviewerModelId,
      setup.reviewerThinkingOptionId,
    ],
  );
  const handleReviewerNameChange = useCallback(
    (rawName: string) => {
      const trimmed = rawName.trim();
      if (!trimmed) {
        if (setup.reviewerName === undefined) return;
        const next = { ...setup };
        delete next.reviewerName;
        changeSetup(next);
        return;
      }
      if (setup.reviewerName === trimmed) return;
      changeSetup({ ...setup, reviewerName: trimmed });
    },
    [changeSetup, setup],
  );
  const handleSelectReviewerModel = useCallback(
    (next: TeamModelSelectionValue) => {
      if (
        next.provider === reviewerModelValue.provider &&
        next.modelId === reviewerModelValue.modelId &&
        (next.thinkingOptionId ?? null) === reviewerModelValue.thinkingOptionId &&
        next.accountId === reviewerModelValue.accountId
      )
        return;
      const updated = { ...setup };
      if (next.provider === "antigravity") updated.reviewerProvider = next.provider;
      else delete updated.reviewerProvider;
      if (next.provider === "antigravity" || next.modelId) updated.reviewerModelId = next.modelId;
      else delete updated.reviewerModelId;
      if (next.thinkingOptionId) updated.reviewerThinkingOptionId = next.thinkingOptionId;
      else delete updated.reviewerThinkingOptionId;
      if (next.accountId) updated.reviewerAccountId = next.accountId;
      else delete updated.reviewerAccountId;
      changeSetup(updated);
    },
    [changeSetup, reviewerModelValue, setup],
  );
  const reviewerModelUnavailable =
    reviewerProvider === "omp" &&
    Boolean(setup.reviewerModelId) &&
    modelRows.size > 0 &&
    !modelRows.has(setup.reviewerModelId!);
  const reviewerAgyUnavailable = reviewerProvider === "antigravity" && !antigravityAvailable;
  const validateSetup = (area: SetupErrorArea, previous?: TeamSetup): TeamSetup | null => {
    const parsed = TeamSetupSchema.safeParse(setup);
    if (!parsed.success) {
      setError({ area, message: t("teamSetup.invalidSetup") });
      return null;
    }
    if (!leadIsCodex) delete parsed.data.leadAccountId;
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
          if (live.onRenameLead && next.leadName && next.leadName !== baseline.leadName) {
            await live.onRenameLead(next.leadName);
          }
          onConfirmed?.(result.team);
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
          confirmLabel: t("teamSetup.deletePreset"),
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

  let status: string | null = null;
  if (locked) status = t("teamSetup.locked");
  else if (unavailable) status = t("teamSetup.unavailable");
  else if (applied) status = t("teamSetup.applied");
  else if (hasUnsavedChanges) status = t("teamSetup.unsavedChanges");

  const showRulesBody =
    rulesExpanded ||
    noScoredCandidates ||
    error?.area === "presets" ||
    error?.area === "presetEditor" ||
    presetEditor !== null;
  const rulesSummary = [
    t(`teamSetup.selectionMode.${modelSelection}`),
    setup.reviewGate ? t("teamSetup.reviewGate") : null,
    selectedPreset?.name ?? null,
  ]
    .filter(Boolean)
    .join(" · ");

  const formContent = (
    <View style={styles.form} testID="team-setup-form">
      {/* Top Row: Lead Name (editable) + Model Dropdown */}
      <View style={styles.memberRow} testID="team-setup-lead-row">
        <View style={styles.roleCol}>
          <ThemedCrown size={15} uniProps={leadIconProps} />
          <View style={styles.workerNameWrap}>
            <FormTextInput
              initialValue={setup.leadName ?? source.leadName ?? ""}
              resetKey={`${workerInputVersion}:${inputBaseline.leadName ?? source.leadName ?? ""}`}
              onChangeText={handleLeadNameChange}
              placeholder={t("teamTrack.lead")}
              maxLength={80}
              size="sm"
              editable={canEdit && !busy}
              accessibilityLabel={t("teamTrack.lead")}
              style={styles.inlineNameInput}
              testID="team-setup-lead-name"
            />
          </View>
        </View>
        <View style={styles.modelCol}>
          <TeamModelDropdown
            value={leadModelValue}
            ompRows={ompRows}
            modelRows={modelRows}
            accountOptions={accountOptions}
            accountDisabled={!canEdit || busy}
            allowInherit={false}
            allowOmp={Boolean(draft) || leadProvider === "omp"}
            allowAntigravity={
              Boolean(draft)
                ? externalWorkersSupported || leadProvider === "antigravity"
                : leadProvider === "antigravity"
            }
            antigravityAvailable={antigravityAvailable}
            agyModelOptions={agyModelOptions}
            agyThinkingOptions={agyThinkingOptions}
            disabled={!source.onSelectLeadModel || Boolean(disabled) || Boolean(running)}
            accessibilityLabel={`${setup.leadName || t("teamTrack.lead")} ${t("teamSetup.selectModelPlaceholder")}`}
            testID="team-setup-lead-model"
            onOpen={onOpenModels}
            onSelect={handleSelectLeadModel}
          />
        </View>
        <View style={styles.trailingCol} />
      </View>
      {/* Reviewer Row: editable name + OMP / Antigravity CLI 2-level dropdown */}
      <View style={styles.memberRowBlock} testID="team-setup-reviewer-row">
        <View style={styles.memberRow}>
          <View style={styles.roleCol}>
            <ThemedShieldCheck
              size={15}
              uniProps={setup.reviewGate ? leadIconProps : mutedIconProps}
            />
            <View style={styles.workerNameWrap}>
              <FormTextInput
                initialValue={setup.reviewerName ?? ""}
                resetKey={`${workerInputVersion}:${inputBaseline.reviewerName ?? ""}`}
                onChangeText={handleReviewerNameChange}
                placeholder={t("teamSetup.reviewerLabel")}
                maxLength={80}
                size="sm"
                editable={canEdit && !busy}
                accessibilityLabel={t("teamSetup.reviewerLabel")}
                style={styles.inlineNameInput}
                testID="team-setup-reviewer-name"
              />
            </View>
          </View>
          <View style={styles.modelCol}>
            <TeamModelDropdown
              value={reviewerModelValue}
              ompRows={ompRows}
              modelRows={modelRows}
              accountOptions={accountOptions}
              allowInherit
              inheritLabel={t("teamSetup.reviewerAutoModel")}
              allowOmp
              allowOmpThinking
              allowAntigravity={externalWorkersSupported || reviewerProvider === "antigravity"}
              antigravityAvailable={antigravityAvailable}
              agyModelOptions={agyModelOptions}
              agyThinkingOptions={agyThinkingOptions}
              antigravityHint={t("teamSetup.antigravityReviewerHint")}
              disabled={!canEdit || busy}
              accessibilityLabel={`${setup.reviewerName || t("teamSetup.reviewerLabel")} ${t("teamSetup.selectModelPlaceholder")}`}
              testID="team-setup-reviewer-model"
              onOpen={onOpenModels}
              onSelect={handleSelectReviewerModel}
            />
          </View>
          <View style={styles.trailingCol}>
            <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
              <TooltipTrigger asChild triggerRefProp="ref">
                <View>
                  <Switch
                    accessibilityLabel={t("teamSetup.reviewGate")}
                    value={setup.reviewGate === true}
                    onValueChange={(reviewGate) => changeSetup({ ...setup, reviewGate })}
                    disabled={!canEdit || busy}
                    testID="team-setup-review-gate"
                  />
                </View>
              </TooltipTrigger>
              <TooltipContent side="left" align="center" offset={8} maxWidth={260}>
                <View style={styles.helpContent}>
                  <Text style={styles.helpTitle}>{t("teamSetup.reviewGate")}</Text>
                  <Text style={styles.helpText}>{t("teamSetup.reviewGateHelp")}</Text>
                </View>
              </TooltipContent>
            </Tooltip>
          </View>
        </View>
        {reviewerModelUnavailable ? (
          <Text style={styles.rowWarning}>{t("teamSetup.modelUnavailable")}</Text>
        ) : null}
        {reviewerAgyUnavailable ? (
          <Text style={styles.rowWarning} accessibilityRole="alert">
            {t("teamSetup.antigravityUnavailable")}
          </Text>
        ) : null}
      </View>
      <View style={styles.hairline} />

      {/* Worker Rows */}
      <View style={styles.workerList}>
        {setup.workers.map((worker, index) => (
          <TeamWorkerRow
            key={worker.id}
            worker={worker}
            index={index}
            nameResetKey={`${workerInputVersion}:${inputBaseline.workers.find(({ id }) => id === worker.id)?.name ?? ""}`}
            ompRows={ompRows}
            modelRows={modelRows}
            accountOptions={accountOptions}
            modelCatalogReady={modelCatalogReady}
            externalWorkersSupported={externalWorkersSupported}
            antigravityAvailable={antigravityAvailable}
            agyModelOptions={agyModelOptions}
            agyThinkingOptions={agyThinkingOptions}
            disabled={!canEdit || busy}
            canRemove={setup.workers.length > 1}
            onChange={changeWorker}
            onRemove={removeWorker}
            onOpenModels={onOpenModels}
          />
        ))}
      </View>

      {/* Compact Bottom Count & Concurrency Row */}
      <View style={styles.countsRow}>
        <InlineCountControl
          label={t("teamSetup.countShort")}
          value={setup.workers.length}
          min={1}
          max={8}
          disabled={!canEdit || busy}
          decreaseLabel={t("teamSetup.decreaseWorkers")}
          increaseLabel={t("teamSetup.increaseWorkers")}
          testID="team-setup-worker-count"
          onChange={setWorkerCount}
        />
        <InlineCountControl
          label={t("teamSetup.parallelShort")}
          value={setup.maxParallel}
          min={1}
          max={8}
          disabled={!canEdit || busy}
          decreaseLabel={t("teamSetup.decreaseParallel")}
          increaseLabel={t("teamSetup.increaseParallel")}
          testID="team-setup-max-parallel"
          onChange={setMaxParallel}
        />
      </View>

      {/* Collapsible Rules & Presets */}
      <View style={styles.rulesSection}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showRulesBody }}
          onPress={() => setRulesExpanded((currentOpen) => !currentOpen)}
          style={styles.rulesToggle}
          testID="team-setup-rules-toggle"
        >
          {showRulesBody ? (
            <ThemedChevronDown size={14} uniProps={mutedIconProps} />
          ) : (
            <ThemedChevronRight size={14} uniProps={mutedIconProps} />
          )}
          <Text style={styles.rulesToggleTitle}>{t("teamSetup.rulesAndPresets")}</Text>
          <Text style={styles.rulesSummary} numberOfLines={1}>
            {rulesSummary}
          </Text>
        </Pressable>

        {showRulesBody ? (
          <View style={styles.rulesBody} testID="team-setup-rules-body">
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
                  icon: MODEL_SELECTION_ICONS[value],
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
              <Text style={styles.policyDesc} testID="team-setup-routing-policy-desc">
                {t(`teamSetup.selectionModeDesc.${modelSelection}`)}
              </Text>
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

            <View style={styles.hairline} />
            <View style={styles.presetBlock}>
              <Text style={styles.label}>{t("teamSetup.presets")}</Text>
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
                  size="xs"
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
                      size="xs"
                      variant="ghost"
                      onPress={updatePreset}
                      disabled={!canEdit || busy}
                      testID="team-setup-preset-update"
                    >
                      {t("teamSetup.updatePreset")}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onPress={() => openPresetEditor({ kind: "rename", preset: selectedPreset })}
                      disabled={!canEdit || busy || presetEditor?.kind === "rename"}
                      testID="team-setup-preset-rename"
                    >
                      {t("teamSetup.renamePreset")}
                    </Button>
                    <Button
                      size="xs"
                      variant="destructive"
                      onPress={deletePreset}
                      disabled={!canEdit || busy}
                      testID="team-setup-preset-delete"
                    >
                      {t("teamSetup.deletePreset")}
                    </Button>
                  </>
                ) : null}
              </View>
              {libraryError ? (
                <View style={styles.errorLine}>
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
          </View>
        ) : null}
      </View>
    </View>
  );

  const footerContent = (
    <View style={styles.footer} testID="team-setup-footer">
      {status ? (
        <Text
          style={hasUnsavedChanges && !locked ? styles.unsavedStatus : styles.hint}
          role="status"
          accessibilityLiveRegion="polite"
        >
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
  );

  if (embedded) {
    return (
      <View style={styles.embeddedRoot} testID="team-setup-embedded">
        <ScrollView
          style={styles.embeddedScroll}
          contentContainerStyle={styles.embeddedScrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {formContent}
        </ScrollView>
        <View style={styles.embeddedFooter}>{footerContent}</View>
      </View>
    );
  }

  return (
    <View style={styles.dialogBody}>
      {formContent}
      <View style={styles.dialogFooterInline}>{footerContent}</View>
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
  const openWorkbenchSetup = dialogProps.source.onOpenWorkbenchSetup;
  const open = useCallback(() => {
    if (openWorkbenchSetup) {
      openWorkbenchSetup();
      return;
    }
    Keyboard.dismiss();
    setSession((previous) => previous + 1);
    setVisible(true);
  }, [openWorkbenchSetup]);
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
            aria-haspopup={openWorkbenchSetup ? undefined : "dialog"}
            showToolbarLabel={showLabel}
            disabled={dialogProps.disabled}
            open={visible}
            onPress={open}
            testID="team-setup-trigger"
          />
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.helpText}>{title}</Text>
        </TooltipContent>
      </Tooltip>
      {!openWorkbenchSetup && session > 0 ? (
        <AdaptiveModalSheet
          key={session}
          header={{ title: t("teamSetup.title") }}
          visible={visible}
          onClose={close}
          testID="team-setup-dialog"
          presentation="push"
          sizeContentToCurrentSnapPoint
        >
          <TeamSetupEditor
            {...dialogProps}
            embedded={false}
            visible={visible}
            confirmed={confirmed}
            onConfirmed={acceptConfirmation}
          />
        </AdaptiveModalSheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  embeddedRoot: {
    flex: 1,
    minHeight: 0,
  },
  embeddedScroll: {
    flex: 1,
    minHeight: 0,
  },
  embeddedScrollContent: {
    padding: theme.spacing[3],
  },
  embeddedFooter: {
    padding: theme.spacing[3],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  dialogBody: {
    gap: theme.spacing[4],
  },
  dialogFooterInline: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[3],
  },
  form: {
    gap: theme.spacing[3],
  },
  hairline: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  workerList: {
    gap: theme.spacing[2],
  },
  memberRowBlock: {
    gap: theme.spacing[1],
  },
  memberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  roleCol: {
    width: 112,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  leadLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  workerNameWrap: {
    flex: 1,
    minWidth: 0,
  },
  inlineNameInput: {
    backgroundColor: "transparent",
    borderColor: "transparent",
    paddingHorizontal: theme.spacing[1],
    minHeight: 30,
  },
  modelCol: {
    flex: 1,
    minWidth: 0,
  },
  trailingCol: {
    width: 38,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  rowWarning: {
    marginLeft: 120,
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
  countsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingTop: theme.spacing[2],
  },
  countGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  countLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  countBox: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: 2,
  },
  countValue: {
    minWidth: 26,
    textAlign: "center",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  rulesSection: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[3],
    gap: theme.spacing[3],
  },
  rulesToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
  },
  rulesToggleTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    flexShrink: 0,
  },
  rulesSummary: {
    flex: 1,
    minWidth: 0,
    textAlign: "right",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  rulesBody: {
    gap: theme.spacing[3],
  },
  presetBlock: {
    gap: theme.spacing[2],
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  applyButton: {
    marginLeft: "auto",
  },
  select: {
    minHeight: 34,
    paddingHorizontal: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    justifyContent: "center",
  },
  selectText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  presetValue: { flex: 1, minWidth: 0 },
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
  policyDesc: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    marginTop: 2,
  },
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
  helpTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  helpText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, lineHeight: 17 },
  unsavedStatus: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
  errorLine: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  error: { flexShrink: 1, color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
