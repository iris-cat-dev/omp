import {
  PluginAttachmentResolveSchema,
  PluginAttachmentSearchPayloadSchema,
  PluginFileAttachmentChunkSchema,
  PluginResolvedAttachmentBundleSchema,
  PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES,
  PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
  type PluginFileAttachmentItem,
  type PluginResolvedAttachmentBundle,
  type PluginResolvedImageAsset,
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

export interface PluginAttachmentReadableAsset {
  id: string;
  size: number;
  fileName?: string;
  mimeType?: string;
}

export async function searchPluginAttachments(
  source: PluginAttachmentSourceContribution,
  invoke: (method: string, input: unknown) => Promise<unknown>,
  query: string,
) {
  const output = await callPluginRpc(source.search, invoke, { query });
  return PluginAttachmentSearchPayloadSchema.parseAsync(output);
}

export async function resolvePluginAttachmentItem(
  source: PluginAttachmentSourceContribution,
  invoke: (method: string, input: unknown) => Promise<unknown>,
  itemId: string,
  signal?: AbortSignal,
): Promise<PluginResolvedAttachmentBundle> {
  if (!source.resolveAttachment) {
    throw new Error("Plugin attachment resolution is unavailable.");
  }
  signal?.throwIfAborted();
  const input = PluginAttachmentResolveSchema.parse({ id: itemId });
  const output = await callPluginRpc(source.resolveAttachment, invoke, input);
  signal?.throwIfAborted();
  return PluginResolvedAttachmentBundleSchema.parseAsync(output);
}

export async function readPluginAttachmentBytes(
  source: PluginAttachmentSourceContribution,
  invoke: (method: string, input: unknown) => Promise<unknown>,
  item: PluginAttachmentReadableAsset,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!source.readFile) throw new Error("Plugin file is unavailable.");
  if (!item.id) throw new Error("Plugin file identifier is invalid.");
  if (!Number.isInteger(item.size) || item.size <= 0) {
    throw new Error("Plugin file size is invalid.");
  }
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

export async function readPluginAttachmentFile(
  source: PluginAttachmentSourceContribution,
  invoke: (method: string, input: unknown) => Promise<unknown>,
  item: PluginFileAttachmentItem | PluginResolvedImageAsset,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Uint8Array> {
  const effectiveMaxBytes =
    "kind" in item ? maxBytes : Math.min(maxBytes, PLUGIN_RESOLVED_IMAGE_MAX_BYTES);
  return readPluginAttachmentBytes(source, invoke, item, signal, effectiveMaxBytes);
}

export { callPluginRpc, OmpApiProvider, PluginRpcProvider };
export { createActivationScope, type PluginActivationScope } from "./activation.js";
export type * from "./runtime-contracts.js";
export { createPluginOmpApi } from "./omp-api.js";
export { isPluginReleaseOperation } from "./native-cleanup.js";
export { PLUGIN_SHARED_CLIENT_SPECIFIERS } from "./client-modules.js";
