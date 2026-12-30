import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer as AcpMcpServer } from "@agentclientprotocol/sdk";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import type { AgentFeature } from "../../agent-sdk-types.js";
import { addModelVisibleStructuredContent } from "../../tools/paseo-tool-serialization.js";
import type { PaseoToolCatalog, PaseoToolResult } from "../../tools/types.js";
import { OMP_WORKFLOW_FEATURE_ID } from "../omp/workflow-config.js";

type McpToolContext = RequestHandlerExtra<ServerRequest, ServerNotification>;

export const ANTIGRAVITY_TEAM_MCP_SERVER_NAME = "omp_team";

export const ANTIGRAVITY_DESKTOP_MCP_SERVER_NAME = "omp_desktop";
export const ANTIGRAVITY_QR_PRESENTATION_SYSTEM_PROMPT =
  "When login, verification, authorization or preview requires a QR scan, use present_image to share a visually verified, clear, uncropped screenshot or a locally generated QR PNG on white in chat. Do not rely on read, a file path or ASCII art alone.";
export const ANTIGRAVITY_TEAM_REVIEWER_SYSTEM_PROMPT = `You are an independent read-only Desktop Team Reviewer running via Antigravity CLI (agy).
Your Team review tools (team_submit_review, team_list, team_notes, team_read_mailbox, team_send_message, team_checkpoint) are exposed through the "${ANTIGRAVITY_TEAM_MCP_SERVER_NAME}" MCP server.
Follow the <desktop_team_brief> provided in each turn. Audit the current delivery without modifying files or running destructive commands, and submit exactly one pass or block verdict with concrete evidence using team_submit_review.`;
export const ANTIGRAVITY_TEAM_LEAD_SYSTEM_PROMPT = `You are the Desktop Team Mode leader running via Antigravity CLI (agy).
Your Team coordination tools (team_list, team_dispatch, team_followup, team_cancel_worker, team_wait_for_user, team_finish, team_send_message, team_read_mailbox, team_notes) are exposed through the "${ANTIGRAVITY_TEAM_MCP_SERVER_NAME}" MCP server.
Follow the <desktop_team_brief> provided in each turn. Use Desktop Team tools, not native subagents, to coordinate Team work. If you need the user's confirmation before proceeding, call team_wait_for_user and ask in your final reply. Use team_finish only for the verified final delivery.
For team_dispatch, send an object for each assignment. Convert absolute paths from native file tools to checkout-relative write paths such as "src/index.ts" without ./, .., or trailing slashes. Send files: [] for read-only work or Reviewers.
For QR scans, have Workers urgently report a clear, visually verified, uncropped screenshot path via team_send_message(to: "lead", urgent: true). Publish the screenshot or a locally generated QR PNG on white with present_image when available, otherwise embed the local image in Markdown.`;

export function createAntigravityWorkflowFeature(
  value: unknown,
  teamAvailable: boolean,
): Extract<AgentFeature, { type: "select" }> {
  const normalized = value === "team" && teamAvailable ? "team" : "standard";
  return {
    type: "select",
    id: OMP_WORKFLOW_FEATURE_ID,
    label: "Workflow",
    description: "Choose a conversation workflow independently from tool approvals.",
    icon: "Target",
    value: normalized,
    options: [
      { id: "standard", label: "Standard" },
      ...(teamAvailable ? [{ id: "team", label: "Team" }] : []),
    ],
  };
}

export function parseMcpObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string" && value.trimStart().startsWith("{")) {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function publishedImage(value: unknown, depth = 0): Record<string, unknown> | undefined {
  const output = parseMcpObject(value);
  if (!output || output.isError === true) return undefined;
  if (
    output.status === "published" &&
    typeof output.filePath === "string" &&
    output.filePath.trim()
  ) {
    return output;
  }
  // ACP may wrap the MCP result once more under `result`.
  if (depth === 2) return undefined;
  return (
    publishedImage(output.structuredContent, depth + 1) ??
    publishedImage(output.details, depth + 1) ??
    publishedImage(output.result, depth + 1)
  );
}

// The bridge appends the authoritative result last. ACP may join text blocks with newlines.
export function publishedImageFromText(text: string): Record<string, unknown> | undefined {
  const block = parseMcpObject(text);
  if (block) return publishedImage(block);
  if (!text.includes("\n")) return undefined;
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const image = publishedImage(lines[i]);
    if (image) return image;
  }
  return undefined;
}

function hasPublication(content: PaseoToolResult["content"], filePath: string): boolean {
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i]!;
    if (block.type !== "text" || !block.text) continue;
    const image = publishedImageFromText(block.text);
    if (image) return image.filePath === filePath;
  }
  return false;
}

export function toMcpToolResult(result: PaseoToolResult, toolName?: string): CallToolResult {
  const { content, structuredContent, isError } = result;
  const data = structuredContent as CallToolResult["structuredContent"];
  const filePath = data?.filePath;
  const isPublication =
    data?.status === "published" && typeof filePath === "string" && filePath.trim().length > 0;
  // Some ACP clients forward only text blocks, including during session/load.
  let blocks = content;
  if (toolName === "present_image") {
    if (!isError && isPublication && !hasPublication(content, filePath)) {
      blocks = [...content, { type: "text", text: JSON.stringify(data) }];
    }
  } else if (!isPublication) {
    // The generic empty-content fallback must not synthesize a publication for another tool.
    blocks = addModelVisibleStructuredContent(result).content;
  }
  return {
    content: blocks as CallToolResult["content"],
    ...(data !== undefined ? { structuredContent: data } : {}),
    ...(isError !== undefined ? { isError } : {}),
  };
}

function resolveBridgeScriptPath(): string {
  const candidates = [
    fileURLToPath(
      new URL("../../../../../scripts/mcp-stdio-socket-bridge-cli.mjs", import.meta.url),
    ),
    fileURLToPath(
      new URL("../../../../../../scripts/mcp-stdio-socket-bridge-cli.mjs", import.meta.url),
    ),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

export interface AntigravityMcpBridge {
  readonly acpServer: Extract<AcpMcpServer, { command: string }>;
  close(): Promise<void>;
}

export async function openAntigravityMcpBridge({
  name: bridgeName,
  catalogs,
}: {
  name: string;
  catalogs: PaseoToolCatalog[];
}): Promise<AntigravityMcpBridge> {
  const [{ McpServer: McpServerCtor }, { StdioServerTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/mcp.js"),
    import("@modelcontextprotocol/sdk/server/stdio.js"),
  ]);

  const isWindows = process.platform === "win32";
  const socketDir = isWindows ? null : await mkdtemp(join(tmpdir(), "omp-acp-mcp-"));
  const socketPath = isWindows
    ? `\\\\.\\pipe\\omp-acp-mcp-${randomUUID()}`
    : join(socketDir!, "s.sock");

  const activeSockets = new Set<net.Socket>();
  const activeServers = new Set<McpServer>();
  const lifetime = new AbortController();
  const tools = new Map<string, PaseoToolCatalog>();
  // The first catalog owns a name (built-in Browser Relay takes precedence over plugins).
  for (const catalog of catalogs) {
    for (const name of catalog.tools.keys()) {
      if (!tools.has(name)) tools.set(name, catalog);
    }
  }

  const server = net.createServer((socket) => {
    if (lifetime.signal.aborted) {
      socket.destroy();
      return;
    }
    activeSockets.add(socket);
    const mcp = new McpServerCtor({
      name: bridgeName,
      version: "0.7.16",
    });
    activeServers.add(mcp);
    for (const [name, catalog] of tools) {
      const tool = catalog.tools.get(name)!;
      mcp.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
        },
        async (args: unknown, context?: McpToolContext) => {
          const signal = context
            ? AbortSignal.any([lifetime.signal, context.signal])
            : lifetime.signal;
          signal.throwIfAborted();
          const result = await catalog.executeTool(tool.name, args, { signal });
          return toMcpToolResult(result, tool.name);
        },
      );
    }
    const transport = new StdioServerTransport(socket, socket);
    void mcp.connect(transport).catch(() => {
      socket.destroy();
    });
    const cleanup = () => {
      activeSockets.delete(socket);
      activeServers.delete(mcp);
      void mcp.close().catch(() => {});
    };
    socket.once("close", cleanup);
    socket.once("error", () => socket.destroy());
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (!isWindows) {
      await chmod(socketPath, 0o600);
    }
  } catch (error) {
    server.close();
    if (socketDir) {
      await rm(socketDir, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    lifetime.abort();
    closing ??= (async () => {
      for (const mcp of activeServers) {
        await mcp.close().catch(() => {});
      }
      activeServers.clear();
      for (const socket of activeSockets) {
        socket.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (socketDir) {
        await rm(socketDir, { recursive: true, force: true }).catch(() => {});
      }
    })();
    return closing;
  };

  return {
    acpServer: {
      name: bridgeName,
      command: process.execPath,
      args: [resolveBridgeScriptPath(), "--socket", socketPath],
      env: [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }],
    },
    close,
  };
}
