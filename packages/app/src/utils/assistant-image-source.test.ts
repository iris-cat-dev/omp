import { describe, expect, it } from "vitest";

import { decodeMarkdownImageSource } from "@/attachments/utils";
import { createAssistantMarkdownParser } from "./assistant-markdown-parser";
import { resolveAssistantImageSource } from "./assistant-image-source";

describe("resolveAssistantImageSource", () => {
  it("passes through direct image URIs", () => {
    expect(resolveAssistantImageSource({ source: "https://example.com/image.png" })).toEqual({
      kind: "direct",
      uri: "https://example.com/image.png",
    });
    expect(resolveAssistantImageSource({ source: "data:image/png;base64,abc" })).toEqual({
      kind: "direct",
      uri: "data:image/png;base64,abc",
    });
  });

  it("reads the original Unicode filename from a workspace Markdown image", () => {
    const parser = createAssistantMarkdownParser();
    const tokens = parser.parseInline("![preview](<界面/预览 图.png>)", {});
    const src = tokens[0]!.children![0]!.attrGet("src")!;
    expect(
      resolveAssistantImageSource({
        source: decodeMarkdownImageSource(src),
        workspaceRoot: "C:/项目",
      }),
    ).toEqual({ kind: "file_rpc", cwd: "C:/项目", path: "界面/预览 图.png" });
  });

  it("decodes Markdown once without changing raw tool paths or URL structure", () => {
    const workspaceRoot = "C:/repo";
    const resolve = (source: string) =>
      resolveAssistantImageSource({ source: decodeMarkdownImageSource(source), workspaceRoot });
    expect(resolve("img/a%2520b.png")).toMatchObject({ path: "img/a%20b.png" });
    expect(resolve("file:///C:/repo/a%2520b.png")).toMatchObject({ path: "C:/repo/a%20b.png" });
    expect(resolve("C:%5Crepo%5Ca%2520b.png")).toMatchObject({ path: "C:/repo/a%20b.png" });
    expect(resolve("https://example.org/a%20b.png")).toEqual({
      kind: "direct",
      uri: "https://example.org/a%20b.png",
    });
    expect(resolve("%2E%2E%2Fimg%5Ca.png")).toMatchObject({ path: "%2E%2E%2Fimg%5Ca.png" });
    expect(resolveAssistantImageSource({ source: "img/a%20b.png", workspaceRoot })).toMatchObject({
      path: "img/a%20b.png",
    });
  });

  it("uses the workspace root for relative paths", () => {
    expect(
      resolveAssistantImageSource({
        source: "screenshots/output.png",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "/Users/test/project",
      path: "screenshots/output.png",
    });
  });

  it("uses the workspace root for absolute paths inside the workspace", () => {
    expect(
      resolveAssistantImageSource({
        source: "/Users/test/project/screenshots/output.png",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "/Users/test/project",
      path: "/Users/test/project/screenshots/output.png",
    });
  });

  it("falls back to filesystem root for absolute paths outside the workspace", () => {
    expect(
      resolveAssistantImageSource({
        source: "/tmp/paseo-codex-screenshot.png",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "/",
      path: "/tmp/paseo-codex-screenshot.png",
    });
  });

  it("uses the same home-root target as file previews for tilde paths", () => {
    expect(
      resolveAssistantImageSource({
        source: "~/.paseo/screenshots/output.png",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "~",
      path: "~/.paseo/screenshots/output.png",
    });
  });

  it("normalizes file URIs into file RPC requests", () => {
    expect(
      resolveAssistantImageSource({
        source: "file:///tmp/paseo-codex-screenshot.png",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "/",
      path: "/tmp/paseo-codex-screenshot.png",
    });
  });

  it("normalizes markdown-encoded Windows paths into file RPC requests", () => {
    expect(
      resolveAssistantImageSource({
        source: "C:%5CUsers%5Chanse%5CAppData%5CLocal%5CTemp%5Cpaseo-attachments%5Cimage.png",
        workspaceRoot: "C:/Users/hanse/eatingkat",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "C:/",
      path: "C:/Users/hanse/AppData/Local/Temp/paseo-attachments/image.png",
    });
  });

  it("falls back to the drive root for Windows absolute paths", () => {
    expect(
      resolveAssistantImageSource({
        source: "C:/Users/test/Desktop/screenshot.png",
        workspaceRoot: "D:/repo",
      }),
    ).toEqual({
      kind: "file_rpc",
      cwd: "C:/",
      path: "C:/Users/test/Desktop/screenshot.png",
    });
  });
});
