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
export const PLUGIN_RESOLVED_IMAGE_MAX_COUNT = 64;
export const PLUGIN_RESOLVED_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export const PluginFileAttachmentReadSchema = z.object({
  id: z.string().min(1),
  offset: z.number().int().nonnegative(),
  size: z.number().int().positive(),
});
export const PluginFileAttachmentChunkSchema = z.object({
  data: z.base64().max(4 * Math.ceil(PLUGIN_FILE_ATTACHMENT_CHUNK_BYTES / 3)),
});

export const PluginAttachmentResolveSchema = z.object({
  id: z.string().min(1),
});

export const PluginResolvedImageAssetSchema = z.object({
  id: z.string().min(1),
  fileName: z.string().min(1),
  mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  size: z.number().int().positive().max(PLUGIN_RESOLVED_IMAGE_MAX_BYTES),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  label: z.string().min(1).optional(),
  defaultSelected: z.boolean().optional(),
});

export const PluginResolvedAttachmentWarningSchema = z.object({
  level: z.enum(["info", "warning"]),
  message: z.string().min(1),
});

export const PluginResolvedAttachmentBundleSchema = z.object({
  title: z.string().min(1),
  subtitle: z.string().min(1).optional(),
  quotedText: z
    .object({
      text: z.string().min(1),
      label: z.string().min(1).optional(),
    })
    .optional(),
  images: z
    .array(PluginResolvedImageAssetSchema)
    .max(PLUGIN_RESOLVED_IMAGE_MAX_COUNT)
    .refine(
      (images) => new Set(images.map((image) => image.id)).size === images.length,
      "Resolved image asset IDs must be unique.",
    ),
  warnings: z.array(PluginResolvedAttachmentWarningSchema).optional(),
  rawFile: PluginFileAttachmentItemSchema.optional(),
});

export const PluginAttachmentSearchPayloadSchema = z.object({
  items: z.array(z.union([PluginFileAttachmentItemSchema, PluginAttachmentItemSchema])),
});

export type PluginAttachmentItem = z.infer<typeof PluginAttachmentItemSchema>;
export type PluginAttachmentSearchPayload = z.infer<typeof PluginAttachmentSearchPayloadSchema>;
export type PluginFileAttachmentItem = z.infer<typeof PluginFileAttachmentItemSchema>;
export type PluginAttachmentResolveInput = z.infer<typeof PluginAttachmentResolveSchema>;
export type PluginResolvedImageAsset = z.infer<typeof PluginResolvedImageAssetSchema>;
export type PluginResolvedAttachmentWarning = z.infer<typeof PluginResolvedAttachmentWarningSchema>;
export type PluginResolvedAttachmentBundle = z.infer<typeof PluginResolvedAttachmentBundleSchema>;
