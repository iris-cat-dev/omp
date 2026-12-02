import type { TeamReviewGateView } from "@omp-desktop/protocol/agent-team";
import { isPendingWorker } from "./scheduler.js";
import type { TeamCycle } from "./store.js";

const REQUIRED_FOCI = 2;

/** Reviewers never advance the delivery revision; any new implementation assignment does. */
export function reviewGateStatus(cycle: TeamCycle): TeamReviewGateView | null {
  if (!cycle.reviewGate) return null;
  const foci = new Set<string>();
  let reviewing = false;
  let blocked = false;
  const revision = cycle.writeRevision ?? 0;
  for (const worker of cycle.workers) {
    if (worker.role !== "reviewer") continue;
    reviewing ||= isPendingWorker(worker);
    if (worker.reviewRevision !== revision || !worker.reviewReport) continue;
    if (worker.reviewReport.verdict === "block") blocked = true;
    if (
      worker.reviewReport.verdict === "pass" &&
      worker.phase === "completed" &&
      worker.reviewFocus
    ) {
      foci.add(worker.reviewFocus.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " "));
    }
  }
  const passed = foci.size;
  return {
    required: REQUIRED_FOCI,
    passed,
    state: blocked
      ? "blocked"
      : passed >= REQUIRED_FOCI
        ? "passed"
        : reviewing
          ? "reviewing"
          : "waiting",
  };
}
