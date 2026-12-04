import equal from "fast-deep-equal";
import type { AgentRuntimeRetention } from "@omp-desktop/protocol/runtime-resources";
import type { AgentUsage } from "@omp-desktop/protocol/agent-types";

interface AgentUpdateValue {
  updatedAt: Date | string;
  lastUsage?: AgentUsage;
  lastUsageRetained?: true;
  runtimeRetention?: AgentRuntimeRetention;
}

function timestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

export function acceptAgentDirectoryUpdate<T extends AgentUpdateValue>(
  current: T | undefined,
  incoming: T,
): T {
  if (!current || timestamp(incoming.updatedAt) >= timestamp(current.updatedAt)) return incoming;
  // A cold snapshot cannot be a late live usage update.
  if (
    incoming.lastUsage === undefined ||
    incoming.lastUsageRetained ||
    current.runtimeRetention?.state === "unloaded"
  ) {
    return current;
  }
  if (!current.lastUsageRetained && equal(incoming.lastUsage, current.lastUsage)) return current;
  return { ...current, lastUsage: incoming.lastUsage, lastUsageRetained: undefined };
}
