import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionState, DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type {
  TeamActivity,
  TeamMessage,
  TeamRequest,
  TeamResult,
  TeamView,
} from "@omp-desktop/protocol/agent-team";
import { i18n } from "@/i18n/i18next";
import { toErrorMessage } from "@/utils/error-messages";

export type TeamConnection = "loading" | "ready" | "error" | "offline";
export type TeamControl = "pause" | "resume" | "stop";

type TeamWatchSnapshot = {
  view: TeamView | null;
  connection: TeamConnection;
  error: string | null;
};
type Listener = (snapshot: TeamWatchSnapshot) => void;
type TeamViewRequest = Extract<TeamRequest, { op: "get" | TeamControl | "cancelWorker" }>;
type TeamActivityRequest = Extract<
  TeamRequest,
  { op: "activity" | "sendMessage" | "setNote" | "deleteNote" }
>;
interface WatchEpoch {
  socket: ConnectionState;
  release: (() => Promise<void>) | null;
  fetching: boolean;
  refresh: boolean;
  wantedRevision: number;
}

const OFFLINE: TeamWatchSnapshot = { view: null, connection: "offline", error: null };
const LOADING: TeamWatchSnapshot = { ...OFFLINE, connection: "loading" };
const watches = new WeakMap<DaemonClient, Map<string, TeamWatch>>();

function teamFrom(result: TeamResult, leadId: string): TeamView | null {
  if (result.kind !== "team" || (result.team && result.team.leadId !== leadId)) {
    throw new Error(i18n.t("teamTrack.unavailable"));
  }
  return result.team;
}

// The Lead and Worker panes share one snapshot, refresh loop, and client watch lease.
class TeamWatch {
  private readonly listeners = new Set<Listener>();
  private snapshot: TeamWatchSnapshot;
  private epoch: WatchEpoch | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly client: DaemonClient,
    private readonly leadId: string,
    private readonly onEmpty: () => void,
    initialView: TeamView | null,
  ) {
    this.snapshot = initialView ? { ...OFFLINE, view: initialView } : OFFLINE;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    this.start();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) this.stop();
    };
  }

  private start(): void {
    if (this.unsubscribe) return;
    const offChanged = this.client.on("agent.team.changed", ({ payload }) => {
      const epoch = this.epoch;
      if (!epoch || payload.leadId !== this.leadId) return;
      epoch.wantedRevision = Math.max(epoch.wantedRevision, payload.revision);
      if (epoch.wantedRevision > this.revision) void this.fetch(epoch);
    });
    const offConnection = this.client.subscribeConnectionStatus((socket) => {
      if (socket.status !== "connected") {
        this.releaseEpoch();
        this.publish({ ...this.snapshot, connection: "offline", error: null });
        return;
      }
      if (this.epoch?.socket === socket) return;
      this.releaseEpoch();
      const epoch: WatchEpoch = {
        socket,
        release: null,
        fetching: false,
        refresh: true,
        wantedRevision: this.revision,
      };
      this.epoch = epoch;
      this.publish({ ...this.snapshot, connection: "loading", error: null });
      void this.fetch(epoch);
    });
    this.unsubscribe = () => {
      offChanged();
      offConnection();
    };
  }

  private stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.releaseEpoch();
    this.onEmpty();
  }

  private releaseEpoch(): void {
    const epoch = this.epoch;
    this.epoch = null;
    if (epoch?.release) void epoch.release();
  }

  private get revision(): number {
    return this.snapshot.view?.revision ?? -1;
  }

  private publish(snapshot: TeamWatchSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener(snapshot);
  }

  private accept(view: TeamView | null): void {
    if ((view?.revision ?? -1) < this.revision) return;
    this.publish({ view, connection: "ready", error: null });
  }

  private requestView(input: TeamViewRequest): Promise<TeamResult> {
    // Older hosts reject unknown request fields; legacy views omit assignment text.
    return this.client.requestAgentTeam(
      this.client.getLastServerInfoMessage()?.features?.ompTeamTaskAssignments === true
        ? { ...input, includeAssignments: true }
        : input,
    );
  }

  private async fetch(epoch: WatchEpoch): Promise<void> {
    if (epoch.fetching || this.epoch !== epoch) return;
    epoch.fetching = true;
    try {
      let retriedRevision: number | null = null;
      do {
        epoch.refresh = false;
        let view: TeamView | null;
        if (epoch.release) {
          const result = await this.requestView({ op: "get", leadId: this.leadId });
          if (this.epoch !== epoch) return;
          view = teamFrom(result, this.leadId);
        } else {
          const lease = await this.client.watchAgentTeam(this.leadId);
          if (this.epoch !== epoch) {
            void lease.unsubscribe();
            return;
          }
          epoch.release = lease.unsubscribe;
          view = lease.view;
        }
        const revision = view?.revision ?? -1;
        const wantedRevision = epoch.wantedRevision;
        if (revision >= wantedRevision) this.accept(view);
        if (this.revision < wantedRevision || this.snapshot.connection !== "ready") {
          if (retriedRevision === wantedRevision) throw new Error(i18n.t("teamTrack.unavailable"));
          retriedRevision = wantedRevision;
          epoch.refresh = true;
        } else {
          retriedRevision = null;
        }
      } while (epoch.refresh);
    } catch (error) {
      if (this.epoch === epoch) {
        this.publish({ ...this.snapshot, connection: "error", error: toErrorMessage(error) });
      }
    } finally {
      epoch.fetching = false;
    }
  }

  refresh(): void {
    if (!this.epoch) return;
    this.epoch.refresh = true;
    void this.fetch(this.epoch);
  }

  private async request(input: TeamViewRequest | TeamActivityRequest): Promise<TeamResult> {
    const epoch = this.epoch;
    if (!epoch || this.snapshot.connection !== "ready")
      throw new Error(i18n.t("teamTrack.unavailable"));
    const result = await (input.op === "activity" ||
    input.op === "sendMessage" ||
    input.op === "setNote" ||
    input.op === "deleteNote"
      ? this.client.requestAgentTeam(input)
      : this.requestView(input));
    if (this.epoch !== epoch) throw new Error(i18n.t("teamTrack.unavailable"));
    return result;
  }

  async readCycle(cycle: number | null): Promise<TeamView> {
    const view = teamFrom(
      await this.request({
        op: "get",
        leadId: this.leadId,
        ...(cycle === null ? {} : { cycle }),
      }),
      this.leadId,
    );
    if (!view || (cycle !== null && view.cycle?.number !== cycle)) {
      throw new Error(i18n.t("teamTrack.unavailable"));
    }
    if (cycle !== null) return view;
    this.accept(view);
    return this.snapshot.view ?? view;
  }

  async readActivity(cycle: number, after?: number): Promise<TeamActivity> {
    const result = await this.request({ op: "activity", leadId: this.leadId, cycle, after });
    if (result.kind !== "activity" || result.activity.cycle !== cycle) {
      throw new Error(i18n.t("teamTrack.unavailable"));
    }
    return result.activity;
  }

  async sendMessage(input: {
    to: TeamMessage["to"];
    text: string;
    urgent?: boolean;
  }): Promise<TeamActivity> {
    const result = await this.request({
      op: "sendMessage",
      leadId: this.leadId,
      to: input.to,
      text: input.text,
      ...(input.urgent !== undefined ? { urgent: input.urgent } : {}),
    });
    if (result.kind !== "activity") throw new Error(i18n.t("teamTrack.unavailable"));
    return result.activity;
  }

  async setNote(input: { key: string; value: string }): Promise<TeamActivity> {
    const result = await this.request({
      op: "setNote",
      leadId: this.leadId,
      key: input.key,
      value: input.value,
    });
    if (result.kind !== "activity") throw new Error(i18n.t("teamTrack.unavailable"));
    return result.activity;
  }

  async deleteNote(key: string): Promise<TeamActivity> {
    const result = await this.request({ op: "deleteNote", leadId: this.leadId, key });
    if (result.kind !== "activity") throw new Error(i18n.t("teamTrack.unavailable"));
    return result.activity;
  }

  async control(action: TeamControl | { workerId: string }): Promise<void> {
    try {
      const input: TeamViewRequest =
        typeof action === "string"
          ? { op: action, leadId: this.leadId }
          : { op: "cancelWorker", leadId: this.leadId, workerId: action.workerId };
      const view = teamFrom(await this.request(input), this.leadId);
      if (!view) throw new Error(i18n.t("teamTrack.unavailable"));
      this.accept(view);
    } catch (error) {
      // A failed control can still have persisted an intermediate phase (e.g. pausing).
      this.refresh();
      throw error;
    }
  }
}

function getWatch(client: DaemonClient, leadId: string, initialView: TeamView | null): TeamWatch {
  let byLead = watches.get(client);
  if (!byLead) watches.set(client, (byLead = new Map()));
  const existing = byLead.get(leadId);
  if (existing) return existing;
  const map = byLead;
  const watch = new TeamWatch(client, leadId, () => map.delete(leadId), initialView);
  byLead.set(leadId, watch);
  return watch;
}

export function useAgentTeam({
  client,
  leadId,
  serverId,
}: {
  client: DaemonClient | null;
  leadId: string | null;
  serverId: string;
}) {
  const target = useMemo(() => ({ client, leadId, serverId }), [client, leadId, serverId]);
  const retained = useRef<{ serverId: string; view: TeamView } | null>(null);
  const lease = useRef<{ target: typeof target; watch: TeamWatch } | null>(null);
  const [observed, setObserved] = useState<{
    target: typeof target;
    snapshot: TeamWatchSnapshot;
  } | null>(null);
  useEffect(() => {
    if (!target.client || !target.leadId) return;
    const previous = retained.current;
    const initialView =
      previous?.serverId === target.serverId && previous.view.leadId === target.leadId
        ? previous.view
        : null;
    const watch = getWatch(target.client, target.leadId, initialView);
    const current = { target, watch };
    lease.current = current;
    const release = watch.subscribe((snapshot) => {
      if (snapshot.view) retained.current = { serverId: target.serverId, view: snapshot.view };
      setObserved({ target, snapshot });
    });
    return () => {
      lease.current = null;
      release();
    };
  }, [target]);

  const activeWatch = useCallback(() => {
    if (lease.current?.target !== target) throw new Error(i18n.t("teamTrack.unavailable"));
    return lease.current.watch;
  }, [target]);
  const onControl = useCallback(
    async (action: TeamControl) => activeWatch().control(action),
    [activeWatch],
  );
  const onCancelWorker = useCallback(
    async (workerId: string) => activeWatch().control({ workerId }),
    [activeWatch],
  );
  const onReadCycle = useCallback(
    async (cycle: number | null) => activeWatch().readCycle(cycle),
    [activeWatch],
  );
  const onReadActivity = useCallback(
    async (cycle: number, after?: number) => activeWatch().readActivity(cycle, after),
    [activeWatch],
  );
  const onSendMessage = useCallback(
    async (input: { to: TeamMessage["to"]; text: string; urgent?: boolean }) =>
      activeWatch().sendMessage(input),
    [activeWatch],
  );
  const onSetNote = useCallback(
    async (input: { key: string; value: string }) => activeWatch().setNote(input),
    [activeWatch],
  );
  const onDeleteNote = useCallback(
    async (key: string) => activeWatch().deleteNote(key),
    [activeWatch],
  );
  const onRetry = useCallback(() => {
    if (lease.current?.target === target) lease.current.watch.refresh();
  }, [target]);

  const fallback = client?.isConnected && leadId ? LOADING : OFFLINE;
  const previousView =
    observed?.target.serverId === serverId && observed.target.leadId === leadId
      ? observed.snapshot.view
      : null;
  const snapshot =
    observed?.target === target
      ? observed.snapshot
      : previousView
        ? { ...fallback, view: previousView }
        : fallback;
  return {
    ...snapshot,
    onControl,
    onCancelWorker,
    onReadCycle,
    onReadActivity,
    onSendMessage,
    onSetNote,
    onDeleteNote,
    onRetry,
  };
}
