import { MAX_FILE_ATTACHMENT_SIZE_BYTES } from "@/attachments/file-types";
import type { DroppedItem } from "./types";

interface DroppedFileSystemEntry {
  isDirectory: boolean;
}

interface DroppedDataTransferItem {
  webkitGetAsEntry?: () => DroppedFileSystemEntry | null;
}

interface CreateDroppedItemsInput {
  files: File[];
  transferItems: readonly DroppedDataTransferItem[];
  getPathForFile?: (file: File) => string;
}

export function createDroppedItems({
  files,
  transferItems,
  getPathForFile,
}: CreateDroppedItemsInput): DroppedItem[] {
  return files.map((file, index) => {
    const isDirectory = transferItems[index]?.webkitGetAsEntry?.()?.isDirectory === true;
    if (getPathForFile && (isDirectory || file.size > MAX_FILE_ATTACHMENT_SIZE_BYTES)) {
      const path = getPathForFile(file);
      if (path.length > 0) {
        return { kind: isDirectory ? "directory-path" : "file-path", path };
      }
    }
    return { kind: "web-file" as const, file };
  });
}
