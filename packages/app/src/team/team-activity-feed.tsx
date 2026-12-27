import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  Bot,
  ChevronDown,
  CircleDot,
  Crown,
  GitBranch,
  ShieldCheck,
  User,
} from "lucide-react-native";
import {
  TEAM_USER_SENDER_ID,
  type TeamMessage,
  type TeamWorkerView,
} from "@omp-desktop/protocol/agent-team";
import { Button } from "@/components/ui/button";
import { StatusRing } from "@/components/status-ring";
import { identityForeground, identityTint } from "@/styles/identity-colors";
import type { Theme } from "@/styles/theme";
import type { TeamMemberPresentation } from "./team-worker-views";
import type { TeamActivityState } from "./use-team-activity";
import { teamWorkerDisplayName } from "./worker-name";

interface FeedProps {
  activity: TeamActivityState;
  leadId: string;
  leadName: string;
  leadIntent?: string | null;
  workers: readonly TeamWorkerView[];
  liveWorkers?: ReadonlyMap<string, TeamMemberPresentation>;
}

const ThemedLead = withUnistyles(Crown);
const ThemedUser = withUnistyles(User);
const ThemedWorker = withUnistyles(Bot);
const ThemedReviewer = withUnistyles(ShieldCheck);
const ThemedBranch = withUnistyles(GitBranch);
const ThemedCheckpoint = withUnistyles(CircleDot);
const muted = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const leadColor = (theme: Theme) => ({ color: identityForeground("violet", theme.colorScheme) });
const workerColor = (theme: Theme) => ({ color: identityForeground("blue", theme.colorScheme) });
const reviewColor = (theme: Theme) => ({ color: theme.colors.statusSuccess });
const blockedColor = (theme: Theme) => ({ color: theme.colors.statusDanger });

interface Signal {
  kind: "assignment" | "checkpoint" | "review" | "intent";
  key: string;
  title: string;
  text: string;
  blocked?: boolean;
}
type Row = Signal | { kind: "message"; key: string; message: TeamMessage };

function SignalRow({ signal }: { signal: Signal }) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((value) => !value), []);
  const { kind, title, text, blocked } = signal;
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  let icon = <ThemedBranch size={14} uniProps={muted} />;
  if (kind === "intent") icon = <StatusRing backdrop="surface1" />;
  if (kind === "review")
    icon = <ThemedReviewer size={14} uniProps={blocked ? blockedColor : reviewColor} />;
  if (kind === "checkpoint")
    icon = <ThemedCheckpoint size={14} uniProps={blocked ? blockedColor : muted} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={toggle}
      style={styles.signal}
      testID={`team-event-${signal.key}`}
    >
      {icon}
      <Text style={styles.signalText} numberOfLines={expanded ? undefined : 2}>
        <Text
          style={[
            styles.signalTitle,
            kind === "review" && styles.success,
            blocked && styles.danger,
          ]}
        >
          {title}
        </Text>
        {`  ${text}`}
      </Text>
    </Pressable>
  );
}

function MessageRow({
  message,
  leadId,
  reviewer,
  sender,
  recipient,
}: {
  message: TeamMessage;
  leadId: string;
  reviewer: boolean;
  sender: string;
  recipient: string;
}) {
  const { t } = useTranslation();
  const user = message.senderId === TEAM_USER_SENDER_ID;
  const lead = message.senderId === leadId;
  let icon = <ThemedWorker size={13} uniProps={workerColor} />;
  if (user) icon = <ThemedUser size={13} uniProps={muted} />;
  else if (lead) icon = <ThemedLead size={13} uniProps={leadColor} />;
  else if (reviewer) icon = <ThemedReviewer size={13} uniProps={reviewColor} />;
  return (
    <View
      style={[styles.message, user && styles.ownMessage]}
      testID={`team-message-${message.seq}`}
    >
      <View style={styles.route}>
        {icon}
        <Text
          style={[
            styles.sender,
            lead && styles.lead,
            reviewer && styles.success,
            user && styles.self,
          ]}
          numberOfLines={1}
        >
          {sender}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          → {recipient}
        </Text>
        {message.urgent ? <Text style={styles.urgent}>{t("teamTrack.urgent")}</Text> : null}
        <Text style={styles.sequence}>#{message.seq}</Text>
      </View>
      <View style={[styles.bubble, user && styles.ownBubble]}>
        <Text style={styles.body} selectable>
          {message.text}
        </Text>
      </View>
    </View>
  );
}

export function TeamActivityFeed({
  activity,
  leadId,
  leadName,
  leadIntent,
  workers,
  liveWorkers,
}: FeedProps) {
  const { t } = useTranslation();
  const { data, markRead, unread } = activity;
  const members = useMemo(
    () =>
      new Map(
        workers.map((worker) => [
          worker.id,
          { name: teamWorkerDisplayName(worker), role: worker.role },
        ]),
      ),
    [workers],
  );
  const name = useCallback(
    (id: string) => {
      if (id === TEAM_USER_SENDER_ID) return t("teamTrack.you");
      if (id === leadId || id === "lead") return leadName;
      if (id === "all") return t("teamTrack.all");
      return members.get(id)?.name ?? id;
    },
    [leadId, leadName, members, t],
  );

  // The host gives messages a sequence, but exposes worker events only as snapshots.
  // Keep the latest value per event in observation order, not a fabricated time series.
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    const signals = new Map<string, Signal>();
    for (const worker of workers) {
      const { id, assignment, parentWorkerId, checkpoint, reviewReport, reviewFocus } = worker;
      if (assignment) {
        const key = `assignment-${id}`;
        signals.set(key, {
          key,
          kind: "assignment",
          title: `${name(parentWorkerId ?? leadId)} → ${name(id)}`,
          text: assignment,
        });
      }
      if (checkpoint) {
        const key = `checkpoint-${id}`;
        const text = [
          checkpoint.summary,
          checkpoint.blocker && `${t("teamTrack.checkpoint.blocker")}: ${checkpoint.blocker}`,
          checkpoint.nextSteps && `${t("teamTrack.checkpoint.nextSteps")}: ${checkpoint.nextSteps}`,
        ]
          .filter(Boolean)
          .join(" · ");
        signals.set(key, {
          key,
          kind: "checkpoint",
          title: `${name(id)} · ${t("teamTrack.checkpoint.title")}`,
          text,
          blocked: Boolean(checkpoint.blocker),
        });
      }
      if (reviewReport) {
        const key = `review-${id}`;
        const title = [name(id), t(`teamTrack.reviewVerdict.${reviewReport.verdict}`), reviewFocus]
          .filter(Boolean)
          .join(" · ");
        signals.set(key, {
          key,
          kind: "review",
          title,
          text: reviewReport.evidence,
          blocked: reviewReport.verdict === "block",
        });
      }
      const intent = liveWorkers?.get(id)?.workingIntent;
      if (intent && (worker.phase === "running" || worker.phase === "starting")) {
        const key = `intent-${id}`;
        signals.set(key, { key, kind: "intent", title: name(id), text: intent });
      }
    }
    if (leadIntent)
      signals.set("intent-lead", {
        key: "intent-lead",
        kind: "intent",
        title: leadName,
        text: leadIntent,
      });
    setRows((previous) => {
      const pending = new Map(signals);
      let lastSeq = 0;
      const next = previous.filter((row) => {
        if (row.kind === "message") {
          lastSeq = row.message.seq;
          return true;
        }
        const current = pending.get(row.key);
        if (
          !current ||
          current.text !== row.text ||
          current.title !== row.title ||
          current.blocked !== row.blocked
        )
          return false;
        pending.delete(row.key);
        return true;
      });
      next.push(...pending.values());
      for (const message of data?.messages ?? []) {
        if (message.seq > lastSeq)
          next.push({ kind: "message", key: `message-${message.seq}`, message });
      }
      return pending.size === 0 &&
        next.length === previous.length &&
        lastSeq === (data?.messages.at(-1)?.seq ?? 0)
        ? previous
        : next;
    });
  }, [data?.messages, leadId, leadIntent, leadName, liveWorkers, name, t, workers]);

  const scroll = useRef<ScrollView>(null);
  const lastScroll = useRef({ offset: 0, height: 0, viewport: 0 });
  const [following, setFollowing] = useState(true);
  const follow = useCallback(() => {
    if (following) scroll.current?.scrollToEnd({ animated: false });
  }, [following]);
  useLayoutEffect(() => {
    if (rows.length) follow();
  }, [follow, rows]);
  const jump = useCallback(() => {
    setFollowing(true);
  }, []);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    // Resizing the roster or the picker also moves the scroll offset. Only
    // leave follow mode when scrolling up within an unchanged viewport.
    const last = lastScroll.current;
    const atEnd = contentSize.height - contentOffset.y - layoutMeasurement.height < 24;
    const sameLayout =
      last.height === contentSize.height && last.viewport === layoutMeasurement.height;
    if (atEnd || (sameLayout && contentOffset.y < last.offset)) setFollowing(atEnd);
    last.offset = contentOffset.y;
    last.height = contentSize.height;
    last.viewport = layoutMeasurement.height;
  }, []);
  useEffect(() => {
    if (following) markRead();
  }, [following, markRead]);

  return (
    <View style={styles.feed}>
      <ScrollView
        ref={scroll}
        style={styles.feed}
        onLayout={follow}
        onContentSizeChange={follow}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        testID="team-channel-messages-section"
      >
        <View style={styles.stream}>
          {rows.length === 0 ? (
            <Text style={styles.meta}>
              {t(data ? "teamTrack.noMessages" : "teamTrack.loading")}
            </Text>
          ) : null}
          {rows.map((row) =>
            row.kind === "message" ? (
              <MessageRow
                key={row.key}
                message={row.message}
                leadId={leadId}
                sender={name(row.message.senderId)}
                recipient={name(row.message.to)}
                reviewer={members.get(row.message.senderId)?.role === "reviewer"}
              />
            ) : (
              <SignalRow key={row.key} signal={row} />
            ),
          )}
        </View>
      </ScrollView>
      {!following ? (
        <View style={styles.jump}>
          <Button
            size="xs"
            variant="secondary"
            leftIcon={ChevronDown}
            onPress={jump}
            testID="team-feed-latest"
          >
            {unread ? t("teamTrack.unread", { count: unread }) : t("agentStream.scrollToBottom")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  feed: { flex: 1, minHeight: 0 },
  stream: { padding: theme.spacing[3], gap: theme.spacing[3] },
  jump: { position: "absolute", bottom: theme.spacing[2], alignSelf: "center", ...theme.shadow.sm },
  signal: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingVertical: 2,
  },
  signalText: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  signalTitle: { fontWeight: theme.fontWeight.medium, color: theme.colors.foreground },
  success: { color: theme.colors.statusSuccess },
  danger: { color: theme.colors.statusDanger },
  message: { alignItems: "flex-start", gap: theme.spacing[1] },
  ownMessage: { alignItems: "flex-end" },
  route: { flexDirection: "row", maxWidth: "100%", alignItems: "center", gap: theme.spacing[1] },
  sender: {
    flexShrink: 1,
    color: identityForeground("blue", theme.colorScheme),
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  lead: { color: identityForeground("violet", theme.colorScheme) },
  self: { color: theme.colors.foreground },
  meta: { flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  urgent: {
    color: theme.colors.statusWarning,
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
  },
  sequence: { color: theme.colors.foregroundMuted, fontSize: 11, marginStart: theme.spacing[1] },
  bubble: {
    maxWidth: "95%",
    backgroundColor: theme.colors.surface0,
    borderRadius: theme.borderRadius.lg,
    borderTopStartRadius: 2,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  ownBubble: {
    backgroundColor: identityTint("teal"),
    borderTopStartRadius: theme.borderRadius.lg,
    borderTopEndRadius: 2,
  },
  body: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, lineHeight: 19 },
}));
