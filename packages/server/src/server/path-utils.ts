import { homedir } from "node:os";
import { isAbsolute, posix, resolve, win32 } from "node:path";

export function assertAbsolutePath(cwd: string): void {
  if (!posix.isAbsolute(cwd) && !win32.isAbsolute(cwd)) {
    throw new Error("cwd must be absolute path");
  }
}

function hasHomePrefix(value: string): boolean {
  return value === "~" || value.startsWith("~/");
}

export function expandUserPath(value: string): string {
  const trimmed = value.trim();
  if (hasHomePrefix(trimmed)) {
    return resolve(homedir(), trimmed.slice(2));
  }
  return resolve(trimmed);
}

export function resolvePathFromBase(baseCwd: string, requestedPath: string): string {
  return resolveFilePathFromBase(baseCwd, requestedPath.trim());
}

// Explorer entries come from the filesystem, not a user input field.
export function resolveFilePathFromBase(baseCwd: string, filePath: string): string {
  if (hasHomePrefix(filePath)) return resolve(homedir(), filePath.slice(2));
  return isAbsolute(filePath) ? resolve(filePath) : resolve(baseCwd, filePath);
}

export function isSameOrDescendantPath(basePath: string, candidatePath: string): boolean {
  let normalizedBase = basePath.replace(/\\/g, "/").replace(/\/$/, "");
  let normalizedCandidate = candidatePath.replace(/\\/g, "/").replace(/\/$/, "");

  if (/^[a-zA-Z]:\//.test(normalizedBase) || /^[a-zA-Z]:\//.test(normalizedCandidate)) {
    normalizedBase = normalizedBase.toLowerCase();
    normalizedCandidate = normalizedCandidate.toLowerCase();
  }

  return (
    normalizedCandidate === normalizedBase || normalizedCandidate.startsWith(normalizedBase + "/")
  );
}
