import { describe, expect, it } from "vitest";
import { defaultTeamSetup, TEAM_SETUP_FEATURE_ID } from "@omp-desktop/protocol/agent-team";
import { buildWorkspaceDraftAgentConfig } from "./workspace-draft-agent-config";

describe("workspace-draft-agent-config", () => {
  it("reuses a named Team preset without renaming the session or leaking a Codex account to another provider", () => {
    const setup = { ...defaultTeamSetup(), leadName: "Architect", leadAccountId: "11" };
    const draft = {
      cwd: "/tmp/project",
      featureValues: { workflow_mode: "team", [TEAM_SETUP_FEATURE_ID]: setup },
    };

    const gemini = buildWorkspaceDraftAgentConfig({
      ...draft,
      provider: "antigravity",
      model: "gemini-4-neon",
    });
    expect(gemini.title).toBeUndefined();
    const geminiSetup = gemini.featureValues?.[TEAM_SETUP_FEATURE_ID];
    expect(geminiSetup).toMatchObject({ leadName: "Architect" });
    expect(geminiSetup).not.toHaveProperty("leadAccountId");

    const codex = buildWorkspaceDraftAgentConfig({
      ...draft,
      provider: "omp",
      model: "openai-codex/gpt-5.4",
    });
    expect(codex.title).toBeUndefined();
    expect(codex.featureValues?.[TEAM_SETUP_FEATURE_ID]).toMatchObject({
      leadName: "Architect",
      leadAccountId: "11",
    });
  });
});
