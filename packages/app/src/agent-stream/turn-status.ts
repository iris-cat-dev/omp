import { z } from "zod";
import type { TurnPresentation } from "@/timeline/turn-liveness";
import { isAgentToolCallItem, isUnreconciledLocalUserMessage, type StreamItem } from "@/types/stream";

// OMP's wait progress frames identify the jobs actually being awaited. An
// empty wait can also be for an agent reply or service, not necessarily a build.
const WaitProgressSchema = z.object({
  details: z.object({
    op: z.literal("wait"),
    jobs: z.array(z.object({ type: z.string(), status: z.string(), label: z.string() })),
  }),
});

function isBuildCommand(command: string): boolean {
  return (
    /^(?:npm run|(?:pnpm|yarn|bun)(?: run)?) (?:build|package|dist)(?=[:\s]|$)/.test(command) ||
    /^(?:cargo build|go build|dotnet build|cmake --build|xcodebuild|electron-builder)(?=\s|$)/.test(
      command,
    )
  );
}

export function resolveTurnStatus(
  turn: TurnPresentation,
  items: readonly StreamItem[],
  agentFailed: boolean,
) {
  if (!turn.isActive) {
    const latest = items.at(-1);
    if (latest?.kind === "user_message" && isUnreconciledLocalUserMessage(latest)) return null;
    if (turn.terminal?.turnId && latest?.turnId && latest.turnId !== turn.terminal.turnId) {
      return null;
    }
    return turn.terminal?.outcome ?? (agentFailed ? "failed" : null);
  }
  if (turn.isCancelling) return "cancelling";

  // A missed tool end must not keep a previous wait alive after work resumes.
  // Inspect the raw stream, before tool grouping or the user's display filters.
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "activity_log" || item.kind === "system_notice") continue;
    if (
      !isAgentToolCallItem(item) ||
      !turn.turnId ||
      turn.turnId !== item.turnId ||
      item.payload.data.name !== "wait" ||
      item.payload.data.status !== "running"
    ) {
      break;
    }
    const { detail } = item.payload.data;
    if (detail.type === "unknown" && detail.output) {
      const progress = WaitProgressSchema.safeParse(detail.output);
      if (
        progress.success &&
        progress.data.details.jobs.some(
          (job) =>
            job.status === "running" && job.type === "bash" && isBuildCommand(job.label.trim()),
        )
      ) {
        return "waitingBuild";
      }
    }
    return "waitingTask";
  }
  return "executing";
}
