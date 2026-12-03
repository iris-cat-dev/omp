import { z } from "zod";
import { waitForLoginShellEnv } from "../../login-shell-env.js";
import { listAvailableEditorTargets, openEditorTarget } from "./registry.js";
import { createEditorTargetRuntime } from "./runtime.js";
import type { EditorTarget, EditorTargetDescriptor, EditorTargetRuntime } from "./target.js";

const EditorTargetLaunchInputSchema = z.object({
  editorId: z.string().trim().min(1),
  workspacePath: z.string().trim().min(1),
  filePath: z.string().trim().min(1).optional(),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
});

export interface EditorTargetIpcHandlers {
  listTargets: () => Promise<EditorTargetDescriptor[]>;
  openTarget: (_event: unknown, payload: unknown) => Promise<void>;
}

export function createEditorTargetIpcHandlers(options: {
  runtime?: EditorTargetRuntime;
  targets?: readonly EditorTarget[];
} = {}): EditorTargetIpcHandlers {
  const runtime = options.runtime ?? createEditorTargetRuntime();
  return {
    listTargets: async () => {
      await waitForLoginShellEnv();
      return listAvailableEditorTargets(runtime, options.targets);
    },
    openTarget: async (_event: unknown, payload: unknown) => {
      await waitForLoginShellEnv();
      const input = EditorTargetLaunchInputSchema.parse(payload);
      await openEditorTarget(input, runtime, options.targets);
    },
  };
}
