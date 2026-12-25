import { posix, win32 } from "node:path";
import { z } from "zod";

import type { ToolFileChange } from "@omp-desktop/protocol/agent-types";
import type { ToolCallDetail } from "../../agent-sdk-types.js";
import { projectShellExecution, type ShellToolStatus } from "./shell-execution.js";

interface BashToolInput {
  command: string;
  cwd?: string;
  timeout?: number;
}

interface ReadToolInput {
  path: string;
  offset?: number;
  limit?: number;
}

interface EditToolInput {
  path: string;
  edits: Array<{
    oldText: string;
    newText: string;
  }>;
}

interface WriteToolInput {
  path: string;
  content: string;
}

interface FindToolInput {
  pattern: string;
  path?: string;
  limit?: number;
}

interface GrepToolInput {
  pattern: string;
  path?: string;
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  context?: number;
  limit?: number;
}

interface LsToolInput {
  path?: string;
  limit?: number;
}

interface OmpToolResultObject {
  output?: string;
  stdout?: string;
  text?: string;
  content?: OmpToolResultContent[];
  exitCode?: number;
  code?: number;
  details?: OmpToolResultDetails;
  isError?: boolean;
}

interface OmpToolResultDetails extends Record<string, unknown> {
  diff?: string;
  mode?: string;
  xdev?: unknown;
  trace?: unknown;
  cancelled?: unknown;
  timedOut?: unknown;
  exitCode?: unknown;
}

interface OmpToolResultTextContent {
  type: "text";
  text: string;
}

interface OmpToolResultUnknownContent {
  type: string;
}

type OmpToolResultContent = OmpToolResultTextContent | OmpToolResultUnknownContent;
export type OmpToolResult = string | OmpToolResultObject | null;

interface OmpBashToolCall {
  kind: "bash";
  toolName: "bash";
  args: BashToolInput;
}

interface OmpReadToolCall {
  kind: "read";
  toolName: "read";
  args: ReadToolInput;
}

interface OmpEditToolCall {
  kind: "edit";
  toolName: "edit";
  args: EditToolInput;
}

interface OmpWriteToolCall {
  kind: "write";
  toolName: "write";
  args: WriteToolInput;
}

interface OmpFindToolCall {
  kind: "find";
  toolName: "find";
  args: FindToolInput;
}

interface OmpGrepToolCall {
  kind: "grep";
  toolName: "grep";
  args: GrepToolInput;
}

interface OmpLsToolCall {
  kind: "ls";
  toolName: "ls";
  args: LsToolInput;
}

interface OmpUnknownToolCall {
  kind: "unknown";
  toolName: string;
  args: unknown;
}

export type OmpTrackedToolCall = (
  | OmpBashToolCall
  | OmpReadToolCall
  | OmpEditToolCall
  | OmpWriteToolCall
  | OmpFindToolCall
  | OmpGrepToolCall
  | OmpLsToolCall
  | OmpUnknownToolCall
) & { intent?: string };

interface ToolCallOutputSummary {
  output?: string;
  exitCode?: number | null;
}

const OmpToolResultTextContentSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

const OmpToolResultUnknownContentSchema = z
  .object({
    type: z.string(),
  })
  .passthrough();

const OmpToolResultContentSchema = z.union([
  OmpToolResultTextContentSchema,
  OmpToolResultUnknownContentSchema,
]);

const OmpToolResultDetailsSchema = z
  .object({
    diff: z.string().optional(),
  })
  .passthrough();

const OmpEditFileResultSchema = z.object({
  path: z.string().min(1),
  op: z.enum(["create", "update", "delete"]).optional(),
  sourcePath: z.string().min(1).optional(),
  oldText: z.string().optional(),
  newText: z.string().optional(),
  snapshotsPruned: z.boolean().optional(),
  isError: z.boolean().optional(),
});

const XdevExecuteDetailsSchema = z.object({
  tool: z.string().trim().min(1),
  mode: z.literal("execute"),
  args: z.unknown().optional(),
  inner: z.unknown().optional(),
});

const OmpToolResultObjectSchema = z
  .object({
    output: z.string().optional(),
    stdout: z.string().optional(),
    text: z.string().optional(),
    content: z.array(OmpToolResultContentSchema).optional(),
    exitCode: z.number().optional(),
    code: z.number().optional(),
    isError: z.boolean().optional(),
    details: OmpToolResultDetailsSchema.optional(),
  })
  .passthrough();

const OmpToolResultSchema = z.union([z.string(), OmpToolResultObjectSchema, z.null()]);

const BashToolInputSchema: z.ZodType<BashToolInput> = z.object({
  command: z.string(),
  cwd: z
    .string()
    .nullish()
    .transform((cwd) => cwd ?? undefined),
  timeout: z
    .number()
    .nullish()
    .transform((timeout) => timeout ?? undefined),
});

const ReadToolInputSchema: z.ZodType<ReadToolInput> = z.object({
  path: z.string(),
  offset: z.number().optional(),
  limit: z.number().optional(),
});

const EditToolInputSchema: z.ZodType<EditToolInput> = z.object({
  path: z.string(),
  edits: z.array(
    z.object({
      oldText: z.string(),
      newText: z.string(),
    }),
  ),
});

const LegacyEditToolInputSchema = z.object({
  path: z.string(),
  old_string: z.string().optional(),
  oldString: z.string().optional(),
  new_string: z.string().optional(),
  newString: z.string().optional(),
});

const WriteToolInputSchema: z.ZodType<WriteToolInput> = z.object({
  path: z.string(),
  content: z.string(),
});

const FindToolInputSchema: z.ZodType<FindToolInput> = z.object({
  pattern: z.string(),
  path: z.string().optional(),
  limit: z.number().optional(),
});

const GrepToolInputSchema: z.ZodType<GrepToolInput> = z.object({
  pattern: z.string(),
  path: z.string().optional(),
  glob: z.string().optional(),
  ignoreCase: z.boolean().optional(),
  literal: z.boolean().optional(),
  context: z.number().optional(),
  limit: z.number().optional(),
});

const LsToolInputSchema: z.ZodType<LsToolInput> = z.object({
  path: z.string().optional(),
  limit: z.number().optional(),
});

export function parseToolResult(rawResult: unknown): OmpToolResult {
  const parsed = OmpToolResultSchema.safeParse(rawResult);
  if (parsed.success) {
    return parsed.data;
  }
  return null;
}

export function extractTextFromToolResult(result: OmpToolResult): string | undefined {
  if (typeof result === "string") {
    return result;
  }
  if (!result) {
    return undefined;
  }

  const directText = result.output ?? result.stdout ?? result.text;
  if (directText) {
    return directText;
  }
  if (!result.content) {
    return undefined;
  }

  const textParts: string[] = [];
  for (const block of result.content) {
    if (block.type === "text" && "text" in block) {
      textParts.push(block.text);
    }
  }

  return textParts.length > 0 ? textParts.join("\n") : undefined;
}

export function normalizeOmpToolIntent(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return (
    value
      .trim()
      .replace(/[.。…]+$/u, "")
      .trim() || undefined
  );
}

export function parseToolArgs(
  toolName: string,
  rawArgs: unknown,
  rawIntent?: unknown,
): OmpTrackedToolCall {
  const intent =
    normalizeOmpToolIntent(rawIntent) ??
    normalizeOmpToolIntent(
      rawArgs !== null && typeof rawArgs === "object" && "i" in rawArgs ? rawArgs.i : undefined,
    );
  const toolCall = parseBusinessToolArgs(toolName, rawArgs);
  return intent ? { ...toolCall, intent } : toolCall;
}

function parseBusinessToolArgs(toolName: string, rawArgs: unknown): OmpTrackedToolCall {
  if (toolName === "edit") {
    return parseEditToolArgs(rawArgs);
  }
  if (Object.hasOwn(SIMPLE_TOOL_SCHEMAS, toolName)) {
    const schema = SIMPLE_TOOL_SCHEMAS[toolName as SimpleToolKind];
    const parsed = schema.safeParse(rawArgs);
    if (parsed.success) {
      return {
        kind: toolName as SimpleToolKind,
        toolName,
        args: parsed.data,
      } as OmpTrackedToolCall;
    }
  }
  return { kind: "unknown", toolName, args: rawArgs ?? null };
}

export function resolveToolCallName(toolCall: OmpTrackedToolCall, result?: OmpToolResult): string {
  return resolveXdevToolCall(toolCall, result)?.toolCall.toolName ?? toolCall.toolName;
}

/** Resolve both streamed device args and validated result metadata through the same dispatch. */
export function resolveXdevToolCall(
  toolCall: OmpTrackedToolCall,
  result?: OmpToolResult,
): { toolCall: OmpTrackedToolCall; result: OmpToolResult } | null {
  if (toolCall.toolName !== "write") {
    return null;
  }
  const xdev = XdevExecuteDetailsSchema.safeParse(
    result && typeof result !== "string" ? result.details?.xdev : undefined,
  );
  if (xdev.success) {
    return {
      toolCall: parseToolArgs(
        xdev.data.tool,
        xdev.data.args ?? parseDeviceInput(toolCall.args)?.args,
      ),
      result:
        result && typeof result !== "string"
          ? parseToolResult({ ...result, details: xdev.data.inner })
          : (result ?? null),
    };
  }
  // Help responses are not executions, even when the original path names a tool.
  if (result && typeof result !== "string" && result.details?.xdev !== undefined) {
    return null;
  }
  const device = parseDeviceInput(toolCall.args);
  return device
    ? { toolCall: parseToolArgs(device.tool, device.args), result: result ?? null }
    : null;
}

function parseDeviceInput(rawArgs: unknown): { tool: string; args: unknown } | null {
  if (!rawArgs || typeof rawArgs !== "object" || !("path" in rawArgs)) {
    return null;
  }
  const { path, content } = rawArgs as WriteToolInput;
  const tool = typeof path === "string" ? /^xd:\/\/([^/?#\s]+)\/?$/.exec(path)?.[1] : undefined;
  if (!tool || typeof content !== "string" || /^\s*(\?|help)?\s*$/i.test(content)) {
    return null;
  }
  try {
    return { tool, args: JSON.parse(content) };
  } catch {
    // A streamed JSON payload can be incomplete; still identify its operation.
    return { tool, args: null };
  }
}

function mapBashToolDetail(
  toolCall: OmpTrackedToolCall,
  result: OmpToolResult,
  status?: ShellToolStatus,
): ToolCallDetail | undefined {
  const summary = resolveToolCallOutput(result);
  const details = result && typeof result !== "string" ? result.details : undefined;
  let termination: "canceled" | "timed_out" | undefined;
  if (details?.cancelled === true) termination = "canceled";
  else if (details?.timedOut === true) termination = "timed_out";
  const execution = projectShellExecution(details?.trace, summary.output, status, termination);
  let command: string | undefined;
  let cwd = resultPath(details?.cwd);
  if (toolCall.kind === "bash") {
    command = toolCall.args.command;
    cwd ??= toolCall.args.cwd;
  } else if (execution) {
    const trace = details?.trace;
    if (
      trace &&
      typeof trace === "object" &&
      "script" in trace &&
      typeof trace.script === "string"
    ) {
      command = trace.script;
    }
  }
  if (command === undefined) return undefined;
  return {
    type: "shell",
    command,
    ...(cwd ? { cwd } : {}),
    output: summary.output,
    exitCode: summary.exitCode,
    ...(execution ? { execution } : {}),
  };
}

export function mapToolDetail(
  toolCall: OmpTrackedToolCall,
  result?: OmpToolResult,
  status?: ShellToolStatus,
): ToolCallDetail {
  const parsedResult = result ?? null;
  if (toolCall.toolName === "bash") {
    const detail = mapBashToolDetail(toolCall, parsedResult, status);
    if (detail) return detail;
  }

  if (toolCall.toolName === "edit") return mapEditToolDetail(toolCall, parsedResult, status);

  switch (toolCall.kind) {
    case "read":
      return {
        type: "read",
        filePath: toolCall.args.path,
        content: extractTextFromToolResult(parsedResult),
        offset: toolCall.args.offset,
        limit: toolCall.args.limit,
      };
    case "write":
      return mapWriteToolDetail(toolCall.args, parsedResult, status);
    case "find":
      return mapFindToolDetail(toolCall.args, parsedResult);
    case "grep":
      return mapGrepToolDetail(toolCall.args, parsedResult);
    case "ls":
      return mapLsToolDetail(toolCall.args, parsedResult);
    default:
      return {
        type: "unknown",
        input: toolCall.args,
        output: parsedResult,
      };
  }
}

const EMPTY_EDIT_DETAILS: Readonly<Record<string, unknown> & { diff?: string }> = {};

function mapEditToolDetail(
  toolCall: OmpTrackedToolCall,
  result: OmpToolResult,
  status: ShellToolStatus | undefined,
): ToolCallDetail {
  const resultObject = typeof result === "object" ? result : null;
  const details = resultObject?.details ?? EMPTY_EDIT_DETAILS;
  const args = toolCall.kind === "edit" ? toolCall.args : undefined;
  const fileChanges = collectOmpEditFileChanges(resultObject, status, result !== null);
  const filePath = resolveEditResultPath(
    details,
    fileChanges?.[0]?.path,
    args?.path,
    toolCall.args,
  );
  if (!filePath) return { type: "unknown", input: toolCall.args, output: result };
  const firstEdit = args?.edits[0];
  return {
    type: "edit",
    filePath,
    oldString:
      textSnapshot(details.oldText) ?? textSnapshot(details.old_string) ?? firstEdit?.oldText,
    newString:
      textSnapshot(details.newText) ?? textSnapshot(details.new_string) ?? firstEdit?.newText,
    unifiedDiff: details.diff,
    ...(fileChanges ? { fileChanges } : {}),
  };
}

function resolveEditResultPath(
  details: Readonly<Record<string, unknown>>,
  changedPath: string | undefined,
  structuredPath: string | undefined,
  rawArgs: unknown,
): string | undefined {
  const mapped =
    resultPath(details.path) ?? resultPath(details.filePath) ?? changedPath ?? structuredPath;
  if (mapped) return mapped;
  // The patch header is a display label for previews/older results, never a mutation fact.
  if (!rawArgs || typeof rawArgs !== "object" || !("input" in rawArgs)) return undefined;
  if (typeof rawArgs.input !== "string") return undefined;
  return /^\[(?<path>.+?)#[^\]\n]+]/m.exec(rawArgs.input)?.groups?.path;
}

function collectOmpEditFileChanges(
  result: Exclude<OmpToolResult, string>,
  status: ShellToolStatus | undefined,
  hasResult: boolean,
): ToolFileChange[] | undefined {
  if (status !== "completed" && status !== "failed" && !(status === undefined && hasResult)) {
    return undefined;
  }
  const fileChanges: ToolFileChange[] = [];
  const details = result?.details;
  if (!details) return fileChanges;
  if (Array.isArray(details.perFileResults)) {
    // The SDK returns applied outcomes here, including successful entries in a partial result.
    for (const entry of details.perFileResults) {
      const change = mapOmpEditFileResult(entry, details.cwd);
      if (change) fileChanges.push(change);
    }
  } else if (status !== "failed" && !result.isError) {
    const change = mapOmpEditFileResult(details, details.cwd);
    if (change) fileChanges.push(change);
  }
  return fileChanges;
}

// Resolve at the tool boundary when a result names its own base directory. Never
// let node:path default to the daemon's process.cwd() or rebase a virtual URL.
function toolResultPath(path: string, cwd: unknown): string {
  if (
    typeof cwd !== "string" ||
    win32.isAbsolute(path) ||
    /^(?:~|[a-z][a-z0-9+.-]+:)[\\/]/i.test(path)
  ) {
    return path;
  }
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(cwd)) return win32.resolve(cwd, path);
  return posix.isAbsolute(cwd) ? posix.resolve(cwd, path) : path;
}

function mapOmpEditFileResult(value: unknown, cwd: unknown): ToolFileChange | undefined {
  const parsed = OmpEditFileResultSchema.safeParse(value);
  if (!parsed.success || parsed.data.isError) return undefined;
  const { sourcePath, op, snapshotsPruned } = parsed.data;
  const path = toolResultPath(parsed.data.path, cwd);
  const oldText = snapshotsPruned ? undefined : parsed.data.oldText;
  const newText = snapshotsPruned ? undefined : parsed.data.newText;
  const snapshots = {
    ...(oldText !== undefined ? { oldText } : {}),
    ...(newText !== undefined ? { newText } : {}),
  };
  if (sourcePath) {
    return { path, sourcePath: toolResultPath(sourcePath, cwd), kind: "renamed", ...snapshots };
  }
  if (op === "create") return { path, kind: "added", ...snapshots };
  if (op === "delete") return { path, kind: "deleted", ...snapshots };
  if (op === "update" || (oldText !== undefined && newText !== undefined && oldText !== newText)) {
    return { path, kind: "modified", ...snapshots };
  }
  return undefined;
}

function textSnapshot(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function resultPath(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function mapWriteToolDetail(
  args: WriteToolInput,
  result: OmpToolResult,
  status: ShellToolStatus | undefined,
): ToolCallDetail {
  if (result && typeof result !== "string" && result.details && "xdev" in result.details) {
    const xdev = XdevExecuteDetailsSchema.safeParse(result.details.xdev);
    if (xdev.success) {
      return {
        type: "unknown",
        input: xdev.data.args ?? null,
        output: {
          ...result,
          details: xdev.data.inner ?? null,
        },
      };
    }

    return {
      type: "unknown",
      input: args,
      output: result,
    };
  }

  const completed = status === "completed" || (status === undefined && result !== null);
  const details =
    completed &&
    typeof result === "object" &&
    result &&
    !result.isError &&
    // Handler-owned URLs do not identify a filesystem write, even if they return a path.
    !/^[a-z][a-z0-9+.-]+:\//i.test(args.path.trimStart())
      ? result.details
      : undefined;
  const resolvedPath = resultPath(details?.resolvedPath);
  const path = resolvedPath && toolResultPath(resolvedPath, details?.cwd);

  return {
    type: "write",
    filePath: args.path,
    content: args.content,
    ...(completed ? { fileChanges: path ? [{ path, kind: "changed" }] : [] } : {}),
  };
}

function resolveToolCallOutput(result: OmpToolResult): ToolCallOutputSummary {
  if (typeof result === "string") {
    return { output: result };
  }
  if (!result) {
    return {};
  }

  const summary: ToolCallOutputSummary = {
    output: extractTextFromToolResult(result),
  };
  if (typeof result.exitCode === "number") {
    summary.exitCode = result.exitCode;
    return summary;
  }
  if (typeof result.code === "number") {
    summary.exitCode = result.code;
    return summary;
  }
  if (typeof result.details?.exitCode === "number" && Number.isFinite(result.details.exitCode)) {
    summary.exitCode = result.details.exitCode;
    return summary;
  }
  summary.exitCode = null;
  return summary;
}

function normalizeLegacyEditArgs(rawArgs: unknown): EditToolInput | null {
  const parsed = LegacyEditToolInputSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return null;
  }

  const oldText = parsed.data.old_string ?? parsed.data.oldString;
  const newText = parsed.data.new_string ?? parsed.data.newString;
  if (!oldText || newText === undefined) {
    return null;
  }

  return {
    path: parsed.data.path,
    edits: [{ oldText, newText }],
  };
}

function parseEditToolArgs(rawArgs: unknown): OmpTrackedToolCall {
  const parsed = EditToolInputSchema.safeParse(rawArgs);
  if (parsed.success) {
    return { kind: "edit", toolName: "edit", args: parsed.data };
  }
  const legacyArgs = normalizeLegacyEditArgs(rawArgs);
  if (legacyArgs) {
    return { kind: "edit", toolName: "edit", args: legacyArgs };
  }
  return { kind: "unknown", toolName: "edit", args: rawArgs ?? null };
}

type SimpleToolKind = "bash" | "read" | "write" | "find" | "grep" | "ls";
const SIMPLE_TOOL_SCHEMAS: {
  [K in SimpleToolKind]: { safeParse: (data: unknown) => { success: boolean; data?: unknown } };
} = {
  bash: BashToolInputSchema,
  read: ReadToolInputSchema,
  write: WriteToolInputSchema,
  find: FindToolInputSchema,
  grep: GrepToolInputSchema,
  ls: LsToolInputSchema,
};

function mapFindToolDetail(args: FindToolInput, result: OmpToolResult): ToolCallDetail {
  return {
    type: "search",
    query: args.pattern,
    toolName: "search",
    content: typeof result === "string" ? result : undefined,
  };
}

function mapGrepToolDetail(args: GrepToolInput, result: OmpToolResult): ToolCallDetail {
  return {
    type: "search",
    query: args.pattern,
    toolName: "grep",
    content: typeof result === "string" ? result : undefined,
  };
}

function mapLsToolDetail(args: LsToolInput, result: OmpToolResult): ToolCallDetail {
  return {
    type: "search",
    query: args.path ?? "ls",
    content: typeof result === "string" ? result : undefined,
  };
}
