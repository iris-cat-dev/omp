import { z } from "zod";

export const AgentBtwTurnSchema = z.object({
  question: z.string(),
  answer: z.string(),
  status: z.enum(["running", "complete", "cancelled", "error", "interrupted"]),
  createdAt: z.number(),
  updatedAt: z.number(),
  error: z.string().optional(),
});

export const AgentBtwRecordSchema = AgentBtwTurnSchema.extend({
  id: z.string(),
  leafId: z.string().nullable(),
  followUps: z.array(AgentBtwTurnSchema).optional(),
});

export const AgentBtwEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("record"), record: AgentBtwRecordSchema }),
  z.object({
    type: z.literal("delta"),
    recordId: z.string(),
    turnIndex: z.int().nonnegative(),
    offset: z.int().nonnegative(),
    delta: z.string(),
  }),
  z.object({ type: z.literal("notice"), message: z.string() }),
]);

export type AgentBtwTurn = z.infer<typeof AgentBtwTurnSchema>;
export type AgentBtwRecord = z.infer<typeof AgentBtwRecordSchema>;
export type AgentBtwEvent = z.infer<typeof AgentBtwEventSchema>;
