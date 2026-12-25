import { z } from "zod";

export const LOCAL_MODEL_PROVIDER = "desktop-local";
export const LOCAL_MODEL_MAX_REQUEST_BYTES = 32 * 1024 * 1024;
export const LOCAL_MODEL_OWNER_CONFLICT = "local_model_owner_conflict";
// A detached source is gone until explicitly reattached, not a retryable upstream outage.
export const LOCAL_MODEL_UNAVAILABLE_STATUS = 410;

export const LocalModelProtectionSchema = z.strictObject({
  defaultProtectAll: z.boolean(),
  protectedServerIds: z.array(z.string().trim().min(1)),
});
export type LocalModelProtection = z.infer<typeof LocalModelProtectionSchema>;
export const LocalModelProtectionWriteSchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  protection: LocalModelProtectionSchema,
});
export type LocalModelProtectionWrite = z.infer<typeof LocalModelProtectionWriteSchema>;
export interface LocalModelProtectionSnapshot {
  revision: number;
  // Only a missing desktop file falls back to the legacy renderer record.
  raw: string | null;
}
export interface LocalModelProtectionResult {
  committed: boolean;
  snapshot: LocalModelProtectionSnapshot;
}

// Deliberately omit URLs, headers, account identities and credential-shaped model fields.
export const LocalModelSchema = z.object({
  provider: z.string().min(1).max(255),
  id: z.string().min(1).max(2048),
  name: z.string().max(2048).optional(),
  api: z.string().min(1).max(255),
  reasoning: z.boolean().optional(),
  input: z.array(z.enum(["text", "image"])).optional(),
  contextWindow: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  thinking: z
    .object({
      mode: z.string().optional(),
      efforts: z.array(z.string()).optional(),
      defaultLevel: z.string().optional(),
      effortMap: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  cost: z
    .object({
      input: z.number().nonnegative(),
      output: z.number().nonnegative(),
      cacheRead: z.number().nonnegative(),
      cacheWrite: z.number().nonnegative(),
    })
    .optional(),
  serviceTiers: z.array(z.string()).optional(),
});
export type LocalModel = z.infer<typeof LocalModelSchema>;
export const LocalModelCatalogSchema = z.array(LocalModelSchema).max(10_000);

export const LocalModelInferenceRequestSchema = z.object({
  modelId: z.string().min(1).max(2318),
  context: z
    .object({
      systemPrompt: z.array(z.string()).optional(),
      messages: z.array(z.unknown()),
      tools: z.array(z.unknown()).optional(),
    })
    .passthrough(),
  options: z.record(z.string(), z.unknown()).optional(),
  stream: z.literal(true).default(true),
});
export type LocalModelInferenceRequest = z.infer<typeof LocalModelInferenceRequestSchema>;

export const LocalModelStreamFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("headers"),
    status: z.number().int().min(100).max(599),
    contentType: z.string().max(255),
  }),
  z.object({ type: z.literal("chunk"), data: z.string().max(128 * 1024) }),
  z.object({ type: z.literal("end") }),
  z.object({ type: z.literal("error"), message: z.string().max(4096) }),
]);
export type LocalModelStreamFrame = z.infer<typeof LocalModelStreamFrameSchema>;
