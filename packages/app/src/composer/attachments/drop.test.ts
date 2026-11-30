import { describe, expect, it } from "vitest";
import { readDroppedFileAttachments } from "./drop";

describe("composer dropped attachments", () => {
  it("turns non-image browser files into picked files and leaves raster images for image handling", async () => {
    const jsonFile = new File([JSON.stringify({ ok: true })], "config.json", {
      type: "application/json",
    });
    const imageFile = new File([new Uint8Array([0])], "screen.png", { type: "image/png" });

    const { files } = await readDroppedFileAttachments([
      { kind: "web-file", file: jsonFile },
      { kind: "web-file", file: imageFile },
    ]);

    expect(files).toEqual([
      {
        fileName: "config.json",
        mimeType: "application/json",
        bytes: new Uint8Array(await jsonFile.arrayBuffer()),
      },
    ]);
  });

  it("does not read an oversized file without a path or discard its smaller siblings", async () => {
    const oversized = new File([], "large.zip");
    Object.defineProperty(oversized, "size", { value: 50 * 1024 * 1024 + 1 });
    oversized.arrayBuffer = async () => {
      throw new Error("Oversized file must not be read");
    };
    const small = new File(["notes"], "notes.txt", { type: "text/plain" });

    const result = await readDroppedFileAttachments([
      { kind: "web-file", file: oversized },
      { kind: "file-path", path: "/Users/alice/large archive.zip" },
      { kind: "directory-path", path: "/Users/alice/project" },
      { kind: "web-file", file: small },
    ]);

    expect(result).toEqual({
      oversizedFileName: "large.zip",
      files: [
        {
          fileName: "notes.txt",
          mimeType: "text/plain",
          bytes: new TextEncoder().encode("notes"),
        },
      ],
    });
  });
});
