import type {
  AgentPromptInput,
  AgentSlashCommand,
  AgentSlashCommandKind,
} from "../../agent-sdk-types.js";
import type { OmpRpcSlashCommand } from "./rpc-types.js";
import { OmpAvailableCommandsUpdateEventSchema, type OmpAvailableCommand } from "./rpc-types.js";

const BTW_COMMAND_PREFIX = /^\s*\/btw(?=\s|$)/i;
export const OMP_BTW_SLASH_COMMAND = {
  name: "btw",
  description: "Ask a side question without changing the conversation",
  argumentHint: "[question]",
  kind: "command",
} as const satisfies AgentSlashCommand;

export function readOmpBtwCommand(
  prompt: AgentPromptInput,
): { question: string; hasAttachments: boolean } | null {
  if (typeof prompt === "string") {
    const prefix = BTW_COMMAND_PREFIX.exec(prompt);
    return prefix
      ? { question: prompt.slice(prefix[0].length).trim(), hasAttachments: false }
      : null;
  }
  const firstText = prompt.find((block) => block.type === "text" && block.text.trimStart());
  if (firstText?.type !== "text" || !BTW_COMMAND_PREFIX.test(firstText.text)) return null;
  const text: string[] = [];
  let hasAttachments = false;
  for (const block of prompt) {
    if (block.type === "text") text.push(block.text);
    else hasAttachments = true;
  }
  return { question: text.join("\n\n").replace(BTW_COMMAND_PREFIX, "").trim(), hasAttachments };
}

export const OMP_HANDLED_BUILTIN_SLASH_COMMANDS: readonly AgentSlashCommand[] = [
  {
    name: "compact",
    description: "Manually compact the session context",
    argumentHint: "[instructions]",
    kind: "command",
  },
  {
    name: "autocompact",
    description: "Toggle automatic context compaction",
    argumentHint: "[on|off|toggle]",
    kind: "command",
  },
  {
    name: "handoff",
    description: "Hand off from planning to implementation",
    argumentHint: "[instructions]",
    kind: "command",
  },
  {
    name: "steer",
    description: "Steer the active OMP turn",
    argumentHint: "<message>",
    kind: "command",
  },
  {
    name: "follow-up",
    description: "Queue a follow-up message for OMP",
    argumentHint: "<message>",
    kind: "command",
  },
];

export function mapOmpSlashCommands(commands: readonly OmpAvailableCommand[]): AgentSlashCommand[] {
  const mappedCommands = new Map<string, AgentSlashCommand>(
    OMP_HANDLED_BUILTIN_SLASH_COMMANDS.map((command) => [command.name, { ...command }]),
  );
  for (const command of commands) {
    // /btw is always reserved in Desktop, never an extension alias or legacy prompt.
    if (command.name.toLowerCase() === "btw") continue;
    const knownCommand = mappedCommands.get(command.name);
    mappedCommands.set(command.name, {
      name: command.name,
      description: command.description ?? command.source ?? "command",
      argumentHint: command.input?.hint ?? knownCommand?.argumentHint ?? "",
      kind: mapOmpCommandKind(command.source),
    });
  }
  return [...mappedCommands.values()];
}

export function mapOmpRuntimeSlashCommands(
  commands: readonly OmpRpcSlashCommand[],
): AgentSlashCommand[] {
  return mapOmpSlashCommands(
    commands.map((command) => ({
      name: command.name,
      ...(command.description ? { description: command.description } : {}),
      source: command.source,
      ...(command.input ? { input: command.input } : {}),
    })),
  );
}

export function mapOmpAvailableCommandsUpdate(event: unknown): AgentSlashCommand[] | null {
  const parsed = OmpAvailableCommandsUpdateEventSchema.safeParse(event);
  return parsed.success ? mapOmpSlashCommands(parsed.data.commands) : null;
}

function mapOmpCommandKind(source: string | undefined): AgentSlashCommandKind {
  return source === "skill" ? "skill" : "command";
}
