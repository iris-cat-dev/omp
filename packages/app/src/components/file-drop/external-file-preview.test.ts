import { describe, expect, it } from "vitest";
import { readExternalPreviewFile } from "./external-file-preview";

const isCurrent = () => true;

function textFile(bytes: number[]): File {
  return new File([Uint8Array.from(bytes)], "notes.txt");
}

describe("external text preview", () => {
  it("does not guess GBK and can reopen it without replacement characters", async () => {
    const file = textFile([0xd6, 0xd0, 0xce, 0xc4]);
    expect(await readExternalPreviewFile(file, isCurrent)).toEqual({
      status: "error",
      error: "unsupported",
    });
    expect(await readExternalPreviewFile(file, isCurrent, "gb18030")).toEqual({
      status: "ready",
      kind: "text",
      content: "中文",
      encoding: "gb18030",
    });
  });

  it.each([
    ["utf-16le", [0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]],
    ["utf-16be", [0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]],
  ] as const)("automatically decodes a %s BOM without showing it", async (encoding, bytes) => {
    expect(await readExternalPreviewFile(textFile([...bytes]), isCurrent)).toEqual({
      status: "ready",
      kind: "text",
      content: "中文",
      encoding,
    });
  });

  it("accepts a split GBK character in the sample, but rejects an incomplete file tail", async () => {
    const prefix = new Uint8Array(8191).fill(0x61);
    const text = new File([prefix, Uint8Array.of(0xd6, 0xd0)], "notes.txt");
    expect(await readExternalPreviewFile(text, isCurrent, "gb18030")).toMatchObject({
      status: "ready",
      content: "a".repeat(prefix.length) + "中",
    });
    const truncated = new File([text, Uint8Array.of(0xd6)], "notes.txt");
    expect(await readExternalPreviewFile(truncated, isCurrent, "gb18030")).toMatchObject({
      status: "error",
      error: "unsupported",
    });
  });

  it("does not accept NUL bytes just because a single-byte decoder can decode them", async () => {
    expect(
      await readExternalPreviewFile(textFile([0, 0xff, 0]), isCurrent, "windows-1252"),
    ).toMatchObject({
      status: "error",
      error: "unsupported",
    });
  });
});
