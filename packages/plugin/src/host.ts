import {
  PluginAttachmentSearchPayloadSchema,
  PluginFileAttachmentChunkSchema,
  PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES,
  type PluginFileAttachmentItem,
} from "./attachments.js";
export { PluginClientStateProvider, type PluginClientStateSource } from "./client-state.js";
import type {
  PluginAttachmentSourceContribution,
  PluginCommandCenterItemContribution,
  PluginContext,
  PluginSidebarContribution,
  PluginSurfaceContribution,
  PluginSurfaceProps,
  PluginThemeContribution,
  PluginWorkspacePanelContribution,
} from "./contracts.js";
import { PluginRpcProvider } from "./rpc-context.js";
import { OmpApiProvider } from "./omp-context.js";
import { callPluginRpc } from "./rpc.js";
import type { ComponentType } from "react";

interface PluginCollector {
  addSurface(id: string, Component: ComponentType<PluginSurfaceProps>): void;
  addSidebarItem(contribution: PluginSidebarContribution): void;
  addWorkspacePanel(contribution: PluginWorkspacePanelContribution): void;
  addCommandCenterItem(contribution: PluginCommandCenterItemContribution): void;
  addAttachmentSource(contribution: PluginAttachmentSourceContribution): void;
  addTheme(contribution: PluginThemeContribution): void;
}

export interface PluginRegistrationCollector {
  surfaces: PluginSurfaceContribution[];
  sidebarItems: PluginSidebarContribution[];
  workspacePanels: PluginWorkspacePanelContribution[];
  commandCenterItems: PluginCommandCenterItemContribution[];
  attachmentSources: PluginAttachmentSourceContribution[];
  themes: PluginThemeContribution[];
}

export function createPluginContext(
  collector: PluginCollector,
): Pick<
  PluginContext,
  | "addSurface"
  | "addSidebarItem"
  | "addWorkspacePanel"
  | "addCommandCenterItem"
  | "addAttachmentSource"
  | "addTheme"
> {
  return {
    addSurface(id, Component) {
      collector.addSurface(id, Component);
    },
    addSidebarItem(contribution) {
      collector.addSidebarItem(contribution);
    },
    addWorkspacePanel(contribution) {
      collector.addWorkspacePanel(contribution);
    },
    addCommandCenterItem(contribution) {
      collector.addCommandCenterItem(contribution);
    },
    addAttachmentSource(contribution) {
      collector.addAttachmentSource(contribution);
    },
    addTheme(contribution) {
      collector.addTheme(contribution);
    },
  };
}

export async function searchPluginAttachments(
  source: PluginAttachmentSourceContribution,
  invoke: (method: string, input: unknown) => Promise<unknown>,
  query: string,
) {
  const output = await callPluginRpc(source.search, invoke, { query });
  return PluginAttachmentSearchPayloadSchema.parseAsync(output);
}

export async function readPluginAttachmentFile(
  source: PluginAttachmentSourceContribution,
  invoke: (method: string, input: unknown) => Promise<unknown>,
  item: PluginFileAttachmentItem,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!source.readFile) throw new Error("Plugin file is unavailable.");
  if (item.size > maxBytes) throw new Error("Plugin file exceeds the attachment size limit.");
  signal.throwIfAborted();
  const bytes = new Uint8Array(item.size);
  for (let offset = 0; offset < bytes.length; offset += PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES) {
    const raw = await callPluginRpc(source.readFile, invoke, {
      id: item.id,
      offset,
      size: item.size,
    });
    signal.throwIfAborted();
    const chunk = atob(PluginFileAttachmentChunkSchema.parse(raw).data);
    if (chunk.length !== Math.min(PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES, bytes.length - offset)) {
      throw new Error("Plugin file is incomplete.");
    }
    for (let i = 0; i < chunk.length; i++) bytes[offset + i] = chunk.charCodeAt(i);
  }
  return bytes;
}

export { callPluginRpc, OmpApiProvider, PluginRpcProvider };
export { createActivationScope, type PluginActivationScope } from "./activation.js";
export type * from "./runtime-contracts.js";
export { createPluginOmpApi } from "./omp-api.js";
export { isPluginReleaseOperation } from "./native-cleanup.js";
export { PLUGIN_SHARED_CLIENT_SPECIFIERS } from "./client-modules.js";
