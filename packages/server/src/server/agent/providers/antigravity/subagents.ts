import type { ToolCallUpdate } from "@agentclientprotocol/sdk";
import type { AgentStreamEvent, AgentTimelineItem, ToolCallDetail } from "../../agent-sdk-types.js";
import type { ProviderSubagentStatus } from "../../provider-subagents/store.js";
import {
  AgyTranscriptTail,
  isAgyConversationId,
  parseAgySubagentCreation,
  type AgyTranscriptStep,
} from "./subagent-transcript.js";

const POLL_MS = 1_000;
// A parent can consume the report while the child is still writing its closing response.
const REPORT_DRAIN_MS = 5_000;

type SubagentEvent = Extract<AgentStreamEvent, { type: "provider_subagent" }>;
type Emit = (event: SubagentEvent) => void;
type NativeTool = NonNullable<AgyTranscriptStep["tools"]>[number];

interface Child {
  id: string;
  tail: AgyTranscriptTail;
  status: ProviderSubagentStatus;
  link: "pending" | "linked" | "rejected";
  lastIndex: number;
  model?: string;
  dispatch: Dispatch;
  tools: Map<number, NativeTool>;
  drainUntil?: number;
  outcome?: { status: "completed" | "failed"; message?: string; timestamp?: string };
}

interface Dispatch {
  role?: string;
  typeName?: string;
  toolCallId?: string;
}

function field(args: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = args?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function dispatchMetadata(args: Record<string, unknown> | undefined): Dispatch {
  return { role: field(args, "Role"), typeName: field(args, "TypeName") };
}

function systemMessage(text: string | undefined): { sender: string; message: string } | undefined {
  const match = text?.match(
    /(?:^|\r?\n)\[Message\] (?:timestamp=\S+ )?sender=(\S+) (?:priority=\S+ )?content=([\s\S]*)/,
  );
  if (!match) return undefined;
  return { sender: match[1], message: match[2].replace(/\r?\n<\/SYSTEM_MESSAGE>\s*$/, "") };
}

function toolDetail(tool: NativeTool, text?: string): ToolCallDetail {
  if (tool.name === "run_command") {
    const command = field(tool.args, "CommandLine");
    if (command) return { type: "shell", command, cwd: field(tool.args, "Cwd"), output: text };
  }
  return { type: "plain_text", label: tool.name, text };
}

export class AntigravitySubagents {
  readonly #parent: AgyTranscriptTail;
  readonly #children = new Map<string, Child>();
  readonly #active = new Set<Child>();
  readonly #dispatches = new Map<number, Dispatch>();
  #history?: Promise<SubagentEvent[]>;
  #timer?: ReturnType<typeof setTimeout>;
  #reading?: Promise<boolean>;
  #connected = false;
  #promptRunning = false;
  #readRequested = false;

  constructor(
    private readonly brainDir: string,
    private readonly parentId: string,
    private readonly recover: boolean,
    private readonly emit: Emit,
  ) {
    this.#parent = new AgyTranscriptTail(brainDir, parentId);
  }

  async *history(): AsyncGenerator<SubagentEvent> {
    if (this.recover) yield* await this.#restore();
  }

  async connect(live: boolean): Promise<void> {
    if (this.recover) await this.#restore();
    this.#connected = live;
    if (this.#active.size > 0) this.#schedule(POLL_MS);
  }

  promptRunning(running: boolean): void {
    this.#promptRunning = running;
    this.#requestRead();
  }

  acceptTool(tool: ToolCallUpdate): void {
    if (
      !this.#connected ||
      tool.status === "failed" ||
      (tool.name !== "invoke_subagent" && tool.title !== "Run invoke_subagent")
    ) {
      return;
    }
    let id = parseAgySubagentCreation(tool.rawOutput);
    if (!id) {
      for (const item of tool.content ?? []) {
        if (item.type === "content" && item.content.type === "text") {
          id = parseAgySubagentCreation(item.content.text);
          if (id) break;
        }
      }
    }
    if (!id) return;
    const args =
      typeof tool.rawInput === "object" && tool.rawInput !== null && !Array.isArray(tool.rawInput)
        ? (tool.rawInput as Record<string, unknown>)
        : undefined;
    this.#register(
      id,
      { ...dispatchMetadata(args), toolCallId: JSON.stringify([tool.toolCallId, 0]) },
      this.emit,
    );
    this.#requestRead();
  }

  async disconnect(terminated: boolean): Promise<void> {
    const hasPendingRead = this.#readRequested || this.#reading || this.#active.size > 0;
    this.#connected = false;
    this.#promptRunning = false;
    this.#readRequested = false;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#reading;
    await this.#history;
    if (!terminated || !hasPendingRead) return;
    // The subprocess has stopped: drain what it wrote before closing the remaining rows.
    while (await this.#read(this.emit)) {
      /* drain bounded reads */
    }
    for (const child of this.#active) {
      this.#setStatus(child, "canceled", this.emit);
    }
    this.#active.clear();
  }

  #restore(): Promise<SubagentEvent[]> {
    this.#history ??= (async () => {
      const events: SubagentEvent[] = [];
      const append: Emit = (event) => events.push(event);
      while (await this.#read(append)) {
        /* drain bounded reads */
      }
      return events;
    })();
    return this.#history;
  }

  #requestRead(): void {
    this.#readRequested = true;
    this.#schedule(0);
  }

  #schedule(delay: number): void {
    if (!this.#connected || this.#timer || this.#reading) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#readRequested = false;
      const reading = this.#read(this.emit);
      this.#reading = reading;
      void reading.then((more) => {
        this.#reading = undefined;
        if (more || this.#readRequested) this.#schedule(0);
        else if (this.#promptRunning || this.#active.size > 0) this.#schedule(POLL_MS);
      });
    }, delay);
    this.#timer.unref();
  }

  async #read(emit: Emit): Promise<boolean> {
    const parentHasMore = await this.#parent.read((step) => this.#parentStep(step, emit));
    // Parent results may assign outcomes to children. Read them in journal order first.
    if (parentHasMore) return true;
    let more = false;
    for (const child of this.#active) {
      const childHasMore = await child.tail.read((step) => this.#childStep(child, step, emit));
      if (child.link === "rejected") continue;
      if (childHasMore) {
        more = true;
        continue;
      }
      const outcome = child.outcome;
      if (outcome) {
        if (outcome.message) {
          this.#timeline(
            child,
            { type: "error", message: outcome.message },
            emit,
            outcome.timestamp,
          );
        }
        this.#setStatus(child, outcome.status, emit, outcome.timestamp);
        child.outcome = undefined;
      }
      if (child.status !== "running" && (child.drainUntil ?? 0) <= Date.now()) {
        this.#active.delete(child);
      }
    }
    return more;
  }

  #parentStep(step: AgyTranscriptStep, emit: Emit): void {
    switch (step.type) {
      case "PLANNER_RESPONSE": {
        this.#dispatches.clear();
        step.tools?.forEach((tool, i) => {
          if (tool.name === "invoke_subagent") {
            this.#dispatches.set(step.index + i + 1, dispatchMetadata(tool.args));
          }
        });
        break;
      }
      case "GENERIC": {
        // Native results occupy consecutive step indexes in the planner's tool order.
        // This ties parallel creations to their own role without a timing guess.
        const dispatch = this.#dispatches.get(step.index);
        if (!dispatch) return;
        this.#dispatches.delete(step.index);
        if (step.status !== "DONE") return;
        const id = parseAgySubagentCreation(step.content);
        if (id) this.#register(id, dispatch, emit, step.timestamp);
        break;
      }
      case "SYSTEM_MESSAGE": {
        const report = systemMessage(step.content);
        if (report?.sender !== "system") return;
        const failed = report.message.match(
          /^The subagent [^\r\n]* with id "([0-9a-f-]+)" encountered an error and has either stopped or failed to start execution: ([\s\S]*)/i,
        );
        const idle = report.message.match(/^Subagent ([0-9a-f-]+) has gone idle\./i);
        const id = failed?.[1] ?? idle?.[1];
        const child = id && this.#children.get(id);
        if (
          !child ||
          child.link === "rejected" ||
          child.status === "failed" ||
          child.status === "canceled"
        )
          return;
        if (failed || (idle && child.status === "running" && !child.outcome)) {
          child.outcome = {
            status: failed ? "failed" : "completed",
            message: failed?.[2],
            timestamp: step.timestamp,
          };
          child.drainUntil = Date.now() + REPORT_DRAIN_MS;
          this.#active.add(child);
        }
        break;
      }
    }
  }

  #register(id: string, dispatch: Dispatch, emit: Emit, timestamp?: string): void {
    if (!isAgyConversationId(id) || id === this.parentId) return;
    let child = this.#children.get(id);
    if (child?.link === "rejected") return;
    if (child) {
      const role = dispatch.role ?? child.dispatch.role;
      const typeName = dispatch.typeName ?? child.dispatch.typeName;
      const toolCallId = dispatch.toolCallId ?? child.dispatch.toolCallId;
      if (
        role === child.dispatch.role &&
        typeName === child.dispatch.typeName &&
        toolCallId === child.dispatch.toolCallId
      )
        return;
      child.dispatch = { role, typeName, toolCallId };
    } else {
      child = {
        id,
        tail: new AgyTranscriptTail(this.brainDir, id),
        status: "running",
        link: "pending",
        lastIndex: -1,
        dispatch,
        tools: new Map(),
      };
      this.#children.set(id, child);
      this.#active.add(child);
    }
    emit({
      type: "provider_subagent",
      provider: "antigravity",
      event: {
        type: "upsert",
        id,
        title: child.dispatch.typeName ?? "Antigravity subagent",
        description: child.dispatch.role,
        toolCallId: child.dispatch.toolCallId,
        status: child.status,
        timestamp,
      },
    });
  }

  #childStep(child: Child, step: AgyTranscriptStep, emit: Emit): void {
    if (child.link === "rejected" || step.index <= child.lastIndex) return;
    child.lastIndex = step.index;
    if (child.link === "pending") {
      // A child starts with a parent-sent task, possibly after a system reminder.
      // Never display a conversation that starts taking prompts or doing work before that link.
      if (step.type === "SYSTEM_MESSAGE" && systemMessage(step.content)?.sender === this.parentId) {
        child.link = "linked";
      } else if (step.type === "USER_INPUT" || step.type === "PLANNER_RESPONSE") {
        child.link = "rejected";
        this.#active.delete(child);
        emit({
          type: "provider_subagent",
          provider: "antigravity",
          event: { type: "remove", id: child.id },
        });
      }
      return;
    }
    const { index, timestamp } = step;
    if (step.type === "PLANNER_RESPONSE") {
      if (step.model && step.model !== child.model) {
        child.model = step.model;
        emit({
          type: "provider_subagent",
          provider: "antigravity",
          event: { type: "upsert", id: child.id, model: step.model, timestamp },
        });
      }
      if (step.thinking)
        this.#timeline(child, { type: "reasoning", text: step.thinking }, emit, timestamp);
      if (step.content) {
        this.#timeline(
          child,
          { type: "assistant_message", text: step.content, messageId: `agy:${index}` },
          emit,
          timestamp,
        );
      }
      child.tools.clear();
      step.tools?.forEach((tool, i) => {
        const resultIndex = index + i + 1;
        child.tools.set(resultIndex, tool);
        this.#timeline(
          child,
          {
            type: "tool_call",
            callId: `agy:${resultIndex}`,
            name: tool.name,
            status: "running",
            detail: toolDetail(tool),
            error: null,
          },
          emit,
          timestamp,
        );
      });
      if (step.status === "DONE" && !step.tools?.length && step.content?.trim()) {
        if (!child.outcome) this.#setStatus(child, "completed", emit, timestamp);
        child.drainUntil = undefined;
      }
    } else if (step.type === "GENERIC") {
      const tool = child.tools.get(index) ?? { name: "Antigravity tool" };
      child.tools.delete(index);
      const item = {
        type: "tool_call" as const,
        callId: `agy:${index}`,
        name: tool.name,
        detail: toolDetail(tool, step.content),
      };
      if (step.status === "ERROR") {
        this.#timeline(
          child,
          {
            ...item,
            status: "failed",
            error: step.error ?? step.content ?? "Antigravity tool failed",
          },
          emit,
          timestamp,
        );
      } else if (step.status === "DONE" || step.status === "RUNNING") {
        this.#timeline(
          child,
          { ...item, status: step.status === "DONE" ? "completed" : "running", error: null },
          emit,
          timestamp,
        );
      }
    } else if (step.type === "ERROR_MESSAGE") {
      const message = step.error || step.content;
      if (message) this.#timeline(child, { type: "error", message }, emit, timestamp);
    }
  }

  #setStatus(child: Child, status: ProviderSubagentStatus, emit: Emit, timestamp?: string): void {
    if (child.status === status || child.status === "failed" || child.status === "canceled") return;
    if (child.status === "completed" && status !== "failed") return;
    child.status = status;
    emit({
      type: "provider_subagent",
      provider: "antigravity",
      event: { type: "upsert", id: child.id, status, timestamp },
    });
  }

  #timeline(child: Child, item: AgentTimelineItem, emit: Emit, timestamp?: string): void {
    emit({
      type: "provider_subagent",
      provider: "antigravity",
      event: { type: "timeline", id: child.id, item, timestamp },
    });
  }
}
