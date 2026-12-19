import type { TFunction } from "i18next";
import type { ComposerTrackPillSegment } from "@/composer/tracks";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { deriveSidebarStateBucket, STATUS_BUCKET_ORDER } from "@/utils/sidebar-agent-state";
import type { SubagentRow } from "./select";
import { isFinishedSubagent } from "./archive-finished";
import { providerSubagentLifecycleStatus } from "./provider-store";

function presentationStatus(row: SubagentRow) {
  if (row.kind === "paseo") return row.status;
  return providerSubagentLifecycleStatus(row.status);
}

function rowStatusBucket(row: SubagentRow): SidebarStateBucket {
  return deriveSidebarStateBucket({ status: presentationStatus(row), requiresAttention: false });
}

export function buildSubagentRowPresentationData(t: TFunction, row: SubagentRow) {
  const role =
    row.kind === "provider" ? providerRoleLabel(t, row.provider, row.title?.trim() || null) : null;
  const label = resolveTaskLabel(row.description) ?? role ?? resolveRowLabel(row.title);
  return {
    key: `${row.kind}_subagent_${row.id}`,
    kind: "agent",
    label: label ?? t("common.states.loading"),
    titleState: label ? "ready" : "loading",
    statusBucket: rowStatusBucket(row),
    status: rowStatusLabel(t, row),
    role,
    model: compactModelLabel(t, row),
  } as const;
}

function providerRoleLabel(
  t: TFunction,
  provider: SubagentRow["provider"],
  title: string | null,
): string | null {
  if (provider !== "omp") return title;
  switch (title) {
    case "task":
      return t("subagents.roles.task");
    case "scout":
      return t("subagents.roles.scout");
    case "reviewer":
      return t("subagents.roles.reviewer");
    default:
      return title;
  }
}

function rowStatusLabel(t: TFunction, row: SubagentRow): string {
  if (row.status === "canceled") return t("subagents.status.canceled");
  switch (presentationStatus(row)) {
    case "initializing":
      return t("agentList.status.initializing");
    case "running":
      return t("subagents.status.working");
    case "error":
      return t("subagents.status.failed");
    case "closed":
      return t("agentList.status.closed");
    case "idle":
      return t("subagents.status.completed");
  }
}

const STRICT_OMP_EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "persistent"];

function compactModelLabel(t: TFunction, row: SubagentRow): string {
  const reported = row.model?.trim();
  if (!reported) return t("subagents.modelUnknown");
  const model = reported.slice(reported.lastIndexOf("/") + 1) || reported;
  if (row.provider !== "omp") return model;

  const separator = model.lastIndexOf(":");
  if (separator <= 0) return model;
  const suffix = model.slice(separator + 1);
  // OMP accepts unambiguous prefixes of two or more characters. :max and :auto
  // can be literal model tags; this surface has no catalog to disambiguate them.
  return suffix.length >= 2 && STRICT_OMP_EFFORTS.some((effort) => effort.startsWith(suffix))
    ? model.slice(0, separator)
    : model;
}

const MARKDOWN_HEADING = /^(#{1,6})(?:\s+|$)/;
const ASSIGNMENT_SECTION = /^#{1,6}\s+(Target|Change|Acceptance)(?:\s+#+)?$/i;
const MARKDOWN_STRUCTURE = /^(?:`{3,}|~{3,}|(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$)/;

function resolveTaskLabel(description: string | null): string | null {
  const task = resolveRowLabel(description);
  if (!task) return null;
  // The SDK normally sends a compact title. Only derive a preview for a raw assignment.
  if (!task.includes("\n")) return MARKDOWN_HEADING.test(task) ? null : task;

  // Change names the work. Target often only lists scope, and Acceptance describes checks.
  let changeHeadingDepth = 0;
  let fallback: string | null = null;
  for (const raw of task.split("\n")) {
    const line = raw.trim();
    const heading = MARKDOWN_HEADING.exec(line);
    if (heading) {
      const depth = heading[1]?.length ?? 0;
      const section = ASSIGNMENT_SECTION.exec(line)?.[1]?.toLowerCase();
      if (section === "change") {
        changeHeadingDepth = depth;
      } else if (section || depth <= changeHeadingDepth) {
        changeHeadingDepth = 0;
      }
      continue;
    }
    if (!line || MARKDOWN_STRUCTURE.test(line)) continue;
    const prose = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
    if (changeHeadingDepth) return prose;
    fallback ??= prose;
  }
  return fallback;
}

/** Keep the source's chronological order within each group; only working children move first. */
export function sortWorkingSubagentsFirst(rows: readonly SubagentRow[]): SubagentRow[] {
  return [...rows].sort(
    (left, right) =>
      Number(presentationStatus(right) === "running") -
      Number(presentationStatus(left) === "running"),
  );
}

/** Full provider-owned metadata for the child detail surface, not the capsule. */
export function buildSubagentMetadata(
  t: TFunction,
  model: string | null | undefined,
  subtitle: string | null | undefined,
): string {
  const reportedModel = model?.trim() || null;
  const modelLabel = t("subagents.modelLabel", {
    model: reportedModel ?? t("subagents.modelUnknown"),
  });
  // Remove only exact model segments, never model-like words in provider-owned context.
  const context = subtitle
    ?.split(" · ")
    .map((part) => part.trim())
    .filter((part) => part && part !== reportedModel && part !== modelLabel)
    .join(" · ");
  return context ? `${modelLabel} · ${context}` : modelLabel;
}

/** One state the pill reports, and how many children are in it. */
interface SubagentStatusCount {
  bucket: SidebarStateBucket;
  count: number;
}

/** Everything the pill draws. Built together so no mark can end up next to another one's count. */
export interface SubagentPillPresentation {
  segments: ComposerTrackPillSegment[];
  accessibilityLabel: string;
}

/**
 * What the pill says about a fan-out, and which marks it says it with.
 *
 * A mark and a number sitting together answer the same question, so the pill cannot collapse a
 * mixed fan-out into the most urgent state the way a sidebar project row does: a red dot beside
 * "1 failed" over a child that is still working says the fan-out has stopped. Every state present
 * gets its own mark and its own count, in the order the sidebar's status groups list them.
 */
export function buildSubagentPillPresentation(
  t: TFunction,
  rows: readonly SubagentRow[],
): SubagentPillPresentation {
  const counts = summarizeSubagentStatus(rows);
  if (counts.length === 0) {
    const label = totalLabel(t, rows.length);
    return { segments: [{ bucket: null, text: label }], accessibilityLabel: label };
  }
  const labels = counts.map(({ bucket, count }) => statusLabel(t, bucket, count));
  return {
    segments: counts.map(({ bucket }, index) => ({ bucket, text: labels[index] ?? "" })),
    // Marks separate the segments on screen; a screen reader needs the pause spelled out.
    accessibilityLabel: labels.join(", "),
  };
}

/** Wording comes from the sidebar's status groups — one name per state across the whole app. */
function statusLabel(t: TFunction, bucket: SidebarStateBucket, count: number): string {
  switch (bucket) {
    case "running":
      return t("subagents.pillLabelWorking", { count });
    case "failed":
      return t("subagents.pillLabelFailed", { count });
    case "needs_input":
      return count === 1
        ? t("subagents.pillLabelNeedsInputOne")
        : t("subagents.pillLabelNeedsInputMany", { count });
    case "attention":
      return t("subagents.pillLabelReadyToReview", { count });
    case "done":
      return t("subagents.pillLabelCompleted", { count });
  }
}

/** Nothing is happening, so the pill is back to naming what it opens. */
function totalLabel(t: TFunction, total: number): string {
  return total === 1 ? t("subagents.pillLabelOne") : t("subagents.pillLabelMany", { count: total });
}

function summarizeSubagentStatus(rows: readonly SubagentRow[]): SubagentStatusCount[] {
  const buckets = rows.map(rowStatusBucket);
  return STATUS_BUCKET_ORDER.flatMap((bucket) => {
    const count = buckets.filter((candidate) => candidate === bucket).length;
    return count > 0 ? [{ bucket, count }] : [];
  });
}

export function countFinishedSubagents(rows: readonly SubagentRow[]): number {
  return rows.filter(isFinishedSubagent).length;
}

function resolveRowLabel(title: string | null): string | null {
  if (typeof title !== "string") {
    return null;
  }
  const normalized = title.trim();
  if (!normalized) {
    return null;
  }
  if (normalized.toLowerCase() === "new agent") {
    return null;
  }
  return normalized;
}
