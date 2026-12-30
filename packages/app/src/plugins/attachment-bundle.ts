import {
  PLUGIN_RESOLVED_IMAGE_MAX_BYTES,
  type PluginResolvedAttachmentBundle,
  type PluginResolvedImageAsset,
} from "@omp-desktop/plugin";
import type { AgentModelDefinition } from "@omp-desktop/protocol/agent-types";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import type { AttachmentMetadata, UserComposerAttachment } from "@/attachments/types";

export type SupportedResolvedImageMimeType = PluginResolvedImageAsset["mimeType"];

export type ResolvedImageValidationErrorCode = "empty" | "too_large" | "unsupported_format";

export class ResolvedImageValidationError extends Error {
  readonly code: ResolvedImageValidationErrorCode;
  readonly fileName: string;

  constructor(code: ResolvedImageValidationErrorCode, fileName: string, message: string) {
    super(message);
    this.name = "ResolvedImageValidationError";
    this.code = code;
    this.fileName = fileName;
  }
}

const RESOLVED_IMAGE_EXTENSION_BY_MIME: Record<SupportedResolvedImageMimeType, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

const TRAILING_FILE_EXTENSION_PATTERN = /\.(?=.*[A-Za-z])[A-Za-z0-9]{1,16}$/;

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const GIF87A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;

function matchesBytesAt(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (bytes.length < offset + signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Inspect raw binary headers to verify the real image format.
 * Only PNG, JPEG, GIF (87a/89a), and WebP (RIFF....WEBP) are accepted.
 */
export function detectImageMimeTypeFromBytes(
  bytes: Uint8Array,
): SupportedResolvedImageMimeType | null {
  if (matchesBytesAt(bytes, 0, PNG_SIGNATURE)) {
    return "image/png";
  }
  if (matchesBytesAt(bytes, 0, JPEG_SIGNATURE)) {
    return "image/jpeg";
  }
  if (matchesBytesAt(bytes, 0, GIF87A_SIGNATURE) || matchesBytesAt(bytes, 0, GIF89A_SIGNATURE)) {
    return "image/gif";
  }
  if (matchesBytesAt(bytes, 0, RIFF_SIGNATURE) && matchesBytesAt(bytes, 8, WEBP_SIGNATURE)) {
    return "image/webp";
  }
  return null;
}

export function validateResolvedImageBytes(
  bytes: Uint8Array,
  asset: Pick<PluginResolvedImageAsset, "fileName" | "mimeType">,
): SupportedResolvedImageMimeType {
  if (bytes.byteLength === 0) {
    throw new ResolvedImageValidationError(
      "empty",
      asset.fileName,
      `Image "${asset.fileName}" is empty.`,
    );
  }
  if (bytes.byteLength > PLUGIN_RESOLVED_IMAGE_MAX_BYTES) {
    throw new ResolvedImageValidationError(
      "too_large",
      asset.fileName,
      `Image "${asset.fileName}" exceeds the size limit.`,
    );
  }
  const detected = detectImageMimeTypeFromBytes(bytes);
  if (!detected) {
    throw new ResolvedImageValidationError(
      "unsupported_format",
      asset.fileName,
      `Image "${asset.fileName}" is corrupted or unsupported (PNG/JPEG/GIF/WebP only).`,
    );
  }
  return detected;
}

function stripControlChars(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      result += value[i];
    }
  }
  return result;
}

/**
 * Sanitize a plugin-provided image file name and enforce a controlled extension
 * matching the verified magic-byte MIME type so desktop attachment storage never
 * receives invalid, mismatched, or arbitrary extensions.
 */
export function normalizeResolvedImageFileName(
  fileName: string,
  verifiedMimeType: SupportedResolvedImageMimeType,
): string {
  const controlledExtension = RESOLVED_IMAGE_EXTENSION_BY_MIME[verifiedMimeType];
  const segments = stripControlChars(fileName)
    .split(/[/\\]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  let baseName = (segments[segments.length - 1] ?? "").replace(/^\.+|\.+$/g, "").trim();
  if (TRAILING_FILE_EXTENSION_PATTERN.test(baseName)) {
    baseName = baseName.replace(TRAILING_FILE_EXTENSION_PATTERN, "").replace(/\.+$/g, "").trim();
  }
  if (!baseName) {
    baseName = "image";
  }
  return `${baseName}${controlledExtension}`;
}

export function getDefaultSelectedResolvedImageIds(
  bundle: Pick<PluginResolvedAttachmentBundle, "images">,
): Set<string> {
  const selected = new Set<string>();
  for (const image of bundle.images) {
    if (image.defaultSelected ?? true) {
      selected.add(image.id);
    }
  }
  return selected;
}

export function getNormalizedBundleQuotedText(
  bundle: Pick<PluginResolvedAttachmentBundle, "quotedText">,
): string {
  return bundle.quotedText?.text.trim() ?? "";
}

export function canCommitResolvedBundle(
  bundle: Pick<PluginResolvedAttachmentBundle, "quotedText" | "images">,
  selectedImageIds: ReadonlySet<string>,
): boolean {
  if (getNormalizedBundleQuotedText(bundle).length > 0) {
    return true;
  }
  return bundle.images.some((image) => selectedImageIds.has(image.id));
}

export function formatAttachmentByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function resolveActiveModelSupportsImages(input: {
  modelId: string | null | undefined;
  models: readonly AgentModelDefinition[] | null | undefined;
}): boolean | null {
  const normalizedId = input.modelId?.trim();
  if (!normalizedId || !input.models || input.models.length === 0) {
    return null;
  }
  const matched = input.models.find(
    (model) => model.id === normalizedId || model.aliases?.includes(normalizedId),
  );
  const supportsImages = matched?.metadata?.supportsImages;
  return typeof supportsImages === "boolean" ? supportsImages : null;
}

function defaultCreateQuotedContentId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `plugin-quote-${crypto.randomUUID()}`;
  }
  return `plugin-quote-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface StageResolvedAttachmentBundleInput {
  bundle: PluginResolvedAttachmentBundle;
  selectedImageIds: ReadonlySet<string>;
  readImageBytes: (asset: PluginResolvedImageAsset, signal: AbortSignal) => Promise<Uint8Array>;
  persistImageBytes: (input: {
    bytes: Uint8Array;
    mimeType: SupportedResolvedImageMimeType;
    fileName: string;
  }) => Promise<AttachmentMetadata>;
  deletePersistedImages: (attachments: readonly AttachmentMetadata[]) => Promise<void>;
  retainImageForGc?: (attachmentId: string) => () => void;
  signal: AbortSignal;
  canCommit: () => boolean;
  commitToDraft: (attachments: UserComposerAttachment[]) => void;
  createQuotedContentId?: () => string;
}

export async function stageResolvedAttachmentBundle(
  input: StageResolvedAttachmentBundleInput,
): Promise<UserComposerAttachment[]> {
  const quotedText = getNormalizedBundleQuotedText(input.bundle);
  const selectedImages = input.bundle.images.filter((image) =>
    input.selectedImageIds.has(image.id),
  );
  if (!quotedText && selectedImages.length === 0) {
    throw new Error("Select quoted text or at least one image to add to the draft.");
  }

  const retainImageForGc = input.retainImageForGc ?? retainAttachmentForGarbageCollection;
  const persistedImages: AttachmentMetadata[] = [];
  const gcReleases: Array<() => void> = [];
  try {
    for (const asset of selectedImages) {
      input.signal.throwIfAborted();
      const bytes = await input.readImageBytes(asset, input.signal);
      input.signal.throwIfAborted();
      const verifiedMimeType = validateResolvedImageBytes(bytes, asset);
      const safeFileName = normalizeResolvedImageFileName(asset.fileName, verifiedMimeType);
      const metadata = await input.persistImageBytes({
        bytes,
        mimeType: verifiedMimeType,
        fileName: safeFileName,
      });
      persistedImages.push(metadata);
      // Keep newly persisted images retained against background GC until draft commit or rollback finishes.
      gcReleases.push(retainImageForGc(metadata.id));
      input.signal.throwIfAborted();
    }

    input.signal.throwIfAborted();
    if (!input.canCommit()) {
      throw createAbortError();
    }

    const nextAttachments: UserComposerAttachment[] = [];
    if (quotedText.length > 0) {
      nextAttachments.push({
        kind: "quoted_content",
        id: (input.createQuotedContentId ?? defaultCreateQuotedContentId)(),
        text: quotedText,
      });
    }
    for (const metadata of persistedImages) {
      nextAttachments.push({
        kind: "image",
        metadata,
      });
    }

    input.commitToDraft(nextAttachments);
    return nextAttachments;
  } catch (error) {
    if (persistedImages.length > 0) {
      await input.deletePersistedImages(persistedImages).catch(() => undefined);
    }
    throw error;
  } finally {
    for (const release of gcReleases) {
      release();
    }
  }
}
