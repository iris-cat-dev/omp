const AUDIO_FILE_EXTENSIONS: Record<string, true> = {
  ".aac": true,
  ".aif": true,
  ".aiff": true,
  ".flac": true,
  ".m4a": true,
  ".m4b": true,
  ".mp3": true,
  ".oga": true,
  ".ogg": true,
  ".opus": true,
  ".wav": true,
  ".wma": true,
};

export function isAudioFilePath(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  return dot !== -1 && AUDIO_FILE_EXTENSIONS[filePath.slice(dot).toLowerCase()] === true;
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
