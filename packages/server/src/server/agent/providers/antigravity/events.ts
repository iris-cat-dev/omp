import type { ContentBlock, SessionConfigOption, ToolCallUpdate } from "@agentclientprotocol/sdk";
import type {
  AgentFeatureSelect,
  AgentPromptInput,
  ToolCallDetail,
  ToolCallTimelineItem,
} from "../../agent-sdk-types.js";
import { renderPromptAttachmentAsText } from "../../prompt-attachments.js";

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

export function makeToolRows(tool: ToolCallUpdate): ToolCallTimelineItem[] {
  const diffs = tool.content?.filter((item) => item.type === "diff") ?? [];
  const details: ToolCallDetail[] = diffs.length
    ? diffs.map((diff) => ({
        type: "edit",
        filePath: diff.path,
        oldString: diff.oldText ?? undefined,
        newString: diff.newText,
      }))
    : [mainToolDetail(tool)];
  const name = tool.title ?? tool.name ?? "Antigravity tool";
  const failed = tool.status === "failed";
  const status = tool.status === "completed" ? "completed" : "running";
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
