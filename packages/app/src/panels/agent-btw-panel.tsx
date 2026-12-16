import type { AgentBtwEvent, AgentBtwRecord, AgentBtwTurn } from "@omp-desktop/protocol/agent-btw";
import * as Clipboard from "expo-clipboard";
import { ArrowUp, Check, Copy, MessageSquareQuote, Plus, Square } from "lucide-react-native";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from "react-native";
import Animated from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import invariant from "tiny-invariant";
import { generateAttachmentId } from "@/attachments/utils";
import { AttachmentLabel, AttachmentPill } from "@/components/attachment-pill";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { Button } from "@/components/ui/button";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { MAX_CONTENT_WIDTH } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { proseLineHeight } from "@/styles/markdown-styles";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import {
  consumePendingAgentBtwCommand,
  peekPendingAgentBtwCommand,
  registerAgentBtwPanelHandler,
  setAgentBtwRunning,
  useAgentBtwIsRunning,
  type PendingAgentBtwCommand,
} from "./agent-btw-controller";
import {
  AgentBtwModelControl,
  useAgentBtwModelSelection,
  type AgentBtwModelSelectionState,
} from "./agent-btw-model-control";
import { applyBtwEvent, latestBtwTurn } from "./agent-btw-state";
import { usePaneContext } from "./pane-context";
import type { PanelDescriptor, PanelDescriptorContext, PanelRegistration } from "./panel-registry";

type RecordEvent = Exclude<AgentBtwEvent, { type: "notice" }>;

interface AskAttempt {
  recordId?: string;
  cancelledWhileStarting: boolean;
}

type WebKeyPressEvent = NativeSyntheticEvent<
  TextInputKeyPressEventData & {
    shiftKey?: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  }
>;

interface BtwQuotedContent {
  id: string;
  text: string;
}

const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedSquare = withUnistyles(Square);
const ThemedPlus = withUnistyles(Plus);
const ThemedCopy = withUnistyles(Copy);
const ThemedCheck = withUnistyles(Check);
const ThemedQuoteIcon = withUnistyles(MessageSquareQuote);
const BtwTextInput = withUnistyles(EditingTextInput, (theme) => ({
  placeholderTextColor: theme.colors.foregroundMuted,
}));

const foregroundIconMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const quotedPillIcon = <ThemedQuoteIcon size={16} uniProps={mutedIconMapping} />;

function noopCallback() {}

export function formatBtwQuestionWithQuotes(
  question: string,
  quotedTexts: readonly string[],
): string {
  const trimmedQuestion = question.trim();
  const cleanedQuotes = quotedTexts.map((text) => text.trim()).filter((text) => text.length > 0);
  if (cleanedQuotes.length === 0) return trimmedQuestion;
  const formattedQuotes = cleanedQuotes
    .map((quote) =>
      quote
        .split(/\r?\n/u)
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n"),
    )
    .join("\n\n");
  return trimmedQuestion ? `${formattedQuotes}\n\n${trimmedQuestion}` : formattedQuotes;
}

function AgentBtwPanel() {
  const { serverId, target } = usePaneContext();
  invariant(target.kind === "agent_btw", "AgentBtwPanel requires agent_btw target");
  return (
    <AgentBtwPanelContent
      key={JSON.stringify([serverId, target.agentId])}
      serverId={serverId}
      agentId={target.agentId}
    />
  );
}

function AgentBtwPanelContent({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const readOnly = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return Boolean(agent?.archivedAt);
  });
  const { style: keyboardStyle } = useKeyboardShiftStyle({ mode: "padding" });
  const [records, setRecords] = useState<AgentBtwRecord[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelledWhileStarting, setCancelledWhileStarting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>();
  const [question, setQuestion] = useState("");
  const [quotedContents, setQuotedContents] = useState<BtwQuotedContent[]>([]);
  const [starting, setStarting] = useState<AskAttempt | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const modelSelection = useAgentBtwModelSelection({ serverId, agentId });
  const attemptRef = useRef<AskAttempt | null>(null);
  const retryBuffer = useRef<RecordEvent[] | null>(null);
  const recordsRef = useRef(records);
  const questionRef = useRef(question);
  questionRef.current = question;
  const quotedContentsRef = useRef(quotedContents);
  quotedContentsRef.current = quotedContents;
  const askOptionsRef = useRef(modelSelection.askOptions);
  askOptionsRef.current = modelSelection.askOptions;
  const scrollRef = useRef<ScrollView>(null);
  const questionInput = useRef<EditingTextInputHandle>(null);
  const followAnswer = useRef(true);
  const running = records.find((record) => latestBtwTurn(record).status === "running");
  const selected =
    selectedId === undefined ? records[0] : records.find(({ id }) => id === selectedId);
  const selectedTopicId = selected?.id;
  const busy = starting !== null || Boolean(running);
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    setAgentBtwRunning(serverId, agentId, busy);
    return () => setAgentBtwRunning(serverId, agentId, false);
  }, [agentId, busy, serverId]);

  const replaceQuestion = useCallback((text: string) => {
    setQuestion(text);
    questionInput.current?.replaceText(text);
  }, []);

  const focusQuestionInput = useCallback(() => {
    if (readOnly) return;
    questionInput.current?.focus();
    if (isWeb && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => questionInput.current?.focus());
    }
  }, [readOnly]);

  const receive = useCallback((event: AgentBtwEvent) => {
    if (event.type === "notice") {
      setNotice(event.message);
      return;
    }
    retryBuffer.current?.push(event);
    const nextRecords = applyBtwEvent(recordsRef.current, event);
    recordsRef.current = nextRecords;
    setRecords(nextRecords);
    if (
      event.type === "record" &&
      attemptRef.current &&
      attemptRef.current.recordId === undefined &&
      latestBtwTurn(event.record).status === "running"
    ) {
      setSelectedId(event.record.id);
    }
  }, []);

  // Install the live listener before requesting any history, including after reconnect.
  useLayoutEffect(() => {
    if (!client || !connected) return;
    return client.onAgentBtwEvent(agentId, receive);
  }, [agentId, client, connected, receive]);

  useEffect(() => {
    if (!client || !connected) return;
    const events: RecordEvent[] = [];
    retryBuffer.current = events;
    setHistoryLoading(true);
    setHistoryError(null);
    void (async () => {
      try {
        const history = await client.getAgentBtwHistory(agentId);
        if (retryBuffer.current !== events) return;
        const authoritative = events.reduce(applyBtwEvent, history);
        recordsRef.current = authoritative;
        setRecords(authoritative);
      } catch (error) {
        if (retryBuffer.current !== events) return;
        setHistoryError(toErrorMessage(error));
      } finally {
        if (retryBuffer.current === events) {
          retryBuffer.current = null;
          setHistoryLoading(false);
        }
      }
    })();
    return () => {
      if (retryBuffer.current === events) retryBuffer.current = null;
    };
  }, [agentId, client, connected, historyVersion]);

  const appendQuotedTexts = useCallback(
    (texts: readonly string[]) => {
      const items = texts
        .map((text) => text.trim())
        .filter((text) => text.length > 0)
        .map((text) => ({ id: generateAttachmentId(), text }));
      if (items.length === 0) return;
      const currentQuestion = (questionInput.current?.getText() ?? questionRef.current).trim();
      const hasDraft = currentQuestion.length > 0 || quotedContentsRef.current.length > 0;
      if (!hasDraft && !busyRef.current) {
        setSelectedId(null);
      }
      setQuotedContents((current) => [...current, ...items]);
      setActionError(null);
      setCancelledWhileStarting(false);
      focusQuestionInput();
    },
    [focusQuestionInput],
  );

  const removeQuotedContent = useCallback((index: number) => {
    setQuotedContents((current) => current.filter((_, idx) => idx !== index));
  }, []);

  const ask = useCallback(
    (text: string, recordId?: string, options?: { syncInput?: boolean }): boolean => {
      if (readOnly || !client || !connected) return false;
      if (
        attemptRef.current ||
        recordsRef.current.some((record) => latestBtwTurn(record).status === "running")
      ) {
        setActionError(t("agentBtw.busy"));
        return false;
      }
      const attempt: AskAttempt = { recordId, cancelledWhileStarting: false };
      attemptRef.current = attempt;
      setStarting(attempt);
      setActionError(null);
      setCancelledWhileStarting(false);
      if (options?.syncInput) {
        replaceQuestion(text);
      }
      setSelectedId(recordId ?? null);
      followAnswer.current = true;
      const askOptions = askOptionsRef.current;
      void (async () => {
        try {
          const record = askOptions
            ? await client.askAgentBtw(agentId, text, recordId, askOptions)
            : await client.askAgentBtw(agentId, text, recordId);
          receive({ type: "record", record });
          setSelectedId(record.id);
          replaceQuestion("");
          setQuotedContents([]);
        } catch (error) {
          if (!attempt.cancelledWhileStarting) setActionError(toErrorMessage(error));
        } finally {
          attemptRef.current = null;
          setStarting(null);
        }
      })();
      return true;
    },
    [agentId, client, connected, readOnly, receive, replaceQuestion, t],
  );

  const handleExternalCommand = useCallback(
    (command: PendingAgentBtwCommand): boolean => {
      if (command.quotedTexts?.length) {
        if (readOnly) return false;
        appendQuotedTexts(command.quotedTexts);
      }
      if (!command.question) {
        focusQuestionInput();
        return true;
      }
      if (readOnly) return false;
      if (!client || !connected) {
        setActionError(t("agentBtw.disconnected"));
        return false;
      }
      return ask(command.question, undefined, { syncInput: true });
    },
    [appendQuotedTexts, ask, client, connected, focusQuestionInput, readOnly, t],
  );

  useLayoutEffect(() => {
    return registerAgentBtwPanelHandler(serverId, agentId, handleExternalCommand);
  }, [agentId, handleExternalCommand, serverId]);

  useEffect(() => {
    const pending = peekPendingAgentBtwCommand(serverId, agentId);
    if (!pending) return;
    if (!pending.question) {
      consumePendingAgentBtwCommand(serverId, agentId);
      if (pending.quotedTexts?.length && !readOnly) {
        appendQuotedTexts(pending.quotedTexts);
      } else {
        focusQuestionInput();
      }
      return;
    }
    if (readOnly) {
      consumePendingAgentBtwCommand(serverId, agentId);
      return;
    }
    if (!client || !connected) return;
    consumePendingAgentBtwCommand(serverId, agentId);
    ask(pending.question, undefined, { syncInput: true });
  }, [agentId, appendQuotedTexts, ask, client, connected, focusQuestionInput, readOnly, serverId]);

  const cancel = useCallback(async () => {
    if (!client || !connected || cancelling) return;
    const attempt = attemptRef.current;
    setCancelling(true);
    setActionError(null);
    try {
      const cancelled = await client.cancelAgentBtw(agentId, running?.id ?? attempt?.recordId);
      if (cancelled && attempt && !running) {
        attempt.cancelledWhileStarting = true;
        setActionError(null);
        setCancelledWhileStarting(true);
      } else if (!cancelled) {
        setActionError(t("agentBtw.nothingToCancel"));
      }
    } catch (error) {
      setActionError(toErrorMessage(error));
    } finally {
      setCancelling(false);
    }
  }, [agentId, cancelling, client, connected, running, t]);

  const selectTopic = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      replaceQuestion("");
      setQuotedContents([]);
      setActionError(null);
      setCancelledWhileStarting(false);
      followAnswer.current = true;
      focusQuestionInput();
    },
    [focusQuestionInput, replaceQuestion],
  );

  useLayoutEffect(() => {
    if (selectedTopicId) scrollRef.current?.scrollToEnd({ animated: false });
  }, [selectedTopicId]);

  const copyAnswer = useCallback(
    async (answer: string): Promise<boolean> => {
      try {
        const ok = await Clipboard.setStringAsync(answer);
        if (!ok) setActionError(t("agentBtw.copyFailed"));
        return ok;
      } catch (error) {
        setActionError(toErrorMessage(error));
        return false;
      }
    },
    [t],
  );

  const canAsk = connected && !busy && !cancelling;
  const retryHistory = useCallback(() => setHistoryVersion((current) => current + 1), []);
  const handleScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    followAnswer.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
  }, []);
  const scrollToAnswer = useCallback(() => {
    if (followAnswer.current) scrollRef.current?.scrollToEnd({ animated: false });
  }, []);
  const submitQuestion = useCallback(() => {
    const rawText = questionInput.current?.getText() ?? question;
    const formatted = formatBtwQuestionWithQuotes(
      rawText,
      quotedContents.map((item) => item.text),
    );
    if (formatted && canAsk) ask(formatted, selectedTopicId);
  }, [ask, canAsk, question, quotedContents, selectedTopicId]);

  const handleKeyPress = useCallback(
    (event: WebKeyPressEvent) => {
      if (!isWeb) return;
      if (isImeComposingKeyboardEvent(event.nativeEvent)) return;
      if (event.nativeEvent.key === "Enter" && !event.nativeEvent.shiftKey) {
        event.preventDefault();
        submitQuestion();
      }
    },
    [submitQuestion],
  );

  const startNewTopic = useCallback(() => selectTopic(null), [selectTopic]);
  const rootStyle = useMemo(() => [styles.root, keyboardStyle], [keyboardStyle]);
  const scrollContentStyle = useMemo(
    () => [styles.scrollContent, !selected && styles.scrollContentEmpty],
    [selected],
  );

  return (
    <Animated.View style={rootStyle} testID="agent-btw-panel">
      {records.length > 0 ? (
        <BtwTopics
          records={records}
          selectedId={selectedTopicId}
          readOnly={readOnly}
          disabled={starting !== null}
          onSelect={selectTopic}
        />
      ) : null}

      <BtwFeedback
        connected={connected}
        starting={starting !== null}
        runningId={running?.id}
        selectedId={selectedTopicId}
        cancelledWhileStarting={cancelledWhileStarting}
        notice={notice}
        actionError={actionError}
        historyError={historyError}
        onRetry={retryHistory}
      />

      <ScrollView
        ref={scrollRef}
        style={styles.grow}
        contentContainerStyle={scrollContentStyle}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onContentSizeChange={scrollToAnswer}
      >
        <View style={styles.centeredContent}>
          <BtwAnswers
            record={selected}
            connected={connected}
            loading={historyLoading}
            readOnly={readOnly}
            onCopy={copyAnswer}
          />
        </View>
      </ScrollView>

      <BtwComposer
        readOnly={readOnly}
        questionInputRef={questionInput}
        hasSelectedTopic={Boolean(selected)}
        question={question}
        quotedContents={quotedContents}
        modelSelection={modelSelection}
        starting={starting !== null}
        busy={busy}
        connected={connected}
        cancelling={cancelling}
        canAsk={canAsk}
        onChangeText={setQuestion}
        onRemoveQuotedContent={removeQuotedContent}
        onKeyPress={isWeb ? handleKeyPress : undefined}
        onStartNewTopic={startNewTopic}
        onCancel={cancel}
        onSubmit={submitQuestion}
      />
    </Animated.View>
  );
}

function BtwQuotedAttachmentPill({
  item,
  index,
  disabled,
  onRemove,
}: {
  item: BtwQuotedContent;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => onRemove(index), [index, onRemove]);
  return (
    <AttachmentPill
      testID="agent-btw-quoted-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={t("composer.attachments.quotedContent")}
      removeAccessibilityLabel={t("composer.attachments.removeQuotedContent")}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={quotedPillIcon}
        title={t("composer.attachments.quotedContent")}
        subtitle={item.text}
      />
    </AttachmentPill>
  );
}

function BtwComposerToolbar({
  hasSelectedTopic,
  modelSelection,
  starting,
  busy,
  connected,
  cancelling,
  askDisabled,
  onStartNewTopic,
  onCancel,
  onSubmit,
}: {
  hasSelectedTopic: boolean;
  modelSelection: AgentBtwModelSelectionState;
  starting: boolean;
  busy: boolean;
  connected: boolean;
  cancelling: boolean;
  askDisabled: boolean;
  onStartNewTopic: () => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const modeChipStyle = useMemo(
    () => [styles.modeChip, starting && styles.disabledOpacity],
    [starting],
  );
  const cancelDisabled = !connected || cancelling;
  const cancelButtonStyle = useMemo(
    () => [styles.actionCircle, cancelDisabled && styles.disabledOpacity],
    [cancelDisabled],
  );
  const askButtonStyle = useMemo(
    () => [styles.actionCircle, askDisabled && styles.disabledOpacity],
    [askDisabled],
  );

  return (
    <View style={styles.composerToolbar}>
      <View style={styles.composerLeftGroup}>
        <AgentBtwModelControl selection={modelSelection} disabled={starting} />
        {hasSelectedTopic ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("agentBtw.newTopic")}
            onPress={onStartNewTopic}
            disabled={starting}
            style={modeChipStyle}
          >
            <ThemedPlus size={ICON_SIZE.sm} uniProps={mutedIconMapping} />
            <Text style={styles.modeChipText}>{t("agentBtw.newTopic")}</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.composerRightGroup}>
        {busy ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cancelling ? t("agentBtw.cancelling") : t("agentBtw.cancel")}
            onPress={onCancel}
            disabled={cancelDisabled}
            style={cancelButtonStyle}
            testID="agent-btw-cancel"
          >
            <ThemedSquare size={12} uniProps={foregroundIconMapping} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(hasSelectedTopic ? "agentBtw.followUp" : "agentBtw.ask")}
            onPress={onSubmit}
            disabled={askDisabled}
            style={askButtonStyle}
            testID="agent-btw-ask"
          >
            <ThemedArrowUp size={ICON_SIZE.md} uniProps={foregroundIconMapping} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

function BtwComposer({
  readOnly,
  questionInputRef,
  hasSelectedTopic,
  question,
  quotedContents,
  modelSelection,
  starting,
  busy,
  connected,
  cancelling,
  canAsk,
  onChangeText,
  onRemoveQuotedContent,
  onKeyPress,
  onStartNewTopic,
  onCancel,
  onSubmit,
}: {
  readOnly: boolean;
  questionInputRef: RefObject<EditingTextInputHandle | null>;
  hasSelectedTopic: boolean;
  question: string;
  quotedContents: readonly BtwQuotedContent[];
  modelSelection: AgentBtwModelSelectionState;
  starting: boolean;
  busy: boolean;
  connected: boolean;
  cancelling: boolean;
  canAsk: boolean;
  onChangeText: (text: string) => void;
  onRemoveQuotedContent: (index: number) => void;
  onKeyPress?: (event: WebKeyPressEvent) => void;
  onStartNewTopic: () => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const askDisabled = !canAsk || (!question.trim() && quotedContents.length === 0);

  if (readOnly) {
    return (
      <View style={styles.readOnlyFooter}>
        <Text style={styles.muted}>{t("agentBtw.readOnly")}</Text>
      </View>
    );
  }

  const inputLabel = t(
    hasSelectedTopic ? "agentBtw.followUpPlaceholder" : "agentBtw.askPlaceholder",
  );

  return (
    <View style={styles.composerRail}>
      <View style={styles.centeredContent}>
        <View style={styles.composerCard}>
          {quotedContents.length > 0 ? (
            <View style={styles.quotedAttachmentsRow} testID="agent-btw-quoted-attachments">
              {quotedContents.map((item, index) => (
                <BtwQuotedAttachmentPill
                  key={item.id}
                  item={item}
                  index={index}
                  disabled={starting}
                  onRemove={onRemoveQuotedContent}
                />
              ))}
            </View>
          ) : null}
          <BtwTextInput
            ref={questionInputRef}
            multiline
            blurOnSubmit={false}
            accessibilityLabel={inputLabel}
            placeholder={inputLabel}
            initialValue={question}
            onChangeText={onChangeText}
            onKeyPress={onKeyPress}
            editable={!starting}
            style={styles.composerInput}
            testID="agent-btw-input"
          />
          <BtwComposerToolbar
            hasSelectedTopic={hasSelectedTopic}
            modelSelection={modelSelection}
            starting={starting}
            busy={busy}
            connected={connected}
            cancelling={cancelling}
            askDisabled={askDisabled}
            onStartNewTopic={onStartNewTopic}
            onCancel={onCancel}
            onSubmit={onSubmit}
          />
        </View>
      </View>
    </View>
  );
}

function BtwTopics({
  records,
  selectedId,
  readOnly,
  disabled,
  onSelect,
}: {
  records: AgentBtwRecord[];
  selectedId?: string;
  readOnly: boolean;
  disabled: boolean;
  onSelect: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  if (readOnly && records.length === 0) return null;
  return (
    <View style={styles.topicsBar}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.topicList}
      >
        {!readOnly ? (
          <TopicButton
            id={null}
            active={selectedId === undefined}
            disabled={disabled}
            text={t("agentBtw.newTopic")}
            onSelect={onSelect}
          />
        ) : null}
        {records.map((record) => (
          <TopicButton
            key={record.id}
            id={record.id}
            active={record.id === selectedId}
            disabled={disabled}
            text={record.question}
            onSelect={onSelect}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function BtwAnswers({
  record,
  connected,
  loading,
  readOnly,
  onCopy,
}: {
  record?: AgentBtwRecord;
  connected: boolean;
  loading: boolean;
  readOnly: boolean;
  onCopy: (answer: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  if (record) {
    return (
      <View style={styles.turns}>
        {[record, ...(record.followUps ?? [])].map((turn) => (
          <BtwTurn key={`${record.id}:${turn.createdAt}`} turn={turn} onCopy={onCopy} />
        ))}
      </View>
    );
  }
  let description: string;
  if (connected && loading) {
    description = t("agentBtw.loading");
  } else if (readOnly) {
    description = t("agentBtw.emptyHistory");
  } else {
    description = t("agentBtw.description");
  }
  return (
    <View style={styles.emptyState}>
      <ThemedQuoteIcon size={ICON_SIZE.lg} uniProps={mutedIconMapping} />
      <Text style={styles.emptyTitle}>{t("agentBtw.title")}</Text>
      <Text style={styles.emptyDescription}>{description}</Text>
    </View>
  );
}

function BtwFeedback({
  connected,
  starting,
  runningId,
  selectedId,
  cancelledWhileStarting,
  notice,
  actionError,
  historyError,
  onRetry,
}: {
  connected: boolean;
  starting: boolean;
  runningId?: string;
  selectedId?: string;
  cancelledWhileStarting: boolean;
  notice: string | null;
  actionError: string | null;
  historyError: string | null;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  let status: string | undefined;
  if (!connected) status = t("agentBtw.disconnected");
  else if (starting && !runningId) status = t("agentBtw.starting");
  else if (runningId && runningId !== selectedId) status = t("agentBtw.status.running");
  else if (cancelledWhileStarting && !starting) status = t("agentBtw.status.cancelled");

  if (!status && !notice && !actionError && !historyError) {
    return null;
  }

  return (
    <View style={styles.feedbackRail}>
      <View style={styles.centeredContent}>
        <View style={styles.feedbackStack}>
          {status ? (
            <Text role="status" style={styles.muted}>
              {status}
            </Text>
          ) : null}
          {notice ? (
            <Text accessibilityRole="alert" style={styles.error} testID="agent-btw-notice">
              {t("agentBtw.persistenceError", { message: notice })}
            </Text>
          ) : null}
          {actionError ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {actionError}
            </Text>
          ) : null}
          {historyError ? (
            <View style={styles.historyError}>
              <Text accessibilityRole="alert" style={[styles.error, styles.grow]}>
                {t("agentBtw.historyError", { message: historyError })}
              </Text>
              <Button size="xs" variant="secondary" onPress={onRetry} disabled={!connected}>
                {t("common.actions.retry")}
              </Button>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function TopicButton({
  text,
  active,
  disabled,
  id,
  onSelect,
}: {
  text: string;
  active: boolean;
  disabled: boolean;
  id: string | null;
  onSelect: (id: string | null) => void;
}) {
  const onPress = useCallback(() => onSelect(id), [id, onSelect]);
  const accessibilityState = useMemo(() => ({ selected: active, disabled }), [active, disabled]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={text}
      onPress={onPress}
      disabled={disabled}
      style={[styles.topic, active && styles.topicSelected]}
      testID={id === null ? "agent-btw-new" : `agent-btw-topic-${id}`}
    >
      {id === null ? <ThemedPlus size={12} uniProps={mutedIconMapping} /> : null}
      <Text numberOfLines={1} style={[styles.topicText, active && styles.topicTextSelected]}>
        {text}
      </Text>
    </Pressable>
  );
}

const BtwTurn = memo(function BtwTurn({
  turn,
  onCopy,
}: {
  turn: AgentBtwTurn;
  onCopy: (answer: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      clearTimeout(copyTimer.current);
    };
  }, []);

  const resetCopied = useCallback(() => setCopied(false), []);
  const runCopy = useCallback(async () => {
    if (!(await onCopy(turn.answer))) return;
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(resetCopied, 1500);
  }, [onCopy, resetCopied, turn.answer]);
  const copy = useCallback(() => {
    void runCopy();
  }, [runCopy]);

  return (
    <View style={styles.turn} testID="agent-btw-turn">
      <View style={styles.questionRow}>
        <View style={styles.questionBubble}>
          <Text selectable style={styles.questionText}>
            {turn.question}
          </Text>
        </View>
      </View>

      {turn.answer ? (
        <View style={styles.answerBody}>
          <MarkdownRenderer variant="conversation" text={turn.answer} />
        </View>
      ) : null}

      {turn.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {turn.error}
        </Text>
      ) : null}

      <View style={styles.turnFooter}>
        <Text
          role="status"
          style={turn.status === "error" ? styles.error : styles.muted}
          testID="agent-btw-status"
        >
          {t(`agentBtw.status.${turn.status}`)}
        </Text>
        {turn.answer ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("agentBtw.copy")}
            onPress={copy}
            style={styles.copyButton}
            testID="agent-btw-copy"
          >
            {copied ? (
              <ThemedCheck size={13} uniProps={mutedIconMapping} />
            ) : (
              <ThemedCopy size={13} uniProps={mutedIconMapping} />
            )}
            <Text style={styles.copyButtonText}>{t("agentBtw.copy")}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

function useAgentBtwDescriptor(
  target: { kind: "agent_btw"; agentId: string },
  context: PanelDescriptorContext,
): PanelDescriptor {
  const { t } = useTranslation();
  const agentTitle = useSessionStore((state) => {
    const session = state.sessions[context.serverId];
    return (
      session?.agents.get(target.agentId)?.title ??
      session?.agentDetails.get(target.agentId)?.title ??
      null
    );
  });
  const isRunning = useAgentBtwIsRunning(context.serverId, target.agentId);
  const title = t("agentBtw.title");

  return {
    label: title,
    subtitle: agentTitle ?? title,
    tooltip: agentTitle ? `${title} · ${agentTitle}` : title,
    titleState: "ready",
    icon: MessageSquareQuote,
    statusBucket: isRunning ? "running" : null,
  };
}

export const agentBtwPanelRegistration: PanelRegistration<"agent_btw"> = {
  kind: "agent_btw",
  resourceKey: (target) => target.agentId,
  component: AgentBtwPanel,
  useDescriptor: useAgentBtwDescriptor,
};

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  centeredContent: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
  },
  topicsBar: {
    flexShrink: 0,
    borderBottomWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  topicList: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  topic: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    maxWidth: 220,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  topicSelected: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.borderAccent,
  },
  topicText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
  },
  topicTextSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  feedbackRail: {
    flexShrink: 0,
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
  },
  feedbackStack: {
    gap: theme.spacing[1.5],
  },
  historyError: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  grow: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
  },
  scrollContentEmpty: {
    justifyContent: "center",
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[8],
    paddingHorizontal: theme.spacing[4],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
  },
  emptyDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    maxWidth: 420,
  },
  turns: {
    gap: theme.spacing[6],
  },
  turn: {
    gap: theme.spacing[3],
  },
  questionRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  questionBubble: {
    maxWidth: "85%",
    backgroundColor: theme.colors.surfaceUserMessage,
    borderRadius: theme.borderRadius["2xl"],
    borderTopRightRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  questionText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    fontWeight: theme.fontWeight.medium,
    ...(isWeb
      ? {
          lineHeight: proseLineHeight(theme.fontSize.content),
          overflowWrap: "anywhere" as const,
        }
      : {}),
  },
  answerBody: {
    minWidth: 0,
  },
  turnFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  copyButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    borderRadius: theme.borderRadius.sm,
  },
  copyButtonText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
  composerRail: {
    flexShrink: 0,
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[4],
  },
  composerCard: {
    backgroundColor: theme.colors.surfaceComposer,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.xl,
    ...theme.shadow.sm,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[2],
  },
  quotedAttachmentsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  composerInput: {
    width: "100%",
    minHeight: isWeb ? 44 : 30,
    maxHeight: 160,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    fontWeight: theme.fontWeight.normal,
    lineHeight: theme.fontSize.content * 1.4,
    ...(isWeb
      ? ({
          outlineStyle: "none",
          outlineWidth: 0,
          outlineColor: "transparent",
        } as object)
      : {}),
  },
  composerToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  composerLeftGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  composerRightGroup: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  modeChip: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  modeChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actionCircle: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface4,
    alignItems: "center",
    justifyContent: "center",
  },
  disabledOpacity: {
    opacity: 0.45,
  },
  readOnlyFooter: {
    flexShrink: 0,
    borderTopWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    alignItems: "center",
  },
}));
