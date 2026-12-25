import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { AgentGoalAction, AgentGoalSnapshot } from "@omp-desktop/protocol/messages";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { latestGoalUpdate } from "@/agent-stream/model";
import { Button } from "@/components/ui/button";
import { useSessionStore } from "@/stores/session-store";
import { readGoalDraft, readGoalSnapshot, resolveLiveGoal, type GoalDraft } from "./goal";
import { GoalBar } from "./goal-bar";

const EMPTY_DRAFT: GoalDraft = { objective: "", limits: {} };

interface LiveGoalProps {
  agentId: string;
  client: Pick<
    DaemonClient,
    "getAgentConfiguration" | "setAgentGoalObjective" | "controlAgentGoal"
  > | null;
}

export function LiveGoalBar({
  serverId,
  agentId,
  client,
  selected,
}: LiveGoalProps & { serverId: string; selected: boolean }) {
  const metadata = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return latestGoalUpdate(
      session?.agentStreamTail.get(agentId),
      session?.agentStreamHead.get(agentId),
    );
  });
  const snapshot = useMemo(() => readGoalSnapshot(metadata), [metadata]);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const dismiss = useCallback(() => setDismissedId(snapshot?.id ?? null), [snapshot?.id]);
  if (selected) return <SelectedGoalBar agentId={agentId} client={client} snapshot={snapshot} />;
  // Completion restores Standard. Show the final counters without exposing any
  // actions that could run an old goal from the transcript.
  if (snapshot?.status !== "complete" || snapshot.id === dismissedId) return null;
  return <GoalBar draft={EMPTY_DRAFT} goal={snapshot} disabled={false} onDelete={dismiss} />;
}

function SelectedGoalBar({
  agentId,
  client,
  snapshot,
}: LiveGoalProps & { snapshot: AgentGoalSnapshot | null }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<GoalDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{
    previous: AgentGoalSnapshot | null;
    current: AgentGoalSnapshot | null;
  } | null>(null);

  useEffect(() => {
    if (!client) return;
    let disposed = false;
    setLoadError(null);
    setDraft(null);
    async function loadDraft(connection: NonNullable<LiveGoalProps["client"]>) {
      try {
        const { featureValues } = await connection.getAgentConfiguration(agentId);
        if (!disposed) setDraft(readGoalDraft(featureValues) ?? EMPTY_DRAFT);
      } catch (cause) {
        if (!disposed) setLoadError(cause instanceof Error ? cause.message : String(cause));
      }
    }
    void loadDraft(client);
    return () => {
      disposed = true;
    };
  }, [agentId, client, attempt]);

  const control = useCallback(
    async (action: AgentGoalAction) => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const current = await client.controlAgentGoal(agentId, action);
      // The stream can arrive either before or after the control response. Only
      // bridge the gap while the previous event is still the most recent one.
      setResponse({ previous: snapshot, current });
      setDraft(EMPTY_DRAFT);
    },
    [agentId, client, snapshot, t],
  );
  const remove = useCallback(() => control("delete"), [control]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const save = useCallback(
    async (next: GoalDraft) => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      await client.setAgentGoalObjective(agentId, next.objective, next.limits);
      setDraft(next);
    },
    [agentId, client, t],
  );

  const current = response?.previous === snapshot ? response.current : snapshot;
  const goal = resolveLiveGoal(current, draft);
  if (loadError && goal?.status !== "active") {
    return (
      <Button size="sm" variant="secondary" onPress={retry}>
        {loadError} · {t("common.actions.retry")}
      </Button>
    );
  }
  return (
    <GoalBar
      goal={goal}
      draft={draft ?? EMPTY_DRAFT}
      disabled={!client || (!draft && goal?.status !== "active")}
      onSave={save}
      onToggle={control}
      onDelete={remove}
    />
  );
}
