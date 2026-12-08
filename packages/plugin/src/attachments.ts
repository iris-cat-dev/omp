import { z } from "zod";

export const PluginAttachmentItemSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  url: z.url(),
  text: z.string(),
  resourceType: z.string(),
});

export const PluginFileAttachmentItemSchema = z.object({
  kind: z.literal("file"),
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  fileName: z.string().min(1),
  mimeType: z.string().min(1),
  size: z.number().int().positive(),
});

export const PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES = 256 * 1024;
export const PluginFileAttachmentReadSchema = z.object({
  id: z.string().min(1),
  offset: z.number().int().nonnegative(),
  size: z.number().int().positive(),
});
export const PluginFileAttachmentChunkSchema = z.object({
  data: z.base64().max(4 * Math.ceil(PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES / 3)),
});

export const PluginAttachmentSearchPayloadSchema = z.object({
  items: z.array(z.union([PluginFileAttachmentItemSchema, PluginAttachmentItemSchema])),
});

export type PluginAttachmentItem = z.infer<typeof PluginAttachmentItemSchema>;
export type PluginAttachmentSearchPayload = z.infer<typeof PluginAttachmentSearchPayloadSchema>;
export type PluginFileAttachmentItem = z.infer<typeof PluginFileAttachmentItemSchema>;
