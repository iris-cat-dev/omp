import type { AgentBtwEvent, AgentBtwRecord, AgentBtwTurn } from "@omp-desktop/protocol/agent-btw";
import * as Clipboard from "expo-clipboard";
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { Button } from "@/components/ui/button";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { toErrorMessage } from "@/utils/error-messages";
import { applyBtwEvent, latestBtwTurn } from "./agent-btw-state";

export interface AgentBtwPanelHandle {
  open(question?: string): boolean;
}

type RecordEvent = Exclude<AgentBtwEvent, { type: "notice" }>;

interface AskAttempt {
  recordId?: string;
  cancelledWhileStarting: boolean;
}

interface AgentBtwPanelProps {
  ref: Ref<AgentBtwPanelHandle>;
  agentId: string;
  serverId: string;
  readOnly: boolean;
  overlay: boolean;
}

export function AgentBtwPanel({ ref, agentId, serverId, readOnly, overlay }: AgentBtwPanelProps) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const { style: keyboardStyle } = useKeyboardShiftStyle({ mode: "padding" });
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<AgentBtwRecord[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelledWhileStarting, setCancelledWhileStarting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>();
  const [question, setQuestion] = useState("");
  const [starting, setStarting] = useState<AskAttempt | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const attemptRef = useRef<AskAttempt | null>(null);
  const retryBuffer = useRef<RecordEvent[] | null>(null);
  const recordsRef = useRef(records);
  const scrollRef = useRef<ScrollView>(null);
  const questionInput = useRef<EditingTextInputHandle>(null);
  const followAnswer = useRef(true);
  const running = records.find((record) => latestBtwTurn(record).status === "running");
  const selected =
    selectedId === undefined ? records[0] : records.find(({ id }) => id === selectedId);
  const selectedTopicId = selected?.id;

  const replaceQuestion = useCallback((text: string) => {
    setQuestion(text);
    questionInput.current?.replaceText(text);
  }, []);

  const receive = useCallback((event: AgentBtwEvent) => {
    if (event.type === "notice") {
      setNotice(event.message);
      return;
    }
    retryBuffer.current?.push(event);
    const nextRecords = applyBtwEvent(recordsRef.current, event);
    recordsRef.current = nextRecords;
    setRecords(nextRecords);
  }, []);

  // Install the live listener before requesting any history, including after reconnect.
  useLayoutEffect(() => {
    if (!client || !connected) return;
    return client.onAgentBtwEvent(agentId, receive);
  }, [agentId, client, connected, receive]);

  useEffect(() => {
    if (!open || !client || !connected) return;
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
  }, [agentId, client, connected, historyVersion, open]);

  const ask = useCallback(
    (text: string, recordId?: string): boolean => {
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
      replaceQuestion(text);
      setSelectedId(recordId ?? null);
      followAnswer.current = true;
      void (async () => {
        try {
          const record = await client.askAgentBtw(agentId, text, recordId);
          receive({ type: "record", record });
          setSelectedId(record.id);
          replaceQuestion("");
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

  useImperativeHandle(
    ref,
    () => ({
      open(text) {
        setOpen(true);
        if (!text) return true;
        if (!client || !connected) {
          setActionError(t("agentBtw.disconnected"));
          return false;
        }
        return ask(text);
      },
    }),
    [ask, client, connected, t],
  );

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
      setActionError(null);
      setCancelledWhileStarting(false);
      followAnswer.current = true;
    },
    [replaceQuestion],
  );

  useLayoutEffect(() => {
    if (open && selectedTopicId) scrollRef.current?.scrollToEnd({ animated: false });
  }, [open, selectedTopicId]);

  const copyAnswer = useCallback(
    async (answer: string) => {
      try {
        if (!(await Clipboard.setStringAsync(answer))) setActionError(t("agentBtw.copyFailed"));
      } catch (error) {
        setActionError(toErrorMessage(error));
      }
    },
    [t],
  );

  const busy = starting !== null || Boolean(running);
  const canAsk = connected && !busy && !cancelling;
  const inputLabel = t(selected ? "agentBtw.followUpPlaceholder" : "agentBtw.askPlaceholder");
  const closePanel = useCallback(() => setOpen(false), []);
  const retryHistory = useCallback(() => setHistoryVersion((current) => current + 1), []);
  const handleScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    followAnswer.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
  }, []);
  const scrollToAnswer = useCallback(() => {
    if (followAnswer.current) scrollRef.current?.scrollToEnd({ animated: false });
  }, []);
  const submitQuestion = useCallback(() => {
    const text = (questionInput.current?.getText() ?? question).trim();
    if (text && canAsk) ask(text, selectedTopicId);
  }, [ask, canAsk, question, selectedTopicId]);

  if (!open) return null;

  return (
    <Animated.View
      style={[styles.panel, overlay && styles.overlay, keyboardStyle]}
      testID="agent-btw-panel"
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {t("agentBtw.title")}
        </Text>
        {!readOnly && busy ? (
          <Button
            size="xs"
            variant="secondary"
            onPress={cancel}
            disabled={!connected || cancelling}
            testID="agent-btw-cancel"
          >
            {cancelling ? t("agentBtw.cancelling") : t("agentBtw.cancel")}
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onPress={closePanel} testID="agent-btw-close">
          {t("common.actions.close")}
        </Button>
      </View>
      <Text style={styles.muted}>{t(readOnly ? "agentBtw.readOnly" : "agentBtw.description")}</Text>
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
      <BtwTopics
        records={records}
        selectedId={selectedTopicId}
        readOnly={readOnly}
        disabled={starting !== null}
        onSelect={selectTopic}
      />
      <ScrollView
        ref={scrollRef}
        style={styles.grow}
        contentContainerStyle={styles.turns}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onContentSizeChange={scrollToAnswer}
      >
        <BtwAnswers
          record={selected}
          connected={connected}
          loading={historyLoading}
          readOnly={readOnly}
          onCopy={copyAnswer}
        />
      </ScrollView>
      {!readOnly ? (
        <View style={styles.askRow}>
          <EditingTextInput
            ref={questionInput}
            accessibilityLabel={inputLabel}
            placeholder={inputLabel}
            initialValue={question}
            onChangeText={setQuestion}
            onSubmitEditing={submitQuestion}
            editable={!starting}
            style={styles.input}
            testID="agent-btw-input"
          />
          <Button
            size="sm"
            onPress={submitQuestion}
            disabled={!canAsk || !question.trim()}
            testID="agent-btw-ask"
          >
            {t(selected ? "agentBtw.followUp" : "agentBtw.ask")}
          </Button>
        </View>
      ) : null}
    </Animated.View>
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
    <View style={styles.topics}>
      <ScrollView
        horizontal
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
  onCopy: (answer: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (record) {
    return [record, ...(record.followUps ?? [])].map((turn) => (
      <BtwTurn key={`${record.id}:${turn.createdAt}`} turn={turn} onCopy={onCopy} />
    ));
  }
  let label = readOnly ? "agentBtw.emptyHistory" : "agentBtw.empty";
  if (connected && loading) label = "agentBtw.loading";
  return <Text style={styles.muted}>{t(label)}</Text>;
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

  return (
    <>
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
    </>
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
      <Text numberOfLines={1} style={styles.text}>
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
  onCopy: (answer: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const copy = useCallback(() => void onCopy(turn.answer), [onCopy, turn.answer]);
  return (
    <View style={styles.turn} testID="agent-btw-turn">
      <Text selectable style={styles.question}>
        {turn.question}
      </Text>
      <View style={styles.turnActions}>
        <Text
          role="status"
          style={turn.status === "error" ? styles.error : styles.muted}
          testID="agent-btw-status"
        >
          {t(`agentBtw.status.${turn.status}`)}
        </Text>
        {turn.answer ? (
          <Button size="xs" variant="ghost" onPress={copy} testID="agent-btw-copy">
            {t("agentBtw.copy")}
          </Button>
        ) : null}
      </View>
      {turn.answer ? <MarkdownRenderer variant="compact" text={turn.answer} /> : null}
      {turn.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {turn.error}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  panel: {
    width: 400,
    flexShrink: 0,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
    borderLeftWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  overlay: { position: "absolute", inset: 0, width: "100%", borderLeftWidth: 0, zIndex: 2 },
  header: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  historyError: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  title: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: "600",
  },
  text: { color: theme.colors.foreground },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  grow: { flex: 1, minHeight: 0 },
  topics: { flexShrink: 0 },
  topicList: { gap: theme.spacing[2] },
  topic: {
    maxWidth: 208,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  topicSelected: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.borderAccent },
  turns: { gap: theme.spacing[2] },
  turn: {
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  question: { color: theme.colors.foreground, fontWeight: "600" },
  turnActions: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  askRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  input: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    color: theme.colors.foreground,
  },
}));
