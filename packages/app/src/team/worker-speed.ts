import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { TeamProfile, TeamSetup, TeamWorkerSpeed } from "@omp-desktop/protocol/agent-team";

export function supportsWorkerSpeed(client: DaemonClient | null | undefined) {
  return client?.getLastServerInfoMessage?.()?.features?.ompTeamWorkerSpeed === true;
}

// Undefined means the catalog is unresolved; [] means known incompatible.
export type WorkerSpeedOptions = (worker: TeamProfile) => readonly TeamWorkerSpeed[] | undefined;

export function compatibleWorkerSpeeds(setup: TeamSetup, options?: WorkerSpeedOptions): TeamSetup {
  let workers: TeamProfile[] | undefined;
  for (const [index, worker] of setup.workers.entries()) {
    if (!worker.speed) continue;
    const allowed = options ? options(worker) : [];
    if (allowed === undefined || allowed.includes(worker.speed)) continue;
    workers ??= setup.workers.slice();
    const cleared = { ...worker };
    delete cleared.speed;
    workers[index] = cleared;
  }
  return workers ? { ...setup, workers } : setup;
}
