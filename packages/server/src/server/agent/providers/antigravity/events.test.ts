import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ToolCallUpdate } from "@agentclientprotocol/sdk";
import * as QRCode from "qrcode";
import { describe, expect, test } from "vitest";
import { applyToolUpdate, makeToolRows } from "./events.js";
import { toMcpToolResult } from "./team-mcp-bridge.js";

const published = {
  status: "published",
  filePath: "C:\\screenshots\\login.png",
  mimeType: "image/png",
  alt: "Login QR code",
};
const completed = { toolCallId: "qr", status: "completed" } as const;

describe("Antigravity present_image", () => {
  test.each([
    { name: "present_image", rawOutput: published },
    { name: "omp_desktop__present_image", rawOutput: { structuredContent: published } },
    { name: "mcp__omp_desktop__present_image", rawOutput: { details: published } },
    { title: "Present image", rawOutput: { result: published } },
    { title: "MCP Tool present_image", rawOutput: JSON.stringify(published) },
    { title: "MCP Tool omp_team__present_image", rawOutput: { result: JSON.stringify(published) } },
    {
      title: "call_mcp_tool",
      rawInput: { ServerName: "omp_team", ToolName: "present_image" },
      rawOutput: published,
    },
    ...["omp_desktop", "omp_team"].map((ServerName) => ({
      title: "Run call_mcp_tool",
      rawInput: { ServerName, ToolName: "present_image" },
      rawOutput: published,
    })),
  ])("maps published output from ACP: %j", (input) => {
    expect(makeToolRows({ ...completed, ...input })).toMatchObject([
      {
        name: "present_image",
        status: "completed",
        detail: {
          type: "plain_text",
          label: "Presented image",
          text: `Published ${published.filePath}`,
          icon: "sparkles",
          preview: {
            type: "image",
            source: published.filePath,
            mimeType: published.mimeType,
            alt: published.alt,
          },
        },
        metadata: {
          presentedFiles: [{ path: published.filePath, name: "login.png", mimeType: "image/png" }],
          presentedFilesSource: "omp-present-image",
        },
      },
    ]);
  });

  test.each([
    {
      ServerName: "omp_desktop",
      ToolName: "present_image",
      Arguments: { path: "login.png", alt: "Scan here" },
    },
    {
      serverName: "omp_team",
      toolName: "present_image",
      arguments: JSON.stringify({ path: "login.png", alt: "Scan here" }),
    },
  ])("retains wrapped arguments across partial updates: %j", (rawInput) => {
    const running: ToolCallUpdate = {
      toolCallId: "qr",
      name: "call_mcp_tool",
      status: "in_progress",
      rawInput,
    };
    expect(makeToolRows(running)[0]?.detail).toMatchObject({
      label: "Presenting image",
      text: "login.png",
    });
    const tool = applyToolUpdate(running, {
      ...completed,
      rawOutput: JSON.stringify({
        result: { structuredContent: { status: "published", filePath: "/tmp/login.png" } },
      }),
    });
    expect(makeToolRows(tool)[0]).toMatchObject({
      name: "present_image",
      detail: { preview: { source: "/tmp/login.png", alt: "Scan here" } },
      metadata: { presentedFiles: [{ path: "/tmp/login.png", name: "login.png" }] },
    });
  });

  test("keeps each text-only publication when a screenshot is replaced and deleted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-present-image-"));
    try {
      const filePath = join(dir, "login.png");
      const png = await QRCode.toBuffer("test:login");
      await writeFile(filePath, png);
      const options = { sessionId: "first", imageOutputDir: join(dir, "blobs") };
      const tool: ToolCallUpdate = {
        ...completed,
        name: "mcp__omp_team__present_image",
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: `Published\n{malformed}\n${JSON.stringify({ ...published, filePath })}`,
            },
          },
        ],
      };
      const row = makeToolRows(tool, options)[0]!;
      if (row.detail.type !== "plain_text" || row.detail.preview?.type !== "image") {
        throw new Error("Missing inline preview");
      }
      const copy = row.detail.preview.source;
      expect(dirname(copy)).toBe(join(options.imageOutputDir, "generated-images"));
      expect(row.metadata?.presentedFiles).toMatchObject([{ path: filePath, name: "login.png" }]);

      const next = { ...tool, toolCallId: "refresh" };
      const otherSession = { ...options, sessionId: "second" };
      const refreshed = await QRCode.toBuffer("test:refresh");
      await writeFile(filePath, refreshed);
      const refreshRow = makeToolRows(next, options)[0]!;
      if (refreshRow.detail.type !== "plain_text" || refreshRow.detail.preview?.type !== "image") {
        throw new Error("Missing refreshed preview");
      }
      const refreshCopy = refreshRow.detail.preview.source;
      expect(await readFile(refreshCopy)).toEqual(refreshed);
      expect(makeToolRows(tool, otherSession)[0]?.detail).toMatchObject({
        preview: { source: refreshCopy },
      });
      expect(makeToolRows(tool, options)[0]?.detail).toMatchObject({ preview: { source: copy } });
      await rm(filePath);
      const replay = makeToolRows(tool, options)[0]!;
      expect(replay.detail).toMatchObject({ preview: { source: copy, alt: published.alt } });
      expect(await readFile(copy)).toEqual(png);
      expect(makeToolRows(next, options)[0]?.detail).toMatchObject({
        preview: { source: refreshCopy },
      });
      expect(makeToolRows(tool, otherSession)[0]?.detail).toMatchObject({
        preview: { source: refreshCopy },
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test.each(["separate", "joined"])("uses the bridge publication in %s text blocks", (mode) => {
    const stale = { ...published, filePath: "/tmp/older.png" };
    const result = toMcpToolResult(
      {
        content: [{ type: "text", text: JSON.stringify(stale) }],
        structuredContent: published,
      },
      "present_image",
    );
    const texts = result.content.flatMap((item) => (item.type === "text" ? [item.text] : []));
    const [row] = makeToolRows({
      ...completed,
      name: "present_image",
      content: (mode === "joined" ? [texts.join("\n")] : texts).map((text) => ({
        type: "content",
        content: { type: "text", text },
      })),
    });
    expect(row?.detail).toMatchObject({ preview: { source: published.filePath } });
    expect(row?.metadata?.presentedFiles).toMatchObject([{ path: published.filePath }]);
  });

  test.each(["pending", "in_progress", "failed"] as const)(
    "never publishes a %s call",
    (status) => {
      const [row] = makeToolRows({
        ...completed,
        name: "present_image",
        status,
        rawOutput: published,
      });
      expect(row?.status).toBe(status === "failed" ? "failed" : "running");
      expect(row?.detail).not.toHaveProperty("preview");
      expect(row).not.toHaveProperty("metadata.presentedFiles");
    },
  );

  test.each([
    { isError: true },
    { result: { isError: true } },
    JSON.stringify({ isError: true, structuredContent: published }),
    JSON.stringify({ result: { isError: true }, structuredContent: published }),
    { result: JSON.stringify({ isError: true }) },
  ])("does not replay echoed publications after an MCP error: %j", (rawOutput) => {
    const [row] = makeToolRows({
      ...completed,
      name: "present_image",
      rawOutput,
      content: [
        { type: "content", content: { type: "text", text: JSON.stringify(published) } },
        {
          type: "content",
          content: { type: "text", text: `Failed\n${JSON.stringify(published)}` },
        },
      ],
    });
    expect(row?.detail).not.toHaveProperty("preview");
    expect(row).not.toHaveProperty("metadata.presentedFiles");
  });

  test.each([
    { name: "call_mcp_tool", rawInput: { ServerName: "untrusted", ToolName: "present_image" } },
    { name: "call_mcp_tool", rawInput: { ToolName: "present_image" } },
    { title: "Run call_mcp_tool", rawInput: { serverName: "OMP_TEAM", toolName: "present_image" } },
    { name: "evil__present_image" },
    { name: "mcp__thirdparty__present_image" },
    { title: "MCP Tool OMP_DESKTOP__present_image" },
    { name: "evil__present_image", title: "Present image" },
    { name: "present_image", title: "MCP Tool mcp__evil__present_image" },
    { name: "read", title: "Present image" },
    { name: "other.present_image", title: "MCP Tool present_image" },
    { name: "present_image", rawInput: { ServerName: "other" } },
    {
      name: "read",
      title: "Run call_mcp_tool",
      rawInput: { serverName: "omp_team", toolName: "present_image" },
    },
  ])("does not preview or copy files from an untrusted MCP server: %j", async (input) => {
    const dir = await mkdtemp(join(tmpdir(), "agy-untrusted-image-"));
    try {
      const filePath = join(dir, "login.png");
      await writeFile(filePath, await QRCode.toBuffer("test:login"));
      const [row] = makeToolRows(
        { ...completed, ...input, rawOutput: { ...published, filePath } },
        { sessionId: "untrusted", imageOutputDir: join(dir, "blobs") },
      );
      expect(row?.detail).not.toHaveProperty("preview");
      expect(row).not.toHaveProperty("metadata.presentedFiles");
      expect(await readdir(dir)).toEqual(["login.png"]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test.each([
    { name: "read", rawOutput: published },
    {
      name: "call_mcp_tool",
      rawInput: { ServerName: "omp_team", ToolName: "other" },
      rawOutput: published,
    },
    { name: "present_image", rawOutput: { ...published, status: "rejected" } },
    { name: "present_image", rawOutput: { ...published, filePath: " " } },
  ])("does not infer publication from inputs or unrelated output: %j", (input) => {
    const [row] = makeToolRows({ ...completed, rawInput: { path: "login.png" }, ...input });
    expect(row?.detail).not.toHaveProperty("preview");
    expect(row).not.toHaveProperty("metadata.presentedFiles");
  });
});
