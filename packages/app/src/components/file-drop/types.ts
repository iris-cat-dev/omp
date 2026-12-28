import type { ImageAttachment } from "@/composer/types";
import type { WorkspaceFileDragPayload } from "@/attachments/workspace-file-drag";

export interface DroppedFileItem {
  kind: "web-file";
  file: File;
}
export interface DroppedFilePathItem {
  kind: "file-path";
  path: string;
}
export interface DroppedDirectoryItem {
  kind: "directory-path";
  path: string;
}
export type DroppedItem = DroppedFileItem | DroppedFilePathItem | DroppedDirectoryItem;

/**
 * What a consumer (e.g. a composer) registers to receive files dropped onto the
 * surrounding FileDropZone. Images that can be attached arrive persisted via `onFiles`;
 * other files and path references arrive via `onGenericFiles`.
 */
export interface FileDropSink {
  /** Fired once before an external drop starts asynchronous file or image work. */
  onExternalDrop?: () => void;
  onFiles: (images: ImageAttachment[]) => void;
  onGenericFiles?: (items: DroppedItem[]) => void;
  onWorkspaceFile?: (payload: WorkspaceFileDragPayload) => void;
}
