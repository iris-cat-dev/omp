import { TEAM_SETUP_FEATURE_ID } from "@omp-desktop/protocol/agent-team";
import type { AgentFeature } from "../../agent-sdk-types.js";

export const OMP_WORKFLOW_FEATURE_ID = "workflow_mode";
export const OMP_WORKFLOW_LOCALE_FEATURE_ID = "workflow_locale";
/** The selection before a cold change, used to restore native state before applying it. */
export const OMP_WORKFLOW_RESUME_FROM = "omp_workflow_resume_from";

export type OmpWorkflowSelection = "standard" | "chat" | "plan" | "goal" | "team";

export const OMP_CONTINUATION_BY_LOCALE = {
  ar: "تابع",
  en: "Continue",
  es: "Continúa",
  fr: "Continue",
  ja: "続けて",
  ko: "계속해",
  "pt-BR": "Continue",
  ru: "Продолжай",
  "zh-CN": "继续",
} as const;
export type OmpWorkflowLocale = keyof typeof OMP_CONTINUATION_BY_LOCALE;

export function isOmpWorkflowFeature(id: string): boolean {
  return id === OMP_WORKFLOW_FEATURE_ID || id === OMP_WORKFLOW_LOCALE_FEATURE_ID;
}

export function isOmpWorkflowSelection(value: unknown): value is OmpWorkflowSelection {
  return (
    value === "standard" ||
    value === "chat" ||
    value === "plan" ||
    value === "goal" ||
    value === "team"
  );
}

export function normalizeOmpWorkflowSelection(value: unknown): OmpWorkflowSelection {
  return isOmpWorkflowSelection(value) ? value : "standard";
}

export function parseOmpWorkflowSelection(value: unknown): OmpWorkflowSelection {
  if (!isOmpWorkflowSelection(value)) throw new Error(`Invalid OMP workflow '${String(value)}'`);
  return value;
}

export function isRetiredOmpWorkflow(value: unknown): boolean {
  return value === "enhanced";
}

function hasGoalDraft(values: Record<string, unknown>): boolean {
  return Object.hasOwn(values, "goal_objective") || Object.hasOwn(values, "goal_limits");
}

/** Normalize both sides of a cold workflow change without touching the native journal. */
export function migrateOmpWorkflowValues(values: Record<string, unknown>): Record<string, unknown> {
  const selected = isRetiredOmpWorkflow(values[OMP_WORKFLOW_FEATURE_ID]);
  const resuming = isRetiredOmpWorkflow(values[OMP_WORKFLOW_RESUME_FROM]);
  const clearDraft = values[OMP_WORKFLOW_FEATURE_ID] !== "goal" && hasGoalDraft(values);
  if (!selected && !resuming && !clearDraft && !Object.hasOwn(values, "goal_status")) return values;
  const next = { ...values };
  delete next.goal_status;
  if (clearDraft) {
    delete next.goal_objective;
    delete next.goal_limits;
  }
  if (selected) next[OMP_WORKFLOW_FEATURE_ID] = "standard";
  if (resuming) next[OMP_WORKFLOW_RESUME_FROM] = "standard";
  return next;
}

/** Native imports and forks don't inherit Desktop Team or Goal configuration. */
export function stripOmpDesktopTeamFeatureValues(
  values: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!values) return values;
  const mode = values[OMP_WORKFLOW_FEATURE_ID];
  const previous = values[OMP_WORKFLOW_RESUME_FROM];
  const selected = mode === "team" || mode === "goal";
  const resuming = previous === "team" || previous === "goal";
  if (!selected && !resuming && !Object.hasOwn(values, TEAM_SETUP_FEATURE_ID))
    return migrateOmpWorkflowValues(values);
  const next = { ...values };
  if (selected) next[OMP_WORKFLOW_FEATURE_ID] = "standard";
  if (selected || resuming) delete next[OMP_WORKFLOW_RESUME_FROM];
  delete next[TEAM_SETUP_FEATURE_ID];
  return migrateOmpWorkflowValues(next);
}

export function parseOmpWorkflowLocale(value: unknown): OmpWorkflowLocale {
  if (typeof value !== "string" || !Object.hasOwn(OMP_CONTINUATION_BY_LOCALE, value)) {
    throw new Error(`Invalid OMP workflow locale '${String(value)}'`);
  }
  return value as OmpWorkflowLocale;
}

export function createOmpWorkflowFeature(
  value: unknown,
  nativePlanAvailable: boolean,
  teamAvailable = false,
  goalAvailable = true,
): Extract<AgentFeature, { type: "select" }> {
  return {
    type: "select",
    id: OMP_WORKFLOW_FEATURE_ID,
    label: "Workflow",
    description: "Choose a conversation workflow independently from tool approvals.",
    icon: "Target",
    value:
      (!nativePlanAvailable && value === "plan") || (!goalAvailable && value === "goal")
        ? "standard"
        : normalizeOmpWorkflowSelection(value),
    options: [
      { id: "standard", label: "Standard" },
      { id: "chat", label: "Chat" },
      ...(nativePlanAvailable ? [{ id: "plan", label: "Plan" }] : []),
      ...(goalAvailable ? [{ id: "goal", label: "Goal" }] : []),
      ...(teamAvailable ? [{ id: "team", label: "Team" }] : []),
    ],
  };
}
