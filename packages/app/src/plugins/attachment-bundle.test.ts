import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
  type PluginResolvedAttachmentBundle,
} from "@omp-desktop/plugin";
import { collectRetainedAttachmentIds } from "@/attachments/gc-retention";
import {
  deleteAttachments,
  garbageCollectAttachments,
  persistAttachmentFromBytes,
} from "@/attachments/service";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import type {
  AttachmentMetadata,
  AttachmentStore,
  UserComposerAttachment,
} from "@/attachments/types";
import { getFileExtensionFromName } from "@/attachments/utils";
import {
  canCommitResolvedBundle,
  detectImageMimeTypeFromBytes,
  getDefaultSelectedResolvedImageIds,
  normalizeResolvedImageFileName,
  resolveActiveModelSupportsImages,
  ResolvedImageValidationError,
  stageResolvedAttachmentBundle,
  validateResolvedImageBytes,
} from "./attachment-bundle";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF89A_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const GIF87A_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
]);

function makeMetadata(id: string, mimeType: string, fileName: string): AttachmentMetadata {
  return {
    id,
    mimeType,
    storageType: "desktop-file",
    storageKey: `/tmp/desktop-attachments/${id}`,
    fileName,
    byteSize: 16,
    createdAt: 1_700_000_000_000,
  };
}

describe("image magic-byte validation", () => {
  it("detects PNG, JPEG, GIF87a/89a, and WebP signatures", () => {
    expect(detectImageMimeTypeFromBytes(PNG_BYTES)).toBe("image/png");
    expect(detectImageMimeTypeFromBytes(JPEG_BYTES)).toBe("image/jpeg");
    expect(detectImageMimeTypeFromBytes(GIF89A_BYTES)).toBe("image/gif");
    expect(detectImageMimeTypeFromBytes(GIF87A_BYTES)).toBe("image/gif");
    expect(detectImageMimeTypeFromBytes(WEBP_BYTES)).toBe("image/webp");
  });

  it("uses detected real image mime type when declared mime differs among valid images", () => {
    expect(
      validateResolvedImageBytes(PNG_BYTES, { fileName: "photo.jpg", mimeType: "image/jpeg" }),
    ).toBe("image/png");
  });

  it("rejects empty, fake, truncated, non-image, and oversized payloads", () => {
    const encoder = new TextEncoder();
    const cases: Array<[string, Uint8Array]> = [
      ["empty", new Uint8Array(0)],
      ["plain text", encoder.encode("not an image")],
      ["html", encoder.encode("<html><body>fake</body></html>")],
      ["svg", encoder.encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>")],
      ["zip archive", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])],
      ["truncated png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
      [
        "non-webp riff",
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]),
      ],
    ];
    for (const [label, bytes] of cases) {
      expect(detectImageMimeTypeFromBytes(bytes), label).toBeNull();
      expect(() =>
        validateResolvedImageBytes(bytes, { fileName: `${label}.png`, mimeType: "image/png" }),
      ).toThrow(/empty|corrupted|not a supported/i);
    }

    const oversized = new Uint8Array(PLUGIN_RESOLVED_IMAGE_MAX_BYTES + 1);
    oversized.set(PNG_BYTES, 0);
    expect(() =>
      validateResolvedImageBytes(oversized, { fileName: "huge.png", mimeType: "image/png" }),
    ).toThrow(ResolvedImageValidationError);
  });
});

describe("normalizeResolvedImageFileName", () => {
  const DESKTOP_EXTENSION_PATTERN = /^\.[A-Za-z0-9]{1,16}$/;

  it.each([
    ["微信截图 2026.12.28 (1)", "image/png", "微信截图 2026.12.28 (1).png", ".png"],
    ["微信截图 2026.12.28", "image/png", "微信截图 2026.12.28.png", ".png"],
    ["no-extension", "image/webp", "no-extension.webp", ".webp"],
    ["photo.jpg", "image/png", "photo.png", ".png"],
    ["raw.dat", "image/png", "raw.png", ".png"],
    ["payload.exe", "image/png", "payload.png", ".png"],
    ["../../dir\\sub/pic.jpeg", "image/jpeg", "pic.jpg", ".jpg"],
    ["bad\u0000name\u001f.gif", "image/gif", "badname.gif", ".gif"],
    ["", "image/png", "image.png", ".png"],
    ["///...", "image/jpeg", "image.jpg", ".jpg"],
  ] as const)(
    "normalizes %s with verified mime %s -> %s",
    (rawName, verifiedMime, expectedFileName, expectedExt) => {
      const normalized = normalizeResolvedImageFileName(rawName, verifiedMime);
      expect(normalized).toBe(expectedFileName);
      const extractedExt = getFileExtensionFromName(normalized);
      expect(extractedExt).toBe(expectedExt);
      expect(DESKTOP_EXTENSION_PATTERN.test(extractedExt)).toBe(true);
    },
  );
});

describe("stageResolvedAttachmentBundle", () => {
  const sampleBundle: PluginResolvedAttachmentBundle = {
    title: "聊天记录导出",
    subtitle: "2 张图片",
    quotedText: { text: "  请帮我看一下这两张报错截图  ", label: "聊天正文" },
    images: [
      {
        id: "img-1",
        fileName: "screen-1.png",
        mimeType: "image/png",
        size: PNG_BYTES.byteLength,
        width: 800,
        height: 600,
        defaultSelected: true,
      },
      {
        id: "img-2",
        fileName: "screen-2.jpg",
        mimeType: "image/jpeg",
        size: JPEG_BYTES.byteLength,
        defaultSelected: true,
      },
      {
        id: "img-3",
        fileName: "unselected.webp",
        mimeType: "image/webp",
        size: WEBP_BYTES.byteLength,
        defaultSelected: false,
      },
    ],
  };

  it("atomically appends quoted_content and ordered images while preserving existing draft state", async () => {
    const existingImage = makeMetadata("existing-img", "image/png", "existing.png");
    let draft: { text: string; attachments: UserComposerAttachment[] } = {
      text: "已输入的问题",
      attachments: [{ kind: "image", metadata: existingImage }],
    };

    const readOrder: string[] = [];
    const readImageBytes = vi.fn(async (asset: { id: string }) => {
      readOrder.push(asset.id);
      return asset.id === "img-1" ? PNG_BYTES : JPEG_BYTES;
    });
    const persistImageBytes = vi.fn(
      async (input: { bytes: Uint8Array; mimeType: string; fileName: string }) =>
        makeMetadata(`persisted-${input.fileName}`, input.mimeType, input.fileName),
    );
    const deletePersistedImages = vi.fn(async () => {});
    const commitToDraft = vi.fn((added: UserComposerAttachment[]) => {
      draft = {
        ...draft,
        attachments: [...draft.attachments, ...added],
      };
    });

    const selected = getDefaultSelectedResolvedImageIds(sampleBundle);
    expect([...selected]).toEqual(["img-1", "img-2"]);
    expect(canCommitResolvedBundle(sampleBundle, selected)).toBe(true);

    await stageResolvedAttachmentBundle({
      bundle: sampleBundle,
      selectedImageIds: selected,
      readImageBytes,
      persistImageBytes,
      deletePersistedImages,
      signal: new AbortController().signal,
      canCommit: () => true,
      commitToDraft,
      createQuotedContentId: () => "quote-1",
    });

    expect(readOrder).toEqual(["img-1", "img-2"]);
    expect(commitToDraft).toHaveBeenCalledTimes(1);
    expect(deletePersistedImages).not.toHaveBeenCalled();
    expect(draft.text).toBe("已输入的问题");
    expect(draft.attachments).toEqual([
      { kind: "image", metadata: existingImage },
      { kind: "quoted_content", id: "quote-1", text: "请帮我看一下这两张报错截图" },
      {
        kind: "image",
        metadata: makeMetadata("persisted-screen-1.png", "image/png", "screen-1.png"),
      },
      {
        kind: "image",
        metadata: makeMetadata("persisted-screen-2.jpg", "image/jpeg", "screen-2.jpg"),
      },
    ]);
  });

  it("cleans up newly persisted images and leaves draft untouched when a later image is corrupted", async () => {
    const existingImage = makeMetadata("existing-img", "image/png", "existing.png");
    const initialAttachments: UserComposerAttachment[] = [
      { kind: "image", metadata: existingImage },
    ];
    let currentAttachments = initialAttachments;

    const persistedFirst = makeMetadata("temp-1", "image/png", "screen-1.png");
    const persistImageBytes = vi.fn().mockResolvedValueOnce(persistedFirst);
    const deletePersistedImages = vi.fn(async () => {});
    const commitToDraft = vi.fn((added: UserComposerAttachment[]) => {
      currentAttachments = [...currentAttachments, ...added];
    });

    await expect(
      stageResolvedAttachmentBundle({
        bundle: sampleBundle,
        selectedImageIds: new Set(["img-1", "img-2"]),
        readImageBytes: async (asset) =>
          asset.id === "img-1" ? PNG_BYTES : new TextEncoder().encode("corrupted-data"),
        persistImageBytes,
        deletePersistedImages,
        signal: new AbortController().signal,
        canCommit: () => true,
        commitToDraft,
      }),
    ).rejects.toThrow(/corrupted|not a supported/i);

    expect(commitToDraft).not.toHaveBeenCalled();
    expect(deletePersistedImages).toHaveBeenCalledTimes(1);
    expect(deletePersistedImages).toHaveBeenCalledWith([persistedFirst]);
    expect(currentAttachments).toBe(initialAttachments);
  });

  it("cleans up newly persisted images when aborted or target draft switches before commit", async () => {
    const controller = new AbortController();
    const persistedFirst = makeMetadata("temp-abort-1", "image/png", "screen-1.png");
    const deletePersistedImages = vi.fn(async () => {});
    const commitToDraft = vi.fn();

    await expect(
      stageResolvedAttachmentBundle({
        bundle: sampleBundle,
        selectedImageIds: new Set(["img-1"]),
        readImageBytes: async () => PNG_BYTES,
        persistImageBytes: async () => {
          controller.abort();
          return persistedFirst;
        },
        deletePersistedImages,
        signal: controller.signal,
        canCommit: () => false,
        commitToDraft,
      }),
    ).rejects.toThrow();

    expect(commitToDraft).not.toHaveBeenCalled();
    expect(deletePersistedImages).toHaveBeenCalledWith([persistedFirst]);
  });

  it("normalizes mismatched or unsafe file names to verified magic-byte extensions before persisting", async () => {
    const bundle: PluginResolvedAttachmentBundle = {
      title: "文件名清洗测试",
      images: [
        {
          id: "img-date",
          fileName: "微信截图 2026.12.28 (1)",
          mimeType: "image/png",
          size: PNG_BYTES.byteLength,
        },
        {
          id: "img-exe",
          fileName: "payload.exe",
          mimeType: "image/jpeg",
          size: PNG_BYTES.byteLength,
        },
      ],
    };
    const persistedNames: Array<{ fileName: string; mimeType: string }> = [];
    const persistImageBytes = vi.fn(
      async (input: { bytes: Uint8Array; mimeType: string; fileName: string }) => {
        persistedNames.push({ fileName: input.fileName, mimeType: input.mimeType });
        return makeMetadata(`id-${persistedNames.length}`, input.mimeType, input.fileName);
      },
    );

    await stageResolvedAttachmentBundle({
      bundle,
      selectedImageIds: new Set(["img-date", "img-exe"]),
      readImageBytes: async () => PNG_BYTES,
      persistImageBytes,
      deletePersistedImages: async () => {},
      signal: new AbortController().signal,
      canCommit: () => true,
      commitToDraft: () => {},
    });

    expect(persistedNames).toEqual([
      { fileName: "微信截图 2026.12.28 (1).png", mimeType: "image/png" },
      { fileName: "payload.png", mimeType: "image/png" },
    ]);
  });
});

describe("GC retention during multi-image staging", () => {
  afterEach(() => {
    __setAttachmentStoreForTests(null);
  });

  function createMemoryAttachmentStore() {
    const saved = new Map<string, AttachmentMetadata>();
    const gcSnapshots: Array<ReadonlySet<string>> = [];
    let seq = 0;
    const store: AttachmentStore = {
      storageType: "desktop-file",
      async save(input) {
        const id = input.id ?? `staged-img-${++seq}`;
        const metadata = makeMetadata(
          id,
          input.mimeType ?? "image/png",
          input.fileName ?? `${id}.png`,
        );
        saved.set(id, metadata);
        return metadata;
      },
      async encodeBase64() {
        return "";
      },
      async resolvePreviewUrl({ attachment }) {
        return attachment.storageKey;
      },
      async delete({ attachment }) {
        saved.delete(attachment.id);
      },
      async garbageCollect({ referencedIds }) {
        gcSnapshots.push(new Set(referencedIds));
        for (const id of saved.keys()) {
          if (!referencedIds.has(id)) {
            saved.delete(id);
          }
        }
      },
    };
    return { store, saved, gcSnapshots };
  }

  const twoImageBundle: PluginResolvedAttachmentBundle = {
    title: "双图 GC 保护测试",
    images: [
      { id: "img-1", fileName: "first.png", mimeType: "image/png", size: PNG_BYTES.byteLength },
      { id: "img-2", fileName: "second.jpg", mimeType: "image/jpeg", size: JPEG_BYTES.byteLength },
    ],
  };

  it("protects persisted images from background GC until commit and releases retention after commit", async () => {
    const { store, saved, gcSnapshots } = createMemoryAttachmentStore();
    __setAttachmentStoreForTests(store);

    const secondReadStarted = Promise.withResolvers<void>();
    const releaseSecondRead = Promise.withResolvers<Uint8Array>();

    const stagingPromise = stageResolvedAttachmentBundle({
      bundle: twoImageBundle,
      selectedImageIds: new Set(["img-1", "img-2"]),
      readImageBytes: async (asset) => {
        if (asset.id === "img-1") {
          return PNG_BYTES;
        }
        secondReadStarted.resolve();
        return await releaseSecondRead.promise;
      },
      persistImageBytes: ({ bytes, mimeType, fileName }) =>
        persistAttachmentFromBytes({ bytes, mimeType, fileName }),
      deletePersistedImages: deleteAttachments,
      signal: new AbortController().signal,
      canCommit: () => true,
      commitToDraft: () => {},
    });

    await secondReadStarted.promise;
    expect(saved.has("staged-img-1")).toBe(true);
    expect(collectRetainedAttachmentIds().has("staged-img-1")).toBe(true);

    // Trigger GC while image #1 is persisted and image #2 is still reading.
    await garbageCollectAttachments({ referencedIds: new Set() });
    expect(gcSnapshots).toHaveLength(1);
    expect(gcSnapshots[0]?.has("staged-img-1")).toBe(true);
    expect(saved.has("staged-img-1")).toBe(true);

    releaseSecondRead.resolve(JPEG_BYTES);
    const committed = await stagingPromise;
    expect(committed).toHaveLength(2);
    expect(collectRetainedAttachmentIds().size).toBe(0);
  });

  it("releases GC retention and deletes persisted images when a later image fails", async () => {
    const { store, saved } = createMemoryAttachmentStore();
    __setAttachmentStoreForTests(store);

    const secondReadStarted = Promise.withResolvers<void>();
    const failSecondRead = Promise.withResolvers<Uint8Array>();

    const stagingPromise = stageResolvedAttachmentBundle({
      bundle: twoImageBundle,
      selectedImageIds: new Set(["img-1", "img-2"]),
      readImageBytes: async (asset) => {
        if (asset.id === "img-1") {
          return PNG_BYTES;
        }
        secondReadStarted.resolve();
        return await failSecondRead.promise;
      },
      persistImageBytes: ({ bytes, mimeType, fileName }) =>
        persistAttachmentFromBytes({ bytes, mimeType, fileName }),
      deletePersistedImages: deleteAttachments,
      signal: new AbortController().signal,
      canCommit: () => true,
      commitToDraft: () => {},
    });

    await secondReadStarted.promise;
    await garbageCollectAttachments({ referencedIds: new Set() });
    expect(saved.has("staged-img-1")).toBe(true);

    failSecondRead.reject(new Error("read failed"));
    await expect(stagingPromise).rejects.toThrow("read failed");
    expect(saved.has("staged-img-1")).toBe(false);
    expect(collectRetainedAttachmentIds().size).toBe(0);
  });
});

describe("resolveActiveModelSupportsImages", () => {
  it("returns explicit boolean capability and null when unknown", () => {
    const models = [
      {
        provider: "omp" as const,
        id: "text-only-1",
        aliases: ["text-alias"],
        label: "Text Only",
        metadata: { supportsImages: false },
      },
      {
        provider: "omp" as const,
        id: "vision-1",
        label: "Vision",
        metadata: { supportsImages: true },
      },
      {
        provider: "omp" as const,
        id: "unknown-1",
        label: "Unknown",
      },
    ];
    expect(resolveActiveModelSupportsImages({ modelId: "text-only-1", models })).toBe(false);
    expect(resolveActiveModelSupportsImages({ modelId: "text-alias", models })).toBe(false);
    expect(resolveActiveModelSupportsImages({ modelId: "vision-1", models })).toBe(true);
    expect(resolveActiveModelSupportsImages({ modelId: "unknown-1", models })).toBeNull();
    expect(resolveActiveModelSupportsImages({ modelId: null, models })).toBeNull();
  });
});
