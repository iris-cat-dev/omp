const SYSTEM_MEDIA_FILE_EXTENSIONS: Record<string, true> = {
  ".aac": true,
  ".aif": true,
  ".aiff": true,
  ".avi": true,
  ".flac": true,
  ".m4a": true,
  ".m4b": true,
  ".m4v": true,
  ".mkv": true,
  ".mov": true,
  ".mp3": true,
  ".mp4": true,
  ".oga": true,
  ".ogg": true,
  ".opus": true,
  ".wav": true,
  ".webm": true,
  ".wma": true,
};

export function isSystemMediaFilePath(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  return dot !== -1 && SYSTEM_MEDIA_FILE_EXTENSIONS[filePath.slice(dot).toLowerCase()] === true;
}

// Local previews must enforce the same limits before desktop IPC and on file drops.
export const MAX_LOCAL_IMAGE_PREVIEW_BYTES = 16 * 1024 * 1024;
export const MAX_LOCAL_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

/** Formats served directly to the workspace and local image viewers. */
export function imagePreviewMimeTypeForExtension(extension: string): string | undefined {
  switch (extension.toLowerCase()) {
    case ".apng":
      return "image/apng";
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    case ".ico":
      return "image/x-icon";
    case ".jfif":
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml";
    case ".webp":
      return "image/webp";
  }
}

export function stripCwdPrefix(filePath: string, cwd?: string): string {
  if (!cwd || !filePath) {
    return filePath;
  }

  const normalizedCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedPath = filePath.replace(/\\/g, "/");
  const prefix = `${normalizedCwd}/`;

  if (normalizedPath.startsWith(prefix)) {
    return normalizedPath.slice(prefix.length);
  }
  if (normalizedPath === normalizedCwd) {
    return ".";
  }
  return filePath;
}
