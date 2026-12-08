import type { PluginAttachmentSourceContribution } from "./contracts.js";

export {
  PluginAttachmentItemSchema,
  PluginAttachmentSearchPayloadSchema,
  PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES,
  PluginFileAttachmentItemSchema,
  PluginFileAttachmentReadSchema,
  PluginFileAttachmentChunkSchema,
  type PluginFileAttachmentItem,
  type PluginAttachmentItem,
  type PluginAttachmentSearchPayload,
} from "./attachments.js";
export type { PluginAttachmentSourceContribution, PluginHandlerContext } from "./contracts.js";
export { defineRpc, type PluginRpcContract } from "./rpc.js";

export function defineAttachmentSource<Definition extends PluginAttachmentSourceContribution>(
  definition: Definition,
): Definition {
  return definition;
}
export type * from "./runtime-contracts.js";
export { createActivationScope, type PluginActivationScope } from "./activation.js";
export { createPluginOmpApi } from "./omp-api.js";
export { isPluginReleaseOperation } from "./native-cleanup.js";
export { PluginLogRedactor } from "./log-redaction.js";
