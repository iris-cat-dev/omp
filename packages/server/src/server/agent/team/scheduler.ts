import { TeamAgentIdSchema, TeamDifficultySchema } from "@omp-desktop/protocol/agent-team";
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
};

const assignmentSchema = z
  .union([
    z.object({ ...assignmentFields, profileId: z.uuid().toLowerCase() }).strict(),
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
  });

export const teamDispatchSchema = z
  .object({ assignments: z.array(assignmentSchema).min(1).max(8) })
  .strict();
export type TeamAssignment = z.output<typeof assignmentSchema>;

export function hasUnfinishedWorkers(cycle: TeamCycle): boolean {
  return cycle.workers.some(
    ({ phase }) =>
      phase === "queued" || phase === "starting" || phase === "running" || phase === "interrupted",
  );
}

function isPathPrefix(prefix: string, value: string): boolean {
  return (
    value.startsWith(prefix) && (value.length === prefix.length || value[prefix.length] === "/")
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
  const phases = new Map<string, TeamCycle["workers"][number]["phase"]>();
  const writers: { id: string; scopes: string[] }[] = [];
  let occupied = 0;

  for (const worker of cycle.workers) {
    phases.set(worker.id, worker.phase);
    if (worker.phase === "starting" || worker.phase === "running") {
      occupied += 1;
      if (!worker.readOnly)
        writers.push({ id: worker.id, scopes: worker.files.map((file) => file.toUpperCase()) });
    }
  }

  const unavailable = new Set<string>();
  const dependents = new Map<string, string[]>();
  for (const worker of cycle.workers) {
    if (worker.phase !== "queued") continue;
    for (const id of worker.dependsOn) {
      const phase = phases.get(id);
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
    if (worker.phase !== "queued") continue;
    const failed = worker.dependsOn.filter((id) => unavailable.has(id));
    if (failed.length) {
      blocked.set(worker.id, `Dependencies did not complete: ${failed.join(", ")}`);
      continue;
    }
    const pending = worker.dependsOn.filter((id) => phases.get(id) !== "completed");
    if (pending.length) {
      waiting.set(worker.id, `Waiting for dependencies: ${pending.join(", ")}`);
      continue;
    }
    if (cycle.phase !== "running") {
      waiting.set(worker.id, "Team is not running");
      continue;
    }
    const scopes = worker.readOnly ? null : worker.files.map((file) => file.toUpperCase());
    const conflict = scopes && writers.find((writer) => writeRangesOverlap(scopes, writer.scopes));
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
    if (scopes) writers.push({ id: worker.id, scopes });
  }
  return { launches, waiting, blocked };
}
