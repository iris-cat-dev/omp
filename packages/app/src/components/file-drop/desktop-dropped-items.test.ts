import { describe, expect, it, vi } from "vitest";
import { createDroppedItems } from "./desktop-dropped-items";

describe("desktop dropped items", () => {
  it("turns a dropped directory into a direct path item while preserving regular files", () => {
    const directory = new File([], "project");
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    const getPathForFile = vi.fn((item: File) => `/Users/alice/${item.name}`);

    const items = createDroppedItems({
      files: [directory, file],
      transferItems: [
        { webkitGetAsEntry: () => ({ isDirectory: true }) },
        { webkitGetAsEntry: () => ({ isDirectory: false }) },
      ],
      getPathForFile,
    });

    expect(items).toEqual([
      { kind: "directory-path", path: "/Users/alice/project" },
      { kind: "web-file", file },
    ]);
    expect(getPathForFile).toHaveBeenCalledOnce();
    expect(getPathForFile).toHaveBeenCalledWith(directory);
  });

  it("uses native paths only above the attachment limit, for both files and images", () => {
    const atLimit = new File([], "fits.zip");
    const oversized = new File([], "large archive.zip");
    const oversizedImage = new File([], "large.png", { type: "image/png" });
    const noPath = new File([], "browser.zip");
    Object.defineProperty(atLimit, "size", { value: 50 * 1024 * 1024 });
    for (const file of [oversized, oversizedImage, noPath]) {
      Object.defineProperty(file, "size", { value: atLimit.size + 1 });
    }

    expect(
      createDroppedItems({
        files: [atLimit, oversized, oversizedImage, noPath],
        transferItems: [],
        getPathForFile: (file) => (file === noPath ? "" : `/Users/alice/${file.name}`),
      }),
    ).toEqual([
      { kind: "web-file", file: atLimit },
      { kind: "file-path", path: "/Users/alice/large archive.zip" },
      { kind: "file-path", path: "/Users/alice/large.png" },
      { kind: "web-file", file: noPath },
    ]);
  });

  it("falls back to a web file when no desktop path bridge is available", () => {
    const directory = new File([], "project");

    expect(
      createDroppedItems({
        files: [directory],
        transferItems: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }],
      }),
    ).toEqual([{ kind: "web-file", file: directory }]);
  });
});
