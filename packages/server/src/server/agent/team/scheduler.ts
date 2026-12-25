import {
  TeamAgentIdSchema,
  TeamDifficultySchema,
  TeamReviewFocusSchema,
  TeamWorkerSpeedSchema,
  type TeamDifficulty,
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
    'Expected a checkout-relative path such as "src/index.ts" (up to 512 UTF-8 bytes), with no absolute prefix or empty, dot, or parent segments',
  );

const workerAssignmentFields = {
  key: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("A unique assignment key. Reuse it only to retry the same request."),
  name: z.string().trim().min(1).max(120).describe("Short display name for the Worker."),
  assignment: z
    .string()
    .min(1)
    .max(8192)
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= 8192,
      "Assignment must not exceed 8192 UTF-8 bytes",
    )
    .describe("The task and expected deliverable for the Worker."),
  dependsOn: z
    .array(TeamAgentIdSchema.toLowerCase())
    .transform(uniqueSorted)
    .describe("Worker IDs already returned for this Team cycle. Pass [] for no dependencies."),
  files: z
    .array(fileScope)
    .max(32)
    .transform(uniqueSorted)
    .describe(
      'Write scopes relative to the workspace checkout, e.g. "src/index.ts" or "src/components". No absolute paths, drive letters, leading / or ./, trailing /, empty segments, or .. segments. Use [] for read-only Workers and Reviewers; for a writer, [] reserves the whole checkout.',
    ),
  readOnly: z
    .boolean()
    .describe("True for work that does not write files. Read-only assignments must use files: []."),
};

const leadAssignmentFields = {
  ...workerAssignmentFields,
  speed: TeamWorkerSpeedSchema.nullable()
    .transform((speed) => speed ?? undefined)
    .optional()
    .describe(
      "Override speed for this Worker only. Omit or pass null for its profile default, otherwise keep native behavior. Faster tiers may cost more.",
    ),
  role: z
    .enum(["worker", "reviewer"])
    .nullable()
    .transform((role) => role ?? undefined)
    .optional()
    .describe(
      'Omit or pass null for a Worker. Set "reviewer" only for independent review, with reviewFocus and files: []. A dedicated Reviewer configuration also permits omitting profileId or passing null.',
    ),
  reviewFocus: z
    .string()
    .trim()
    .nullable()
    .transform((reviewFocus) => reviewFocus ?? undefined)
    .optional()
    .describe(
      'Required and distinct for role "reviewer" (1–80 characters after trimming). Omit or pass null for Workers.',
    ),
};

const profileUuid = z.regexes.uuid();
const routingFields = {
  profileId: z
    .string()
    .refine(
      (id) => id === "auto" || profileUuid.test(id),
      'Use a Worker profile UUID from team_list or "auto" for score routing',
    )
    .toLowerCase()
    .nullable()
    .transform((id) => id ?? undefined)
    .optional()
    .describe(
      'Use a real Worker profile UUID from team_list {}. Omit or pass null only when a default is permitted, such as a single configured Worker profile. Use "auto" only when modelRouting is "score".',
    ),
  difficulty: TeamDifficultySchema.nullable()
    .transform((value) => value ?? undefined)
    .optional()
    .describe(
      'Required with profileId "auto": routine for mechanical changes or research, standard for ordinary multistep work, complex for uncertain design or diagnosis. Otherwise omit or pass null.',
    ),
};

function validateAssignmentRouting(
  { profileId, difficulty }: { profileId?: string; difficulty?: TeamDifficulty },
  ctx: z.RefinementCtx,
): void {
  if (profileId === "auto" && difficulty === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["difficulty"],
      message: 'Difficulty is required with profileId "auto"',
    });
  } else if (profileId !== "auto" && difficulty !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["difficulty"],
      message: 'Difficulty is only allowed with profileId "auto"',
    });
  }
}

const readOnlyFilesIssue = {
  path: ["files"],
  message: "Read-only Workers must declare an empty files list",
};

const assignmentSchema = z
  .strictObject({ ...leadAssignmentFields, ...routingFields })
  .superRefine(validateAssignmentRouting)
  .superRefine(({ role, reviewFocus, files, readOnly }, ctx) => {
    if (role === "reviewer") {
      if (!reviewFocus) {
        ctx.addIssue({
          code: "custom",
          path: ["reviewFocus"],
          message: "Reviewers require a reviewFocus",
        });
      } else {
        const focus = TeamReviewFocusSchema.safeParse(reviewFocus);
        if (!focus.success) {
          for (const issue of focus.error.issues) {
            ctx.addIssue({ ...issue, path: ["reviewFocus"] });
          }
        }
      }
      if (files.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["files"],
          message: "Reviewers must declare an empty files list",
        });
      }
      return;
    }
    if (reviewFocus !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["reviewFocus"],
        message: "Only reviewers may set reviewFocus; omit reviewFocus for workers",
      });
    }
    if (readOnly && files.length > 0) ctx.addIssue({ code: "custom", ...readOnlyFilesIssue });
  });

const workerAssignmentSchema = z
  .strictObject({ ...workerAssignmentFields, ...routingFields })
  .superRefine(validateAssignmentRouting)
  .refine(({ readOnly, files }) => !readOnly || files.length === 0, readOnlyFilesIssue);

export const teamDispatchSchema = z.strictObject({
  assignments: z
    .array(assignmentSchema)
    .min(1)
    .max(8)
    .describe("Send one object per assignment, not a string."),
});
export const teamWorkerDispatchSchema = z.strictObject({
  assignments: z
    .array(workerAssignmentSchema)
    .min(1)
    .max(8)
    .describe("Send one object per assignment, not a string."),
});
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

export function planWorkerLaunches(cycle: TeamCycle): {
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

  for (const worker of cycle.workers) {
    const executing = worker.phase === "starting" || worker.phase === "running";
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
    launches.push(worker.id);
    if (scopes && worker.phase !== "waiting_children") writers.push({ id: worker.id, scopes });
  }
  return { launches, waiting, blocked };
}
