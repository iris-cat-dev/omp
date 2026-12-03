import { serializePaseoToolInputParameters } from "../../tools/paseo-tool-serialization.js";
import type { PaseoToolCatalog } from "../../tools/types.js";
import type { OmpRuntimeSession } from "./runtime.js";
import type { OmpRpcHostToolDefinition } from "./rpc-types.js";
import { HOST_TOOL_ENTRY_POINTS } from "./host-tools-runtime.js";

export {
  abortOmpHostTools,
  clearOmpHostToolState,
  handleOmpHostToolRuntimeEvent,
  waitForOmpHostToolsIdle,
} from "./host-tools-runtime.js";

export function serializeOmpHostTools(
  catalog: PaseoToolCatalog,
  essential = false,
): OmpRpcHostToolDefinition[] {
  return [...catalog.tools.values()].map((tool) => {
    const definition: OmpRpcHostToolDefinition = {
      name: tool.name,
      description: tool.description,
      loadMode:
        essential || Object.hasOwn(HOST_TOOL_ENTRY_POINTS, tool.name)
          ? "essential"
          : "discoverable",
      parameters: serializePaseoToolInputParameters(tool),
    };
    if (tool.title) {
      definition.label = tool.title;
    }
    return definition;
  });
}

export async function setOmpHostTools(
  runtimeSession: OmpRuntimeSession,
  catalog: PaseoToolCatalog | undefined,
  essential = false,
): Promise<string[]> {
  return await runtimeSession.setHostTools(
    catalog ? serializeOmpHostTools(catalog, essential) : [],
  );
}
