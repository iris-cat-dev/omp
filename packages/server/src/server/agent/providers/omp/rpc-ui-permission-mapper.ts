import type {
  AgentMetadata,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentProvider,
  ToolCallDetail,
} from "../../agent-sdk-types.js";
import {
  OmpAskAnswerSchema,
  OmpAskQuestionSchema,
  OmpTeamApprovalRequestSchema,
  type OmpAskQuestion,
  type OmpExtensionUiResponse,
  type OmpRuntimeEvent,
  type OmpTeamApprovalRequest,
  type OmpTeamApprovalResponse,
} from "./rpc-types.js";

const OMP_PROVIDER = "omp";
const OMP_RPC_UI_TOOL_APPROVAL_METADATA = "omp_rpc_ui_tool_approval";
const TOOL_APPROVAL_APPROVE_VALUE = "Approve";
const TOOL_APPROVAL_DENY_VALUE = "Deny";
const TOOL_TITLE_PREFIX = "Allow tool: ";

export type OmpRpcUiPermissionClassification =
  | { kind: "tool"; request: AgentPermissionRequest }
  | { kind: "passthrough" };

type ExtensionUiRequestEvent = Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>;

interface ToolApprovalDescriptor {
  toolName: "bash" | "edit" | "write";
  args: AgentMetadata;
  detail: ToolCallDetail;
  description?: string;
}

export function classifyOmpRpcUiPermissionRequest(
  event: ExtensionUiRequestEvent,
  options: { provider?: AgentProvider } = {},
): OmpRpcUiPermissionClassification {
  if (event.method === "team_approval") {
    return {
      kind: "tool",
      request: mapOmpTeamApprovalRequest(
        OmpTeamApprovalRequestSchema.parse(event),
        options.provider,
      ),
    };
  }

  const descriptor = parseToolApprovalDescriptor(event);
  if (!descriptor) {
    return { kind: "passthrough" };
  }

  const provider = options.provider ?? OMP_PROVIDER;
  return {
    kind: "tool",
    request: {
      id: event.id,
      provider,
      name: descriptor.toolName,
      kind: "tool",
      title: `Allow tool: ${descriptor.toolName}`,
      ...(descriptor.description ? { description: descriptor.description } : {}),
      detail: descriptor.detail,
      actions: [
        {
          id: "deny",
          label: TOOL_APPROVAL_DENY_VALUE,
          behavior: "deny",
          variant: "danger",
          intent: "dismiss",
        },
        {
          id: "approve",
          label: TOOL_APPROVAL_APPROVE_VALUE,
          behavior: "allow",
          variant: "primary",
        },
      ],
      metadata: {
        extensionUiMethod: "select",
        toolApproval: OMP_RPC_UI_TOOL_APPROVAL_METADATA,
        toolName: descriptor.toolName,
        toolArgs: descriptor.args,
        approveValue: TOOL_APPROVAL_APPROVE_VALUE,
        denyValue: TOOL_APPROVAL_DENY_VALUE,
      },
    },
  };
}

export function mapOmpTeamApprovalRequest(
  event: OmpTeamApprovalRequest,
  provider: AgentProvider = OMP_PROVIDER,
): AgentPermissionRequest {
  return {
    id: event.id,
    provider,
    name: event.toolName,
    kind: "tool",
    title: `Allow tool: ${event.toolName}`,
    description: `${event.reason}\n\n${event.detail}`,
    actions: [
      {
        id: "deny",
        label: TOOL_APPROVAL_DENY_VALUE,
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: "approve",
        label: TOOL_APPROVAL_APPROVE_VALUE,
        behavior: "allow",
        variant: "primary",
      },
    ],
    metadata: {
      extensionUiMethod: event.method,
      toolCallId: event.toolCallId,
      risk: event.risk,
      reason: event.reason,
      detail: event.detail,
    },
  };
}

export function mapOmpRpcUiPermissionRequest(
  event: ExtensionUiRequestEvent,
  options: { provider?: AgentProvider } = {},
): AgentPermissionRequest | null {
  if (event.method === "ask") {
    const questions = OmpAskQuestionSchema.array().nonempty().parse(event.questions);
    return {
      id: event.id,
      provider: options.provider ?? OMP_PROVIDER,
      name: "OMP ask",
      kind: "question",
      title: readString(event.title) ?? "Answer questions",
      input: {
        questions: questions.map((question) => ({
          id: question.id,
          header: question.header?.trim() ? question.header : question.id,
          question: question.question,
          options: question.options.map((option, index) => ({
            ...option,
            recommended: index === question.recommended,
          })),
          multiSelect: question.multi ?? false,
          allowOther: true,
        })),
      },
      metadata: { extensionUiMethod: "ask", questions },
    };
  }

  const classification = classifyOmpRpcUiPermissionRequest(event, options);
  return classification.kind === "tool" ? classification.request : null;
}

export function buildOmpRpcUiPermissionResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): OmpExtensionUiResponse | null {
  if (request.kind === "tool" && request.metadata?.extensionUiMethod === "team_approval") {
    const approve =
      response.behavior === "allow" &&
      (response.selectedActionId === undefined || response.selectedActionId === "approve") &&
      response.updatedInput === undefined &&
      response.updatedPermissions === undefined;
    return { value: approve ? "approve" : "deny" } satisfies OmpTeamApprovalResponse;
  }

  if (request.kind === "question" && request.metadata?.extensionUiMethod === "ask") {
    return buildGroupedAskResponse(request.metadata.questions as OmpAskQuestion[], response);
  }

  if (
    request.kind !== "tool" ||
    request.metadata?.toolApproval !== OMP_RPC_UI_TOOL_APPROVAL_METADATA
  ) {
    return null;
  }

  const approveValue = readString(request.metadata.approveValue) ?? TOOL_APPROVAL_APPROVE_VALUE;
  const denyValue = readString(request.metadata.denyValue) ?? TOOL_APPROVAL_DENY_VALUE;
  return { value: response.behavior === "allow" ? approveValue : denyValue };
}

function buildGroupedAskResponse(
  questions: OmpAskQuestion[],
  response: AgentPermissionResponse,
): OmpExtensionUiResponse {
  if (response.behavior !== "allow") {
    return { cancelled: true };
  }

  const answers = OmpAskAnswerSchema.array().parse(response.updatedInput?.answers);
  if (answers.length !== questions.length) {
    throw new Error("OMP ask requires an answer for every question");
  }
  for (const [index, answer] of answers.entries()) {
    const question = questions[index]!;
    if (answer.id !== question.id) {
      throw new Error("OMP ask answer IDs must match the question order");
    }
    const labels = new Set(question.options.map((option) => option.label));
    if (answer.selectedOptions.some((label) => !labels.has(label))) {
      throw new Error(`OMP ask answer '${answer.id}' contains an unknown option`);
    }
    if (new Set(answer.selectedOptions).size !== answer.selectedOptions.length) {
      throw new Error(`OMP ask answer '${answer.id}' contains duplicate selections`);
    }
    const answerCount = answer.selectedOptions.length + (answer.customInput?.trim() ? 1 : 0);
    if (answerCount === 0) {
      throw new Error(`OMP ask answer '${answer.id}' is empty`);
    }
    if (!question.multi && answerCount > 1) {
      throw new Error(`OMP ask answer '${answer.id}' requires a single selection or custom input`);
    }
  }
  return { answers };
}

function parseToolApprovalDescriptor(
  event: ExtensionUiRequestEvent,
): ToolApprovalDescriptor | null {
  if (event.method !== "select") {
    return null;
  }
  const title = readString(event.title);
  if (!title) {
    return null;
  }

  const firstLineBreak = title.search(/\r?\n/);
  const firstLine = (firstLineBreak < 0 ? title : title.slice(0, firstLineBreak)).trim();
  if (!firstLine.startsWith(TOOL_TITLE_PREFIX)) {
    return null;
  }
  const rawToolName = firstLine.slice(TOOL_TITLE_PREFIX.length).trim();
  if (!hasExactToolApprovalOptions(event.options, rawToolName)) {
    return null;
  }
  const body = firstLineBreak < 0 ? "" : title.slice(firstLineBreak).replace(/^\r?\n/, "");
  const bodyLines = body.split(/\r?\n/);

  switch (rawToolName) {
    case "bash":
      return parseBashApproval(body);
    case "edit":
      return parseEditApproval(bodyLines);
    case "write":
      return parseWriteApproval(bodyLines);
    default:
      return null;
  }
}

function parseBashApproval(body: string): ToolApprovalDescriptor | null {
  const match = /(?:^|\r?\n)[\t ]*Command:[\t ]?(.*)$/s.exec(body);
  const command = match?.[1];
  if (!command) {
    return null;
  }
  return {
    toolName: "bash",
    args: { command },
    description: `Command: ${command}`,
    detail: { type: "shell", command },
  };
}

function parseEditApproval(lines: string[]): ToolApprovalDescriptor | null {
  const filePath = readPrefixedValue(lines, "File:");
  if (!filePath) {
    return null;
  }
  return {
    toolName: "edit",
    args: { path: filePath },
    description: `File: ${filePath}`,
    detail: { type: "edit", filePath },
  };
}

function parseWriteApproval(lines: string[]): ToolApprovalDescriptor | null {
  const pathLineIndex = lines.findIndex((line) => line.trim().startsWith("Path:"));
  if (pathLineIndex < 0) {
    return null;
  }
  const filePath = stripPrefix(lines[pathLineIndex], "Path:")?.trim();
  if (!filePath) {
    return null;
  }

  const contentLineIndex = lines.findIndex(
    (line, index) => index > pathLineIndex && line.trim() === "Content:",
  );
  if (contentLineIndex < 0) {
    return null;
  }
  const content = lines.slice(contentLineIndex + 1).join("\n");
  return {
    toolName: "write",
    args: { path: filePath, content },
    description: `Path: ${filePath}`,
    detail: { type: "write", filePath, content },
  };
}

function hasExactToolApprovalOptions(options: unknown, toolName: string): boolean {
  if (!Array.isArray(options) || options[0] !== TOOL_APPROVAL_APPROVE_VALUE) {
    return false;
  }
  if (options.length === 2) {
    return options[1] === TOOL_APPROVAL_DENY_VALUE;
  }
  // Newer OMP builds also offer a session-wide grant. Automatic approval uses
  // the one-time default, so restoring the launch mode still requires approval.
  return (
    options.length === 3 &&
    options[1] === `Approve ${toolName} for this session` &&
    options[2] === TOOL_APPROVAL_DENY_VALUE
  );
}

function readPrefixedValue(lines: readonly string[], prefix: string): string | null {
  for (const line of lines) {
    const value = stripPrefix(line, prefix)?.trim();
    if (value) {
      return value;
    }
  }
  return null;
}

function stripPrefix(line: string | undefined, prefix: string): string | null {
  const trimmed = line?.trim();
  return trimmed?.startsWith(prefix) ? trimmed.slice(prefix.length) : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
