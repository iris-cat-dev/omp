import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { AgentStreamEventPayload } from "@omp-desktop/protocol/messages";

interface ConversationPrediction {
  model: string | null | undefined;
  turnId?: string;
  text: string | null;
  dismissed: boolean;
  pending?: { dismissed: boolean; returned: boolean };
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
      if (!conversation || event.provider !== "omp") return;
      if (invalidatesPrediction(event)) {
        this.invalidate(agentId);
      } else if (event.type === "turn_completed") {
        if (!event.composerPrediction || !event.turnId) {
          this.invalidate(agentId);
          return;
        }
        if (conversation.turnId === event.turnId) return;
        this.conversations.set(agentId, {
          model: conversation.model,
          turnId: event.turnId,
          text: null,
          dismissed: false,
        });
        this.notify(agentId, "completion");
      }
    });
    client.subscribeConnectionStatus(() => this.clear());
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
    model: string | null | undefined,
    listener: (change: PredictionChange) => void,
  ) {
    const conversation = this.conversations.get(agentId);
    if (!conversation) {
      this.conversations.set(agentId, { model, text: null, dismissed: false });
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
    return this.conversations.get(agentId)?.text ?? null;
  }

  async request(agentId: string, current = false): Promise<void> {
    const conversation = this.conversations.get(agentId);
    if (!conversation) return;
    // Only an empty editor can discover a missed completion. Matching drafts and
    // older daemons can revalidate the known turn but must not start a new one.
    const lookup = current && this.client.supportsCurrentComposerPrediction();
    if (conversation.pending) {
      conversation.pending.returned ||= lookup;
      return;
    }
    if (!lookup && (!conversation.turnId || conversation.dismissed)) return;
    const pending = { dismissed: false, returned: false };
    conversation.pending = pending;
    conversation.text = null;
    this.notify(agentId, "change");
    const result = await this.client
      .predictAgentNextMessage(agentId, lookup ? undefined : conversation.turnId)
      .catch(() => undefined);
    if (this.conversations.get(agentId) !== conversation) return;
    conversation.pending = undefined;
    // A previously pending turn may have been superseded while the pane was away.
    // Ask the active editor to check the current turn only if that request yielded no text.
    if (pending.returned && !pending.dismissed && result !== undefined && !result?.text) {
      this.notify(agentId, "restore");
      return;
    }
    if (!result) return;
    // Edits made during a lookup dismiss its turn even if we only learn its ID now.
    conversation.dismissed =
      pending.dismissed || (conversation.dismissed && result.turnId === conversation.turnId);
    conversation.turnId = result.turnId;
    conversation.text = conversation.dismissed ? null : result.text;
    this.notify(agentId, "change");
  }

  invalidate(agentId: string): void {
    const conversation = this.conversations.get(agentId);
    if (!conversation) return;
    conversation.text = null;
    conversation.dismissed = true;
    if (conversation.pending) conversation.pending.dismissed = true;
    this.notify(agentId, "change");
  }

  clear(): void {
    for (const agentId of this.conversations.keys()) this.invalidate(agentId);
  }

  private remove(agentId: string): void {
    this.conversations.delete(agentId);
    this.notify(agentId, "change");
  }

  private notify(agentId: string, change: PredictionChange): void {
    for (const listener of this.listeners.get(agentId) ?? []) listener(change);
  }
}
