import {
  TeamAgentIdSchema,
  TeamDifficultySchema,
  TeamReviewFocusSchema,
} from "@omp-desktop/protocol/agent-team";
import { z } from "zod";
import type { TeamCycle } from "./store.js";

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}

const fileScope = z
  .string()
  .min(1)
  .max(512)
  .transform((value) => value.replaceAll("\\", "/"))
  .refine(
    (value) =>
      Buffer.byteLength(value, "utf8") <= 512 &&
      !/^[a-z]:/i.test(value) &&
      !value.includes("\0") &&
      value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."),
    "Expected a checkout-relative path with no empty, dot, or parent segments (up to 512 UTF-8 bytes)",
  );

const assignmentFields = {
  key: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  assignment: z
    .string()
    .min(1)
    .max(8192)
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= 8192,
      "Assignment must not exceed 8192 UTF-8 bytes",
    ),
  dependsOn: z.array(TeamAgentIdSchema.toLowerCase()).transform(uniqueSorted),
  files: z.array(fileScope).max(32).transform(uniqueSorted),
  readOnly: z.boolean(),
  role: z.enum(["worker", "reviewer"]).optional(),
  reviewFocus: TeamReviewFocusSchema.optional(),
};

const assignmentSchema = z
  .union([
    z.object({ ...assignmentFields, profileId: z.uuid().toLowerCase().optional() }).strict(),
    z
      .object({
        ...assignmentFields,
        profileId: z.literal("auto"),
        difficulty: TeamDifficultySchema,
      })
      .strict(),
  ])
  .refine(({ readOnly, files }) => !readOnly || files.length === 0, {
    path: ["files"],
    message: "Read-only Workers must declare an empty files list",
  })
  .refine(
    ({ role, reviewFocus, files }) =>
      role === "reviewer"
        ? reviewFocus !== undefined && files.length === 0
        : reviewFocus === undefined,
    { path: ["reviewFocus"], message: "Reviewers need a review focus and no write paths" },
  );

export const teamDispatchSchema = z
  .object({ assignments: z.array(assignmentSchema).min(1).max(8) })
  .strict();
export type TeamAssignment = z.output<typeof assignmentSchema>;

export function isPendingWorker({ phase }: TeamCycle["workers"][number]): boolean {
  return (
    phase === "queued" ||
    phase === "starting" ||
    phase === "running" ||
    phase === "interrupted" ||
    phase === "waiting_children"
  );
}

export function hasUnfinishedWorkers(cycle: TeamCycle): boolean {
  return cycle.workers.some(isPendingWorker);
}

export function needsChildHandoff(worker: TeamCycle["workers"][number]): boolean {
  return (worker.childRevision ?? 0) > (worker.consumedChildRevision ?? 0);
}

function isPathPrefix(prefix: string, value: string): boolean {
  return (
    value.startsWith(prefix) && (value.length === prefix.length || value[prefix.length] === "/")
  );
}

/** A child may only reserve a subset of its parent's declared writes. */
export function fitsParentScope(
  parent: Pick<TeamCycle["workers"][number], "files" | "readOnly">,
  child: { files: string[]; readOnly: boolean },
): boolean {
  if (child.readOnly) return true;
  if (parent.readOnly) return false;
  if (!parent.files.length) return true;
  return (
    child.files.length > 0 &&
    child.files.every((file) => parent.files.some((scope) => isPathPrefix(scope, file)))
  );
}

function writeRangesOverlap(left: string[], right: string[]): boolean {
  // An empty scope for a writer claims the whole checkout.
  return (
    left.length === 0 ||
    right.length === 0 ||
    left.some((a) => right.some((b) => isPathPrefix(a, b) || isPathPrefix(b, a)))
  );
}

export function planWorkerLaunches(
  cycle: TeamCycle,
  maxParallel: number,
): {
  launches: string[];
  waiting: Map<string, string>;
  blocked: Map<string, string>;
} {
  const launches: string[] = [];
  const waiting = new Map<string, string>();
  const blocked = new Map<string, string>();
  const workers = new Map(cycle.workers.map((worker) => [worker.id, worker]));
  const parentsWithPendingChildren = new Set(
    cycle.workers
      .filter(isPendingWorker)
      .flatMap(({ parentWorkerId }) => (parentWorkerId ? [parentWorkerId] : [])),
  );
  const pendingImplementation = cycle.workers.some(
    (worker) => worker.role !== "reviewer" && isPendingWorker(worker),
  );
  const writers: { id: string; scopes: string[] }[] = [];
  let occupied = 0;

  for (const worker of cycle.workers) {
    const executing = worker.phase === "starting" || worker.phase === "running";
    if (executing) occupied += 1;
    if (!worker.readOnly && (executing || worker.phase === "waiting_children"))
      writers.push({ id: worker.id, scopes: worker.files.map((file) => file.toUpperCase()) });
  }

  const unavailable = new Set<string>();
  const dependents = new Map<string, string[]>();
  for (const worker of cycle.workers) {
    if (worker.phase !== "queued") continue;
    if (worker.parentWorkerId) {
      const parent = workers.get(worker.parentWorkerId);
      if (!parent || !isPendingWorker(parent)) unavailable.add(worker.id);
    }
    for (const id of worker.dependsOn) {
      const phase = workers.get(id)?.phase;
      if (phase === "completed") continue;
      if (
        phase === undefined ||
        phase === "failed" ||
        phase === "blocked" ||
        phase === "canceled"
      ) {
        unavailable.add(id);
      }
      const children = dependents.get(id);
      if (children) children.push(worker.id);
      else dependents.set(id, [worker.id]);
    }
  }
  // Set iteration visits newly added IDs: propagate failure before proposing any launch.
  for (const id of unavailable) {
    const children = dependents.get(id);
    if (children) for (const child of children) unavailable.add(child);
  }

  for (const worker of cycle.workers) {
    if (worker.phase !== "queued" && worker.phase !== "waiting_children") continue;
    if (worker.phase === "waiting_children" && parentsWithPendingChildren.has(worker.id)) {
      waiting.set(worker.id, "Waiting for delegated Workers");
      continue;
    }
    if (worker.parentWorkerId) {
      const parent = workers.get(worker.parentWorkerId);
      if (!parent || !isPendingWorker(parent)) {
        blocked.set(worker.id, "Parent Worker has settled");
        continue;
      }
      if (parent.phase !== "waiting_children") {
        waiting.set(worker.id, "Waiting for the parent Worker to hand off");
        continue;
      }
    }
    if (worker.role === "reviewer" && pendingImplementation) {
      waiting.set(worker.id, "Waiting for implementation Workers");
      continue;
    }
    const failed = worker.dependsOn.filter((id) => unavailable.has(id));
    if (failed.length) {
      blocked.set(worker.id, `Dependencies did not complete: ${failed.join(", ")}`);
      continue;
    }
    const pending = worker.dependsOn.filter((id) => workers.get(id)?.phase !== "completed");
    if (pending.length) {
      waiting.set(worker.id, `Waiting for dependencies: ${pending.join(", ")}`);
      continue;
    }
    if (cycle.phase !== "running") {
      waiting.set(worker.id, "Team is not running");
      continue;
    }
    const scopes = worker.readOnly ? null : worker.files.map((file) => file.toUpperCase());
    const conflict =
      scopes &&
      writers.find(
        (writer) =>
          writer.id !== worker.id &&
          writer.id !== worker.parentWorkerId &&
          writeRangesOverlap(scopes, writer.scopes),
      );
    if (conflict) {
      waiting.set(worker.id, `Waiting for overlapping write scope: ${conflict.id}`);
      continue;
    }
    if (occupied >= maxParallel) {
      waiting.set(worker.id, "Waiting for a Worker slot");
      continue;
    }
    occupied += 1;
    launches.push(worker.id);
    if (scopes && worker.phase !== "waiting_children") writers.push({ id: worker.id, scopes });
  }
  return { launches, waiting, blocked };
}
