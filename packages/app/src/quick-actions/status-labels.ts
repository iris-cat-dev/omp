import type { TFunction } from "i18next";
import {
  isActiveRunState,
  type ActionRun,
  type RunState,
  type RunSummary,
} from "@omp-desktop/protocol/quick-actions";
import { isDefaultFallbackDiagnosis } from "@/quick-actions/model-resolution";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { resolveProjectLayoutKey } from "@/workspace-tabs/project-scope";

export function openQuickActionsTab(input: {
  serverId: string;
  workspaceId: string;
  runId?: string | null;
}): string | null {
  const workspaceKey = resolveProjectLayoutKey({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });
  if (!workspaceKey) return null;
  const store = useWorkspaceLayoutStore.getState();
  const tabId = store.openTab({
    workspaceKey,
    target: { kind: "quick_actions", workspaceId: input.workspaceId },
    intent: "reveal",
  });
  if (tabId && input.runId) {
    store.setTabState(workspaceKey, tabId, { runId: input.runId });
  }
  return tabId;
}

export function formatQuickActionElapsed(
  startedAt: string,
  endedAt?: string,
  nowMs: number = Date.now(),
): string {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return "0s";
  const endMs = endedAt ? Date.parse(endedAt) : nowMs;
  const diffSec = Math.max(0, Math.floor(((Number.isFinite(endMs) ? endMs : nowMs) - startMs) / 1000));
  if (diffSec < 60) {
    return `${diffSec}s`;
  }
  const minutes = Math.floor(diffSec / 60);
  const seconds = diffSec % 60;
  if (minutes < 60) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${String(remMinutes).padStart(2, "0")}m`;
}

export function formatQuickActionClockElapsed(
  startedAt: string,
  endedAt?: string,
  nowMs: number = Date.now(),
): string {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return "00:00";
  const endMs = endedAt ? Date.parse(endedAt) : nowMs;
  const diffSec = Math.max(0, Math.floor(((Number.isFinite(endMs) ? endMs : nowMs) - startMs) / 1000));
  const minutes = Math.floor(diffSec / 60);
  const seconds = diffSec % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function getQuickActionStatusBucket(
  runs: readonly Pick<RunSummary, "state">[],
): SidebarStateBucket | null {
  if (runs.some((run) => run.state === "waiting_permission")) {
    return "needs_input";
  }
  if (runs.some((run) => isActiveRunState(run.state))) {
    return "running";
  }
  return null;
}

export function getQuickActionRunStatusLabel(
  run: RunSummary | ActionRun,
  t: TFunction,
  options?: { isDefaultDiagnosis?: boolean },
): string {
  const defaultDiagnosis =
    options?.isDefaultDiagnosis ??
    ("definition" in run ? isDefaultFallbackDiagnosis(run.definition) : true);

  switch (run.state) {
    case "running": {
      if (run.totalSteps > 1 && run.currentStep !== undefined) {
        const stepName =
          "steps" in run
            ? (run.steps[run.currentStep - 1]?.name ?? run.activity ?? "")
            : (run.activity ?? "");
        return t("quickActions.panel.status.runningStep", {
          current: run.currentStep,
          total: run.totalSteps,
          step: stepName,
        });
      }
      return t("quickActions.panel.status.running");
    }
    case "ai_running": {
      if (run.mode === "fallback" && run.currentStep !== undefined) {
        return t("quickActions.panel.status.ai_diagnosing", { step: run.currentStep });
      }
      return t("quickActions.panel.status.ai_running");
    }
    case "waiting_permission":
      return t("quickActions.panel.status.waiting_permission");
    case "stopping":
      return t("quickActions.panel.status.stopping");
    case "succeeded":
      return run.mode === "agent"
        ? t("quickActions.panel.status.succeeded_agent")
        : t("quickActions.panel.status.succeeded_script");
    case "failed": {
      if (run.mode === "fallback" && run.aiOutcome === "completed") {
        return defaultDiagnosis
          ? t("quickActions.panel.status.failed_diagnosed")
          : t("quickActions.panel.status.failed_ai_task");
      }
      if (run.aiOutcome === "failed") {
        return t("quickActions.panel.status.failed_ai_failed");
      }
      if (run.aiOutcome === "canceled") {
        return t("quickActions.panel.status.failed_ai_canceled");
      }
      return t("quickActions.panel.status.failed_only");
    }
    case "canceled":
      return t("quickActions.panel.status.canceled");
    case "interrupted":
      return t("quickActions.panel.status.interrupted");
  }
}

export function getQuickActionNotificationText(
  summary: RunSummary,
  t: TFunction,
  options?: { isDefaultDiagnosis?: boolean },
): string {
  const defaultDiagnosis = options?.isDefaultDiagnosis ?? true;
  switch (summary.state) {
    case "succeeded":
      return summary.mode === "agent"
        ? t("quickActions.notifications.succeededAgent", { name: summary.name })
        : t("quickActions.notifications.succeededScript", { name: summary.name });
    case "failed":
      if (summary.mode === "fallback" && summary.aiOutcome === "completed") {
        return defaultDiagnosis
          ? t("quickActions.notifications.failedDiagnosed", { name: summary.name })
          : t("quickActions.notifications.failedAiTask", { name: summary.name });
      }
      return t("quickActions.notifications.failed", { name: summary.name });
    case "canceled":
      return t("quickActions.notifications.canceled", { name: summary.name });
    case "interrupted":
      return t("quickActions.notifications.interrupted", { name: summary.name });
    case "waiting_permission":
      return t("quickActions.notifications.waitingPermission", { name: summary.name });
    default:
      return `${summary.name} — ${getQuickActionRunStatusLabel(summary, t, options)}`;
  }
}

export function getQuickActionRunTone(
  state: RunState,
): "running" | "success" | "error" | "warning" | "muted" {
  switch (state) {
    case "running":
    case "ai_running":
    case "stopping":
      return "running";
    case "waiting_permission":
      return "warning";
    case "succeeded":
      return "success";
    case "failed":
      return "error";
    case "canceled":
    case "interrupted":
      return "muted";
  }
}
