import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type {
  AgentComposerPrediction,
  AgentStreamEventPayload,
} from "@omp-desktop/protocol/messages";

interface PendingPrediction {
  state: "pinned" | "lookup" | "dismissed" | "restore";
}

interface ConversationPrediction {
  provider: "omp" | "antigravity";
  model: string | null | undefined;
  turnId?: string;
  text: string | null;
  dismissed: boolean;
  pending?: PendingPrediction;
}

type PredictionChange = "completion" | "restore" | "change";

function invalidatesPrediction(event: AgentStreamEventPayload): boolean {
  switch (event.type) {
    case "thread_started":
    case "turn_started":
    case "turn_failed":
    case "turn_canceled":
      return true;
    case "timeline":
      return (
        event.item.type === "compaction" ||
        (event.item.type === "system_notice" &&
          (event.item.notice === "model_changed" || event.item.notice === "thinking_changed"))
      );
    default:
      return false;
  }
}

// Client identity scopes hosts; cached results never retain an editor or a DOM node.
const caches = new WeakMap<DaemonClient, ComposerPredictionCache>();

export function clearDisabledComposerPredictions(
  client: DaemonClient,
  omp: boolean,
  antigravity: boolean,
): void {
  const cache = caches.get(client);
  if (!omp) cache?.clear("omp");
  if (!antigravity) cache?.clear("antigravity");
}

export function getComposerPredictionCache(client: DaemonClient): ComposerPredictionCache {
  let cache = caches.get(client);
  if (!cache) {
    cache = new ComposerPredictionCache(client);
    caches.set(client, cache);
  }
  return cache;
}

export class ComposerPredictionCache {
  private readonly conversations = new Map<string, ConversationPrediction>();
  private readonly listeners = new Map<string, Set<(change: PredictionChange) => void>>();

  constructor(private readonly client: DaemonClient) {
    client.on("agent_stream", (message) => {
      if (message.type !== "agent_stream") return;
      const { agentId, event } = message.payload;
      const conversation = this.conversations.get(agentId);
      if (!conversation || event.provider !== conversation.provider) return;
      if (invalidatesPrediction(event)) {
        this.invalidate(agentId);
      } else if (event.type === "turn_completed") {
        if (!event.composerPrediction || !event.turnId) {
          this.invalidate(agentId);
          return;
        }
        if (conversation.turnId === event.turnId) return;
        this.conversations.set(agentId, {
          provider: conversation.provider,
          model: conversation.model,
          turnId: event.turnId,
          text: null,
          dismissed: false,
        });
        this.notify(agentId, "completion");
      }
    });
    client.subscribeConnectionStatus(() => {
      if (!client.isConnected) {
        this.clear();
        return;
      }
      // A pane can become active offline without remounting when the socket reconnects.
      for (const agentId of this.listeners.keys()) this.notify(agentId, "restore");
    });
    client.on("agent.rewind.response", (message) => {
      if (message.type === "agent.rewind.response" && message.payload.ok) {
        this.invalidate(message.payload.agentId);
      }
    });
    client.on("agent_deleted", (message) => {
      if (message.type === "agent_deleted") this.remove(message.payload.agentId);
    });
    client.on("agent_archived", (message) => {
      if (message.type === "agent_archived") this.remove(message.payload.agentId);
    });
  }

  subscribe(
    agentId: string,
    provider: ConversationPrediction["provider"],
    model: string | null | undefined,
    listener: (change: PredictionChange) => void,
  ) {
    const conversation = this.conversations.get(agentId);
    if (!conversation || conversation.provider !== provider) {
      this.conversations.set(agentId, { provider, model, text: null, dismissed: false });
    } else if (conversation.model !== model) {
      conversation.model = model;
      this.invalidate(agentId);
    }
    let listeners = this.listeners.get(agentId);
    if (!listeners) this.listeners.set(agentId, (listeners = new Set()));
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(agentId);
    };
  }

  text(agentId: string): string | null {
    const conversation = this.conversations.get(agentId);
    return conversation?.pending ? null : (conversation?.text ?? null);
  }

  matches(agentId: string, draft: string): boolean {
    // Keep the prefix for edits during validation, but don't render or accept it yet.
    const text = this.conversations.get(agentId)?.text;
    return text != null && draft.length < text.length && text.startsWith(draft);
  }

  async request(agentId: string, current = false): Promise<void> {
    const conversation = this.conversations.get(agentId);
    if (!conversation) return;
    // Only an empty editor can discover a missed completion. Matching drafts and
    // older daemons can revalidate the known turn but must not start a new one.
    const lookup = current && this.client.supportsCurrentComposerPrediction();
    if (!lookup && (!conversation.turnId || conversation.dismissed)) return;
    const previous = conversation.pending;
    if (previous && (previous.state === "dismissed" || previous.state === "restore")) {
      // An edit interrupted a lookup before we knew which turn to exclude.
      previous.state = "restore";
      return;
    }
    // A response can be valid when sent but superseded before delivery. Each return
    // needs a fresh check; the host shares the model work for the same turn.
    const pending: PendingPrediction = { state: lookup ? "lookup" : "pinned" };
    conversation.pending = pending;
    this.notify(agentId, "change");
    const result = await this.client
      .predictAgentNextMessage(
        agentId,
        lookup
          ? { excludeTurnId: conversation.dismissed ? conversation.turnId : undefined }
          : { turnId: conversation.turnId },
      )
      .catch(() => null);
    this.applyResult(agentId, pending, result);
  }

  private applyResult(
    agentId: string,
    pending: PendingPrediction,
    result: AgentComposerPrediction | null,
  ): void {
    const conversation = this.conversations.get(agentId);
    if (conversation?.pending !== pending) return;
    conversation.pending = undefined;
    if (pending.state === "dismissed" || pending.state === "restore") {
      if (result) conversation.turnId = result.turnId;
      if (pending.state === "restore") this.notify(agentId, "restore");
      return;
    }
    if (!result) {
      conversation.text = null;
      return;
    }
    conversation.dismissed = conversation.dismissed && result.turnId === conversation.turnId;
    conversation.turnId = result.turnId;
    conversation.text = conversation.dismissed ? null : result.text;
    this.notify(agentId, "change");
  }

  invalidate(agentId: string, reason: "reset" | "edit" = "reset"): void {
    const conversation = this.conversations.get(agentId);
    if (!conversation) return;
    conversation.text = null;
    conversation.dismissed = true;
    const pending = conversation.pending;
    if (reason === "edit" && pending && pending.state !== "pinned") {
      pending.state = "dismissed";
    } else {
      conversation.pending = undefined;
    }
    this.notify(agentId, "change");
  }

  clear(provider?: ConversationPrediction["provider"]): void {
    for (const [agentId, conversation] of this.conversations) {
      if (!provider || conversation.provider === provider) this.invalidate(agentId);
    }
  }

  private remove(agentId: string): void {
    this.conversations.delete(agentId);
    this.notify(agentId, "change");
  }

  private notify(agentId: string, change: PredictionChange): void {
    for (const listener of this.listeners.get(agentId) ?? []) listener(change);
  }
}
