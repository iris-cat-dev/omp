import { describe, expect, test } from "vitest";
import { toMcpToolResult } from "./team-mcp-bridge.js";

const published = {
  status: "published",
  filePath: "C:\\screenshots\\login.png",
  mimeType: "image/png",
  alt: "Login QR code",
};
const result = {
  content: [{ type: "text", text: "Published image" }],
  structuredContent: published,
};

describe("Antigravity MCP image results", () => {
  test.each([
    "Published image",
    `Published ${published.filePath}`,
    JSON.stringify({ ...published, status: "rejected" }),
    JSON.stringify({ ...published, filePath: "/tmp/other.png" }),
    `Invalid JSON: ${JSON.stringify(published)}`,
  ])("preserves the original result and adds a readable publication after %s", (text) => {
    const content = [{ type: "text", text }];
    const output = toMcpToolResult({ content, structuredContent: published }, "present_image");
    expect(output.structuredContent).toEqual(published);
    expect(output.content).toMatchObject([{ type: "text", text }, { type: "text" }]);
    const json = output.content[1]!;
    if (json.type !== "text") throw new Error("Missing publication JSON");
    expect(JSON.parse(json.text)).toEqual(published);
  });

  test.each([
    JSON.stringify({ filePath: published.filePath, status: "published" }, null, 2),
    `Published\n${JSON.stringify(published)}`,
  ])("does not duplicate an existing publication: %s", (text) => {
    const input = { ...result, content: [...result.content, { type: "text", text }] };
    expect(toMcpToolResult(input, "present_image")).toEqual(input);
  });

  test.each([result, { ...result, content: [] }])("keeps MCP errors intact: %j", (input) => {
    const error = { ...input, isError: true };
    expect(toMcpToolResult(error, "present_image")).toEqual(error);
  });

  test.each([
    { tool: "other", input: result },
    { tool: undefined, input: result },
    { tool: "other", input: { ...result, content: [] } },
  ])("does not add image data for other tools: %j", ({ input, tool }) => {
    expect(toMcpToolResult(input, tool)).toEqual(input);
  });

  test("keeps ordinary structured-only tools visible to the model", () => {
    const structuredContent = { count: 3 };
    const output = toMcpToolResult({ content: [], structuredContent }, "list_agents");
    const block = output.content[0]!;
    if (block.type !== "text") throw new Error("Missing structured result");
    expect(JSON.parse(block.text)).toEqual(structuredContent);
  });

  test.each([
    { ...published, filePath: " " },
    { ...published, status: "rejected" },
  ])("does not publish incomplete or rejected results: %j", (structuredContent) => {
    const input = { ...result, structuredContent };
    expect(toMcpToolResult(input, "present_image")).toEqual(input);
  });
});
