import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ToolCallUpdate } from "@agentclientprotocol/sdk";
import * as QRCode from "qrcode";
import { describe, expect, test } from "vitest";
import { applyToolUpdate, makeToolRows } from "./events.js";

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
    { ToolName: "present_image", Arguments: { path: "login.png", alt: "Scan here" } },
    {
      toolName: "present_image",
      Arguments: JSON.stringify({ path: "login.png", alt: "Scan here" }),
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

  test("replays a text-only ACP result from the private copy after the screenshot is deleted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-present-image-"));
    try {
      const filePath = join(dir, "login.png");
      const png = await QRCode.toBuffer("test:login");
      await writeFile(filePath, png);
      const options = { imageOutputDir: join(dir, "blobs") };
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
      await rm(filePath);
      const replay = makeToolRows(tool, options)[0]!;
      expect(replay.detail).toMatchObject({ preview: { source: copy, alt: published.alt } });
      expect(await readFile(copy)).toEqual(png);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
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
    { name: "read", rawOutput: published },
    { name: "call_mcp_tool", rawInput: { ToolName: "other" }, rawOutput: published },
    { name: "present_image", rawOutput: { ...published, status: "rejected" } },
    { name: "present_image", rawOutput: { ...published, filePath: " " } },
  ])("does not infer publication from inputs or unrelated output: %j", (input) => {
    const [row] = makeToolRows({ ...completed, rawInput: { path: "login.png" }, ...input });
    expect(row?.detail).not.toHaveProperty("preview");
    expect(row).not.toHaveProperty("metadata.presentedFiles");
  });
});
