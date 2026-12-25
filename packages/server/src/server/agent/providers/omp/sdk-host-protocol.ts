import { z } from "zod";
import { ProxyPolicySchema } from "@omp-desktop/protocol/provider-config";
import { AgentSandboxSchema } from "@omp-desktop/protocol/agent-sandbox";

export const OMP_SDK_ROOT_ENV = "OMP_DESKTOP_SDK_ROOT";
export const OMP_SDK_LAUNCH_ENV = "OMP_DESKTOP_SDK_LAUNCH";

export const OMP_SDK_TEAM_WORKER_VERSION = 1;
export const OMP_SDK_TEAM_WORKER_REQUIRED =
  "Team workflow requires an OMP Desktop SDK with Team Worker support";
export const OMP_SDK_TEAM_ACCOUNT_VERSION = 1;
export const OMP_SDK_TEAM_ACCOUNT_REQUIRED =
  "Team Codex account selection requires an updated Desktop OMP SDK";

export const OmpSdkHostLaunchSchema = z
  .object({
    cwd: z.string().min(1),
    sandbox: AgentSandboxSchema.optional(),
    systemPrompt: z.string().optional(),
    modelBridgeExtension: z.string().optional(),
    imageSettingsAdapter: z.string().optional(),
    proxyPolicy: ProxyPolicySchema.optional(),
    protocolMode: z.enum(["rpc", "rpc-ui"]).optional(),
    model: z.string().optional(),
    thinkingOptionId: z.string().optional(),
    session: z.string().optional(),
    noSession: z.boolean().optional(),
    autoTitle: z.boolean().optional(),
    extraArgs: z.array(z.string()).optional(),
    extensions: z.array(z.string()).optional(),
    disallowedTools: z.array(z.string()).optional(),
    configFiles: z.array(z.string()).optional(),
    desktopPluginPrompts: z.boolean().optional(),
    desktopPlanMode: z.boolean().optional(),
    desktopTeamWorker: z.object({ readOnly: z.boolean() }).strict().optional(),
    enableTeamWorkerSpeed: z.literal(true).optional(),
    desktopTeamAccountId: z.int().positive().optional(),
  })
  .strict();

export type OmpSdkHostLaunch = z.infer<typeof OmpSdkHostLaunchSchema>;
