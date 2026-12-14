import type { WorkspaceRecoveryState as AuthoritativeWorkspaceRecoveryState } from "@omp-desktop/protocol/messages";

type AuthoritativeRecoverableWorkspace = Extract<
  AuthoritativeWorkspaceRecoveryState,
  { kind: "recoverable" }
>;

export type SupportedWorkspaceRecoveryAction = "unarchive" | "restore";

type SupportedRecoverableWorkspace = Omit<AuthoritativeRecoverableWorkspace, "action"> & {
  action: SupportedWorkspaceRecoveryAction;
};

export type WorkspaceRecoveryAttempt =
  | {
      stage: "workspace";
      recovery: SupportedRecoverableWorkspace;
      agentId: string | null;
      error: string | null;
    }
  | { stage: "agent"; agentId: string; error: string | null };

export type WorkspaceRecoveryModel =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "needsHostUpgrade" }
  | {
      kind: "recoverable";
      recovery: SupportedRecoverableWorkspace;
      phase: "ready" | "restoring" | "failed";
      error: string | null;
    }
  | { kind: "agentRecovery"; error: string | null }
  | { kind: "unsupportedAction"; action: string }
  | {
      kind: "unavailable";
      recovery: Extract<AuthoritativeWorkspaceRecoveryState, { kind: "unavailable" }>;
    }
  | { kind: "inspectionFailed"; error: string };

export interface WorkspaceRecoveryController {
  state: WorkspaceRecoveryModel;
  restore: () => void;
  retryInspection: () => void;
}

export function resolveWorkspaceRecoveryModel(input: {
  enabled: boolean;
  connected: boolean;
  hasClient: boolean;
  hasServerInfo: boolean;
  supportsRecovery: boolean;
  inspection: {
    pending: boolean;
    error: string | null;
    data: AuthoritativeWorkspaceRecoveryState | undefined;
  };
  attempt: WorkspaceRecoveryAttempt | null;
}): WorkspaceRecoveryModel {
  if (input.attempt?.stage === "agent") {
    return { kind: "agentRecovery", error: input.attempt.error };
  }
  if (input.attempt?.stage === "workspace" && (input.attempt.error === null || input.enabled)) {
    return {
      kind: "recoverable",
      recovery: input.attempt.recovery,
      phase: input.attempt.error === null ? "restoring" : "failed",
      error: input.attempt.error,
    };
  }
  if (!input.enabled || !input.connected || !input.hasClient) {
    return { kind: "idle" };
  }
  if (!input.hasServerInfo) {
    return { kind: "checking" };
  }
  if (!input.supportsRecovery) {
    return { kind: "needsHostUpgrade" };
  }
  if (input.inspection.pending) {
    return { kind: "checking" };
  }
  if (input.inspection.error) {
    return { kind: "inspectionFailed", error: input.inspection.error };
  }
  const recovery = input.inspection.data;
  if (!recovery) return { kind: "checking" };
  if (recovery.kind === "unavailable") {
    return { kind: "unavailable", recovery };
  }
  const { action } = recovery;
  if (action !== "restore" && action !== "unarchive") {
    return { kind: "unsupportedAction", action };
  }
  return { kind: "recoverable", recovery: { ...recovery, action }, phase: "ready", error: null };
}
