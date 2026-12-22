import { MAX_WORKSPACE_FILE_BYTES } from "@omp-desktop/protocol/messages";
import { imagePreviewMimeTypeForExtension } from "@omp-desktop/protocol/path-utils";
import { WORKSPACE_FILE_DRAG_MIME } from "@/attachments/workspace-file-drag";
import {
  decodePreviewText,
  utf16BomEncoding,
  type LegacyTextEncoding,
} from "@/file-pane/text-preview-encoding";

export const EXTERNAL_FILE_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const TEXT_SAMPLE_BYTES = 8 * 1024;

export type ExternalFilePreviewError =
  | "directory"
  | "tooLarge"
  | "imageTooLarge"
  | "unsupported"
  | "unreadable";
export type ExternalFilePreviewItem =
  | { name: string; file: File; error?: never }
  | { name: string; file?: never; error: ExternalFilePreviewError };
export type ExternalFilePreviewResult =
  | { status: "ready"; kind: "text"; content: string; encoding: LegacyTextEncoding | null }
  | { status: "ready"; kind: "image"; blob: Blob }
  | { status: "error"; error: ExternalFilePreviewError; encoding?: LegacyTextEncoding };

export function isExternalFileTransfer(transfer: DataTransfer | null): transfer is DataTransfer {
  if (!transfer) return false;
  const types = new Set(transfer.types);
  return types.has("Files") && !types.has(WORKSPACE_FILE_DRAG_MIME);
}

// Snapshot synchronously during drop: the browser protects DataTransfer after dispatch.
// Entries are used only to identify directories, never to traverse or resolve paths.
export function collectExternalPreviewItems(transfer: DataTransfer): ExternalFilePreviewItem[] {
  const items = Array.from(transfer.items ?? []).filter((item) => item.kind === "file");
  if (items.length === 0) {
    return Array.from(transfer.files).map((file) => ({ name: file.name, file }));
  }
  return items.map((item) => {
    try {
      const entry = item.webkitGetAsEntry?.();
      if (entry?.isDirectory) return { name: entry.name, error: "directory" };
      const file = item.getAsFile();
      return file ? { name: file.name, file } : { name: entry?.name ?? "", error: "unreadable" };
    } catch {
      return { name: "", error: "unreadable" };
    }
  });
}

export async function readExternalPreviewFile(
  file: File,
  isCurrent: () => boolean,
  encodingOverride: LegacyTextEncoding | null = null,
): Promise<ExternalFilePreviewResult | null> {
  if (!isCurrent()) return null;
  try {
    const dot = file.name.lastIndexOf(".");
    const mimeType = dot > 0 ? imagePreviewMimeTypeForExtension(file.name.slice(dot)) : undefined;
    if (mimeType) {
      if (file.size > MAX_WORKSPACE_FILE_BYTES) return { status: "error", error: "imageTooLarge" };
      // The OS can omit or mislabel File.type. Set the decoder MIME without reading or copying bytes.
      const blob = file.type === mimeType ? file : file.slice(0, file.size, mimeType);
      return { status: "ready", kind: "image", blob };
    }
    if (file.size > EXTERNAL_FILE_PREVIEW_MAX_BYTES) return { status: "error", error: "tooLarge" };

    const sample = await file.slice(0, TEXT_SAMPLE_BYTES).arrayBuffer();
    if (!isCurrent()) return null;
    const partial = file.size > TEXT_SAMPLE_BYTES;
    const encoding = encodingOverride ?? utf16BomEncoding(new Uint8Array(sample));
    // A sample may split a character. Still validate the complete file before previewing it.
    const sampledText = decodePreviewText(new Uint8Array(sample), encoding ?? "utf-8", partial);
    if (sampledText !== null && !partial) {
      return { status: "ready", kind: "text", content: sampledText, encoding };
    }
    if (sampledText !== null) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isCurrent()) return null;
      const content = decodePreviewText(bytes, encoding ?? "utf-8");
      if (content !== null) return { status: "ready", kind: "text", content, encoding };
    }
    return encoding
      ? { status: "error", error: "unsupported", encoding }
      : { status: "error", error: "unsupported" };
  } catch {
    return isCurrent() ? { status: "error", error: "unreadable" } : null;
  }
}
