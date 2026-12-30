import type { ContentBlock, SessionConfigOption, ToolCallUpdate } from "@agentclientprotocol/sdk";
import type {
  AgentFeatureSelect,
  AgentPromptInput,
  ToolCallDetail,
  ToolCallTimelineItem,
} from "../../agent-sdk-types.js";
import { renderPromptAttachmentAsText } from "../../prompt-attachments.js";
import { mapOmpPresentedFiles, mapOmpToolDetail } from "../omp/tool-call-mapper.js";
import {
  ANTIGRAVITY_DESKTOP_MCP_SERVER_NAME,
  ANTIGRAVITY_TEAM_MCP_SERVER_NAME,
  parseMcpObject,
  publishedImage,
  publishedImageFromText,
} from "./team-mcp-bridge.js";

export function promptBlocks(prompt: AgentPromptInput): ContentBlock[] {
  if (typeof prompt === "string") return [{ type: "text", text: prompt }];
  return prompt.map((block) => {
    switch (block.type) {
      case "text":
        return { type: "text", text: block.text };
      case "image":
        return { type: "image", data: block.data, mimeType: block.mimeType };
      default:
        return { type: "text", text: renderPromptAttachmentAsText(block) };
    }
  });
}

export type ConfigSelect = Extract<SessionConfigOption, { type: "select" }>;
export interface LegacySessionModelInfo {
  modelId: string;
  name?: string;
  description?: string | null;
}

export interface LegacySessionModelState {
  currentModelId?: string;
  availableModels?: LegacySessionModelInfo[];
}

export function configSelect(
  options: readonly SessionConfigOption[],
  id: "model" | "thinking",
): ConfigSelect | undefined {
  const category = id === "model" ? "model" : "thought_level";
  return options.find(
    (option): option is ConfigSelect =>
      option.type === "select" && (option.category === category || option.id === category),
  );
}
export function hasSelectableConfigOptions(
  options: readonly SessionConfigOption[] | undefined,
): boolean {
  return Boolean(options && (configSelect(options, "model") || configSelect(options, "thinking")));
}

export function legacyModelConfigOption(
  models: LegacySessionModelState | null | undefined,
): ConfigSelect | undefined {
  const available = models?.availableModels;
  if (!Array.isArray(available) || available.length === 0) return undefined;
  const choices: Array<{ value: string; name: string; description?: string }> = [];
  for (const entry of available) {
    if (typeof entry?.modelId !== "string" || entry.modelId.trim().length === 0) continue;
    const choice: { value: string; name: string; description?: string } = {
      value: entry.modelId,
      name: entry.name?.trim() || entry.modelId,
    };
    if (entry.description) choice.description = entry.description;
    choices.push(choice);
  }
  if (choices.length === 0) return undefined;
  const requested = models?.currentModelId;
  const currentValue =
    typeof requested === "string" && choices.some((choice) => choice.value === requested)
      ? requested
      : choices[0]!.value;
  return {
    id: "model",
    category: "model",
    name: "Model",
    type: "select",
    currentValue,
    options: choices,
  };
}

export function resolveSessionConfigOptions(
  configOptions: readonly SessionConfigOption[] | null | undefined,
  models?: LegacySessionModelState | null,
): { options: SessionConfigOption[]; synthesizedModel: boolean } {
  const base = configOptions ? [...configOptions] : [];
  if (configSelect(base, "model")) {
    return { options: base, synthesizedModel: false };
  }
  const fallbackModel = legacyModelConfigOption(models);
  if (fallbackModel) {
    return { options: [fallbackModel, ...base], synthesizedModel: true };
  }
  return { options: base, synthesizedModel: false };
}

export function selectFeature(id: "model" | "thinking", option: ConfigSelect): AgentFeatureSelect {
  return {
    type: "select",
    id,
    label: option.name,
    description: option.description ?? undefined,
    value: option.currentValue,
    options: option.options.flatMap((entry) =>
      ("options" in entry ? entry.options : [entry]).map((choice) => ({
        id: choice.value,
        label: choice.name,
        description: choice.description ?? undefined,
      })),
    ),
  };
}

export function applyToolUpdate(
  previous: ToolCallUpdate | undefined,
  update: ToolCallUpdate,
): ToolCallUpdate {
  // ACP partial updates omit unchanged fields. In particular, keep the diff
  // when the final notification contains only the tool status.
  return {
    toolCallId: update.toolCallId,
    name: update.name ?? previous?.name,
    title: update.title ?? previous?.title,
    kind: update.kind ?? previous?.kind,
    status: update.status ?? previous?.status,
    content: update.content ?? previous?.content,
    locations: update.locations ?? previous?.locations,
    rawInput: update.rawInput ?? previous?.rawInput,
    rawOutput: update.rawOutput ?? previous?.rawOutput,
  };
}

function isDesktopMcpServer(server: unknown): boolean {
  return (
    server === ANTIGRAVITY_DESKTOP_MCP_SERVER_NAME || server === ANTIGRAVITY_TEAM_MCP_SERVER_NAME
  );
}

function isPresentImageLabel(label: string): boolean {
  const match = /^(?:MCP Tool )?(?:(?:mcp__)?(.+)__)?present[ _]image$/i.exec(label);
  return !!match && (!match[1] || isDesktopMcpServer(match[1]));
}

function matchesImageTarget(input: Record<string, unknown>, wrapped: boolean): boolean {
  const { ServerName, serverName, ToolName, toolName } = input;
  if (ServerName !== undefined && !isDesktopMcpServer(ServerName)) return false;
  if (serverName !== undefined && !isDesktopMcpServer(serverName)) return false;
  if (ToolName !== undefined && ToolName !== "present_image") return false;
  if (toolName !== undefined && toolName !== "present_image") return false;
  return !wrapped || (!!(ServerName ?? serverName) && !!(ToolName ?? toolName));
}

function presentImageArgs(tool: ToolCallUpdate): Record<string, unknown> | undefined {
  // ACP titles are display text. Only use them to identify a tool when its name is absent.
  const title = tool.title ?? "";
  const label = tool.name ?? title;
  const wrapped = label === "call_mcp_tool" || (!tool.name && title === "Run call_mcp_tool");
  if (!wrapped && !isPresentImageLabel(label)) return undefined;
  if (tool.name && title.includes("__") && !isPresentImageLabel(title)) return undefined;

  const input = parseMcpObject(tool.rawInput) ?? {};
  if (!matchesImageTarget(input, wrapped)) return undefined;
  return wrapped ? (parseMcpObject(input.Arguments ?? input.arguments) ?? {}) : input;
}

function readPublishedImage(tool: ToolCallUpdate): Record<string, unknown> | undefined {
  const raw = parseMcpObject(tool.rawOutput);
  // An MCP failure takes precedence over both structured data and echoed text.
  if (raw?.isError === true || parseMcpObject(raw?.result)?.isError === true) return undefined;
  const output = publishedImage(raw);
  if (output) return output;
  const content = tool.content ?? [];
  for (let i = content.length - 1; i >= 0; i--) {
    const item = content[i]!;
    if (item.type !== "content" || item.content.type !== "text") continue;
    const image = publishedImageFromText(item.content.text);
    if (image) return image;
  }
  return undefined;
}

export interface AntigravityImageContext {
  sessionId: string;
  imageOutputDir: string;
}

export function makeToolRows(
  tool: ToolCallUpdate,
  options?: AntigravityImageContext,
): ToolCallTimelineItem[] {
  const failed = tool.status === "failed";
  const status = tool.status === "completed" ? "completed" : "running";
  const args = presentImageArgs(tool);
  if (args && !failed) {
    // Only a terminal result may publish. Use OMP's private cache and original-file metadata.
    const image = status === "completed" ? readPublishedImage(tool) : undefined;
    if (image || status === "running") {
      const call = { kind: "unknown" as const, toolName: "present_image", args };
      const result = image ? { details: image } : null;
      const detail = mapOmpToolDetail(call, result, {
        toolCallId: tool.toolCallId,
        imageOutputDir: options?.imageOutputDir,
        publicationId:
          options && image
            ? JSON.stringify(["antigravity", options.sessionId, tool.toolCallId])
            : undefined,
      });
      const presentedFiles = mapOmpPresentedFiles(call, result, status);
      return [
        {
          type: "tool_call",
          callId: JSON.stringify([tool.toolCallId, 0]),
          name: call.toolName,
          status,
          error: null,
          detail: detail ?? mainToolDetail(tool),
          ...(presentedFiles.length
            ? { metadata: { presentedFiles, presentedFilesSource: "omp-present-image" } }
            : {}),
        },
      ];
    }
  }
  const diffs = tool.content?.filter((item) => item.type === "diff") ?? [];
  const details: ToolCallDetail[] = diffs.length
    ? diffs.map((diff) => ({
        type: "edit",
        filePath: diff.path,
        oldString: diff.oldText ?? undefined,
        newString: diff.newText,
      }))
    : [mainToolDetail(tool)];
  const name = args ? "present_image" : (tool.title ?? tool.name ?? "Antigravity tool");
  return details.map((detail, index) =>
    Object.assign(
      {
        type: "tool_call" as const,
        callId: JSON.stringify([tool.toolCallId, index]),
        name,
        detail,
      },
      failed
        ? { status: "failed" as const, error: "Antigravity reported that the tool failed" }
        : ({ status, error: null } as const),
    ),
  );
}

function mainToolDetail(tool: ToolCallUpdate): ToolCallDetail {
  const text = tool.content
    ?.flatMap((item) =>
      item.type === "content" && item.content.type === "text" ? [item.content.text] : [],
    )
    .join("\n");
  const filePath = tool.locations?.[0]?.path;
  if (tool.kind === "read" && filePath) return { type: "read", filePath, content: text };
  if (tool.kind === "edit" && filePath) return { type: "edit", filePath };
  if (tool.kind === "execute" && typeof tool.rawInput === "object" && tool.rawInput !== null) {
    const input = tool.rawInput as Record<string, unknown>;
    if (typeof input.command === "string") {
      return {
        type: "shell",
        command: input.command,
        cwd: typeof input.cwd === "string" ? input.cwd : undefined,
        output: text,
      };
    }
  }
  return { type: "plain_text", label: tool.title ?? tool.name ?? undefined, text };
}
