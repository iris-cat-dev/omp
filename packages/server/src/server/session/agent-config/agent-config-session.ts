import type pino from "pino";
import { v4 as uuidv4 } from "uuid";
import { getErrorMessage, getErrorMessageOr } from "@omp-desktop/protocol/error-utils";
import {
  AgentGoalLimitsSchema,
  type AgentConfigApply,
  type AgentGoalAction,
  type AgentGoalLimits,
  type AgentGoalSnapshot,
} from "@omp-desktop/protocol/messages";
import { TEAM_SETUP_FEATURE_ID } from "@omp-desktop/protocol/agent-team";
import type { ProxyPolicy } from "@omp-desktop/protocol/provider-config";
import type { AgentProviderNotice } from "../../agent/agent-sdk-types.js";
import {
  isOmpWorkflowFeature,
  OMP_WORKFLOW_FEATURE_ID,
  OMP_WORKFLOW_RESUME_FROM,
} from "../../agent/providers/omp/workflow-config.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

/**
 * The agent-config response messages share one payload shape; deriving the type
 * keeps it pinned to the protocol schema instead of restating it.
 */
type AgentActionResponsePayload = Extract<
  SessionOutboundMessage,
  { type: "set_agent_mode_response" }
>["payload"];

export interface AgentConfigSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

/**
 * The per-agent config mutations this subsystem drives. The shell adapts these
 * onto the AgentManager and loads a closed agent with any explicitly selected
 * model before mutation (mode still routes through setAgentModeCommand). Mode
 * and thinking yield a provider notice; model and feature do not.
 */
export interface AgentConfigOperations {
  ensureLoaded(agentId: string, modelId?: string | null): Promise<void>;
  trySetOmpWorkflow(agentId: string, values: Record<string, unknown>): Promise<boolean>;
  setMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null>;
  setModel(agentId: string, modelId: string | null): Promise<void>;
  setProxyPolicy(agentId: string, policy: ProxyPolicy | null): Promise<void>;
  setFeature(agentId: string, featureId: string, value: unknown): Promise<void>;
  setGoalObjective(agentId: string, objective: string, limits?: AgentGoalLimits): Promise<void>;
  controlGoal(agentId: string, action: AgentGoalAction): Promise<AgentGoalSnapshot | null>;
  setThinking(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null>;
}

export interface AgentConfigSessionOptions {
  host: AgentConfigSessionHost;
  operations: AgentConfigOperations;
  logger: pino.Logger;
}

interface ConfigChange {
  agentId: string;
  modelId?: string | null;
  requestId: string;
  logLabel: string;
  logFields: Record<string, unknown>;
  failureText: string;
  tryBeforeLoad?: () => Promise<boolean>;
  run: () => Promise<AgentProviderNotice | null | undefined>;
  emitResponse: (payload: AgentActionResponsePayload) => void;
}

/**
 * A client's per-agent config surface: set mode, model, feature, or thinking
 * option one at a time, or apply all of them together. Each request shares one
 * envelope — log, run the mutation, then emit the accepted response, or on
 * failure emit an activity_log error frame followed by the rejected response.
 * Reaches no state beyond the injected operations and the outbound channel.
 */
export class AgentConfigSession {
  private readonly host: AgentConfigSessionHost;
  private readonly operations: AgentConfigOperations;
  private readonly logger: pino.Logger;

  constructor(options: AgentConfigSessionOptions) {
    this.host = options.host;
    this.operations = options.operations;
    this.logger = options.logger;
  }

  handleSetAgentModeRequest(
    msg: Extract<SessionInboundMessage, { type: "set_agent_mode_request" }>,
  ): Promise<void> {
    const { agentId, modeId, requestId } = msg;
    return this.applyConfigChange({
      agentId,
      requestId,
      logLabel: "set_agent_mode_request",
      logFields: { agentId, modeId, requestId },
      failureText: "Failed to set agent mode",
      run: () => this.operations.setMode(agentId, modeId),
      emitResponse: (payload) => this.host.emit({ type: "set_agent_mode_response", payload }),
    });
  }

  handleSetAgentModelRequest(
    msg: Extract<SessionInboundMessage, { type: "set_agent_model_request" }>,
  ): Promise<void> {
    const { agentId, modelId, requestId } = msg;
    return this.applyConfigChange({
      agentId,
      modelId,
      requestId,
      logLabel: "set_agent_model_request",
      logFields: { agentId, modelId, requestId },
      failureText: "Failed to set agent model",
      run: async () => {
        await this.operations.setModel(agentId, modelId);
        return undefined;
      },
      emitResponse: (payload) => this.host.emit({ type: "set_agent_model_response", payload }),
    });
  }

  handleSetAgentProxyPolicyRequest(
    msg: Extract<SessionInboundMessage, { type: "set_agent_proxy_policy_request" }>,
  ): Promise<void> {
    const { agentId, policy, requestId } = msg;
    return this.applyConfigChange({
      agentId,
      requestId,
      logLabel: "set_agent_proxy_policy_request",
      logFields: { agentId, requestId },
      failureText: "Failed to set agent proxy policy",
      run: async () => {
        await this.operations.setProxyPolicy(agentId, policy);
        return undefined;
      },
      emitResponse: (payload) =>
        this.host.emit({ type: "set_agent_proxy_policy_response", payload }),
    });
  }

  handleSetAgentFeatureRequest(
    msg: Extract<SessionInboundMessage, { type: "set_agent_feature_request" }>,
  ): Promise<void> {
    const { agentId, featureId, value, requestId } = msg;
    return this.applyConfigChange({
      agentId,
      requestId,
      logLabel: "set_agent_feature_request",
      logFields: { agentId, featureId, requestId },
      failureText: "Failed to set agent feature",
      tryBeforeLoad: async () => {
        this.assertWritableFeature(featureId);
        if (featureId === "goal_objective" || featureId === "goal_limits") {
          throw new Error("Save the objective and its limits together through the Goal controls");
        }
        return (
          isOmpWorkflowFeature(featureId) && this.tryApplyWorkflow(agentId, { [featureId]: value })
        );
      },
      run: async () => {
        await this.operations.setFeature(agentId, featureId, value);
        return undefined;
      },
      emitResponse: (payload) => this.host.emit({ type: "set_agent_feature_response", payload }),
    });
  }

  handleSetAgentGoalObjectiveRequest(
    msg: Extract<SessionInboundMessage, { type: "set_agent_goal_objective_request" }>,
  ): Promise<void> {
    const { agentId, objective, limits, requestId } = msg;
    return this.applyConfigChange({
      agentId,
      requestId,
      logLabel: msg.type,
      logFields: { agentId, requestId },
      failureText: "Failed to save agent goal",
      run: async () => {
        await this.operations.setGoalObjective(agentId, objective, limits);
        return undefined;
      },
      emitResponse: (payload) =>
        this.host.emit({ type: "set_agent_goal_objective_response", payload }),
    });
  }

  handleControlAgentGoalRequest(
    msg: Extract<SessionInboundMessage, { type: "control_agent_goal_request" }>,
  ): Promise<void> {
    const { agentId, action, requestId } = msg;
    let goal: AgentGoalSnapshot | null = null;
    return this.applyConfigChange({
      agentId,
      requestId,
      logLabel: msg.type,
      logFields: { agentId, action, requestId },
      failureText: "Failed to control agent goal",
      run: async () => {
        goal = await this.operations.controlGoal(agentId, action);
        if (action === "start" && goal?.status !== "active") {
          throw new Error("The runtime did not confirm an active goal");
        }
        return undefined;
      },
      emitResponse: (payload) =>
        this.host.emit({
          type: "control_agent_goal_response",
          payload: payload.accepted ? { ...payload, goal } : payload,
        }),
    });
  }

  handleSetAgentThinkingRequest(
    msg: Extract<SessionInboundMessage, { type: "set_agent_thinking_request" }>,
  ): Promise<void> {
    const { agentId, thinkingOptionId, requestId } = msg;
    return this.applyConfigChange({
      agentId,
      requestId,
      logLabel: "set_agent_thinking_request",
      logFields: { agentId, thinkingOptionId, requestId },
      failureText: "Failed to set agent thinking option",
      run: () => this.operations.setThinking(agentId, thinkingOptionId),
      emitResponse: (payload) => this.host.emit({ type: "set_agent_thinking_response", payload }),
    });
  }

  handleAgentConfigApplyRequest(
    msg: Extract<SessionInboundMessage, { type: "agent.config.apply.request" }>,
  ): Promise<void> {
    const { agentId, requestId, config } = msg;
    const { featureValues } = config;
    const objective = featureValues?.goal_objective;
    let limits: AgentGoalLimits | undefined;
    const featureIds = Object.keys(featureValues ?? {});
    const onlyWorkflow =
      config.modelId === undefined &&
      config.modeId === undefined &&
      config.thinkingOptionId === undefined &&
      featureIds.length > 0 &&
      featureIds.every(isOmpWorkflowFeature);
    return this.applyConfigChange({
      agentId,
      modelId: config.modelId,
      requestId,
      logLabel: "agent.config.apply.request",
      logFields: { agentId, requestId, featureIds },
      failureText: "Failed to apply agent config",
      tryBeforeLoad: featureValues
        ? async () => {
            if (featureValues.goal_limits !== undefined) {
              limits = AgentGoalLimitsSchema.parse(featureValues.goal_limits);
            }
            if (objective !== undefined || limits !== undefined) {
              if (
                featureValues.workflow_mode !== undefined &&
                featureValues.workflow_mode !== "goal"
              ) {
                throw new Error("Select the Goal workflow before saving an objective");
              }
              if (typeof objective !== "string" || !objective.trim()) {
                throw new Error("A non-empty goal objective is required");
              }
            }
            for (const featureId of featureIds) this.assertWritableFeature(featureId);
            return onlyWorkflow && this.tryApplyWorkflow(agentId, featureValues);
          }
        : undefined,
      run: async () => {
        const notice = await this.applyBundle(agentId, config);
        if (typeof objective === "string") {
          await this.operations.setGoalObjective(agentId, objective.trim(), limits);
        }
        return notice;
      },
      emitResponse: (payload) => this.host.emit({ type: "agent.config.apply.response", payload }),
    });
  }

  private assertWritableFeature(featureId: string): void {
    if (featureId === "goal_status") {
      throw new Error("Goal status is managed by the runtime");
    }
    if (featureId === TEAM_SETUP_FEATURE_ID) {
      throw new Error("Team configuration must be changed through the Team setup operation");
    }
    if (featureId === OMP_WORKFLOW_RESUME_FROM) {
      throw new Error("The OMP workflow restore marker is managed by the daemon");
    }
  }

  private async tryApplyWorkflow(
    agentId: string,
    values: Record<string, unknown>,
  ): Promise<boolean> {
    const applied = await this.operations.trySetOmpWorkflow(agentId, values);
    if (!applied && values[OMP_WORKFLOW_FEATURE_ID] === "team") {
      throw new Error("The Team workflow is not available for this conversation");
    }
    return applied;
  }

  /**
   * Model first, because a thinking option only means anything against the model
   * that offers it; features last so they settle on top of the rest. An omitted
   * field is left alone. The first notice produced is the one the client sees —
   * later steps still run, so a notice never truncates the bundle.
   *
   * This is not a transaction. A step that rejects aborts the rest, and steps
   * that already applied stay applied — provider setters validate against the
   * agent's live model, so a bundle that omits `modelId` can have its mode land
   * and its feature rejected. Nothing is hidden by that: every AgentManager
   * setter emits agent state before returning, so what applied is already
   * streamed to the client alongside the rejected response and the error frame.
   *
   * Rolling back would re-invoke the setters that just failed, most often
   * against a session that is already gone. Pre-flight validation would restate
   * each provider's model-dependent checks somewhere they would drift from the
   * setters that own them. What sending the bundle in one request does remove is
   * the multi-round-trip failure class: interruption between hops, and
   * interleaving with another client's mutation.
   */
  private async applyBundle(
    agentId: string,
    config: AgentConfigApply,
  ): Promise<AgentProviderNotice | null> {
    let notice: AgentProviderNotice | null = null;

    if (config.modelId !== undefined) {
      await this.operations.setModel(agentId, config.modelId);
    }
    if (config.modeId !== undefined) {
      // Await first, assign second: `notice ??= await ...` would skip the call
      // entirely once an earlier step produced a notice.
      const modeNotice = await this.operations.setMode(agentId, config.modeId);
      notice ??= modeNotice;
    }
    if (config.thinkingOptionId !== undefined) {
      const thinkingNotice = await this.operations.setThinking(agentId, config.thinkingOptionId);
      notice ??= thinkingNotice;
    }
    for (const [featureId, value] of Object.entries(config.featureValues ?? {})) {
      if (featureId === "goal_objective" || featureId === "goal_limits") continue;
      if (
        isOmpWorkflowFeature(featureId) &&
        (await this.tryApplyWorkflow(agentId, { [featureId]: value }))
      ) {
        continue;
      }
      await this.operations.setFeature(agentId, featureId, value);
    }

    return notice;
  }

  private async applyConfigChange(change: ConfigChange): Promise<void> {
    const { agentId, requestId, logLabel, logFields, failureText, run, emitResponse } = change;
    this.logger.info(logFields, `session: ${logLabel}`);

    try {
      let notice: AgentProviderNotice | null | undefined;
      if (!change.tryBeforeLoad || !(await change.tryBeforeLoad())) {
        await this.operations.ensureLoaded(agentId, change.modelId);
        notice = await run();
      }
      this.logger.info(logFields, `session: ${logLabel} success`);
      emitResponse({ requestId, agentId, accepted: true, error: null, notice });
    } catch (error) {
      this.logger.error({ err: error, ...logFields }, `session: ${logLabel} error`);
      this.host.emit({
        type: "activity_log",
        payload: {
          id: uuidv4(),
          timestamp: new Date(),
          type: "error",
          content: `${failureText}: ${getErrorMessage(error)}`,
        },
      });
      emitResponse({
        requestId,
        agentId,
        accepted: false,
        error: getErrorMessageOr(error, failureText),
      });
    }
  }
}
