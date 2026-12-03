// These SDK internals are reachable through @modelcontextprotocol/sdk's wildcard export,
// not a curated public subpath. Keep that package pinned exactly and re-verify these
// paths on every SDK bump so native host-tool schemas stay byte-compatible.
import {
  normalizeObjectSchema,
  type AnySchema,
  type ZodRawShapeCompat,
} from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";

import type { PaseoToolDefinition } from "./types.js";

export { addModelVisibleStructuredContent } from "./paseo-tool-result.js";

const EMPTY_OBJECT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {},
};

export function serializePaseoToolInputParameters(
  tool: PaseoToolDefinition,
): Record<string, unknown> {
  if(tool.inputJsonSchema)return tool.inputJsonSchema;
  const schema = normalizeObjectSchema(
    tool.inputSchema as AnySchema | ZodRawShapeCompat | undefined,
  );
  return schema
    ? toJsonSchemaCompat(schema, {
        strictUnions: true,
        pipeStrategy: "input",
      })
    : { ...EMPTY_OBJECT_JSON_SCHEMA };
}
