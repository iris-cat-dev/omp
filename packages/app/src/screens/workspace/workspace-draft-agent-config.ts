import type { AgentSessionConfig } from "@omp-desktop/protocol/agent-types";
import {
  isTeamCodexModel,
  TEAM_SETUP_FEATURE_ID,
  TeamSetupSchema,
} from "@omp-desktop/protocol/agent-team";

export function buildWorkspaceDraftAgentConfig(input: {
  provider: AgentSessionConfig["provider"];
  cwd: string;
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
  featureValues?: Record<string, unknown>;
}): AgentSessionConfig {
  // The leader's name belongs to team_setup. A session title would lock native auto-naming.
  let { featureValues } = input;
  const setupValue = featureValues?.[TEAM_SETUP_FEATURE_ID];
  if (
    setupValue !== undefined &&
    (input.provider !== "omp" || !isTeamCodexModel("omp", input.model))
  ) {
    const setup = TeamSetupSchema.safeParse(setupValue).data;
    if (setup?.leadAccountId !== undefined) {
      delete setup.leadAccountId;
      featureValues = { ...featureValues, [TEAM_SETUP_FEATURE_ID]: setup };
    }
  }
  return {
    provider: input.provider,
    cwd: input.cwd,
    ...(input.modeId ? { modeId: input.modeId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
    ...(featureValues && Object.keys(featureValues).length > 0 ? { featureValues } : {}),
  };
}
