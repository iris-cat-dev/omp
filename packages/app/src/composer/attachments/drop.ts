import {
  getMimeTypeFromPath,
  isRasterImageFile,
  MAX_FILE_ATTACHMENT_SIZE_BYTES,
} from "@/attachments/file-types";
import type { PickedFile } from "@/attachments/picked-file";
import type { DroppedItem } from "@/components/file-drop/types";

export async function readDroppedFileAttachments(items: readonly DroppedItem[]): Promise<{
  files: PickedFile[];
  oversizedFileName: string | undefined;
}> {
  const files: PickedFile[] = [];
  let oversizedFileName: string | undefined;
  for (const item of items) {
    if (item.kind !== "web-file" || isRasterImageFile(item.file)) continue;
    const { file } = item;
    if (file.size > MAX_FILE_ATTACHMENT_SIZE_BYTES) {
      oversizedFileName ??= file.name;
      continue;
    }
    files.push({
      fileName: file.name,
      mimeType: file.type || getMimeTypeFromPath(file.name),
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
  }
  return { files, oversizedFileName };
}
