import { AgentTimelineItemPayloadSchema } from "@omp-desktop/protocol/messages";
import type { AgentTimelineItem } from "../../agent-sdk-types.js";

export const LOCAL_SUBMISSION_ANNOTATION = "desktop-local-submission";
type LocalSubmissionItem = Extract<AgentTimelineItem, { type: "user_message" }>;

export function readLocalSubmission(entry: { type?: string; customType?: unknown; data?: unknown }): LocalSubmissionItem | null {
  if (entry.type !== "custom" || entry.customType !== LOCAL_SUBMISSION_ANNOTATION) return null;
  const item = AgentTimelineItemPayloadSchema.parse(entry.data);
  if (item.type !== "user_message") throw new Error("A local submission annotation must contain a user message");
  return { ...item, rewindStatus: "unavailable" };
}
