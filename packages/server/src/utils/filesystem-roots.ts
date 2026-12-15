import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type {
  BlankQueryBehavior,
  DirectorySuggestionPathFormat,
  PathQueryPolicy,
} from "./directory-suggestions.js";
import { expandTilde, isPathInsideRoot } from "./path.js";

const WINDOWS_DRIVE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DEFAULT_DRIVE_PROBE_TIMEOUT_MS = 1_500;

export interface HostFilesystemRoots {
  homePath: string;
  roots: string[];
}

export interface ListFilesystemRootsOptions {
  platform?: NodeJS.Platform;
  homePath?: string;
  isDirectory?: (targetPath: string) => Promise<boolean>;
  probeTimeoutMs?: number;
}

export interface DirectorySuggestionScopeInput {
  cwd?: string;
  query: string;
  homePath?: string;
  platform?: NodeJS.Platform;
}

export interface DirectorySuggestionScope {
  root: string;
  query: string;
  pathFormat: DirectorySuggestionPathFormat;
  pathQueryPolicy: PathQueryPolicy;
  blankQueryBehavior: BlankQueryBehavior;
  rootAliases: string[];
  searchesWorkspace: boolean;
  maxDepth?: number;
}

export function resolveHostHomePath(): string {
  const rawHome = process.env.HOME || homedir();
  return path.resolve(rawHome);
}

export async function listFilesystemRoots(
  options: ListFilesystemRootsOptions = {},
): Promise<string[]> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    return ["/"];
  }

  const homePath = options.homePath ?? resolveHostHomePath();
  const isDirectory = options.isDirectory ?? defaultIsDirectory;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_DRIVE_PROBE_TIMEOUT_MS;

  const candidates = Array.from(WINDOWS_DRIVE_LETTERS, (letter) => `${letter}:\\`);
  const probed = await Promise.all(
    candidates.map((drivePath) => probeDriveRoot(drivePath, isDirectory, probeTimeoutMs)),
  );

  const roots = new Set(probed.filter((drive): drive is string => drive !== null));
  const homeDriveMatch = /^([A-Za-z]):[\\/]/u.exec(homePath.trim());
  if (homeDriveMatch?.[1]) {
    roots.add(`${homeDriveMatch[1].toUpperCase()}:\\`);
  }

  return [...roots].sort((left, right) => left.localeCompare(right));
}

export async function getHostFilesystemRoots(
  options: ListFilesystemRootsOptions = {},
): Promise<HostFilesystemRoots> {
  const homePath = options.homePath ?? resolveHostHomePath();
  const roots = await listFilesystemRoots({ ...options, homePath });
  return { homePath, roots };
}

export function resolveDirectorySuggestionScope(
  input: DirectorySuggestionScopeInput,
): DirectorySuggestionScope {
  const workspaceCwd = input.cwd?.trim();
  if (workspaceCwd) {
    return {
      root: expandTilde(workspaceCwd),
      query: input.query,
      pathFormat: "relative",
      pathQueryPolicy: "slashes",
      blankQueryBehavior: "children",
      rootAliases: [],
      searchesWorkspace: true,
    };
  }

  const platform = input.platform ?? process.platform;
  const platformPath = platform === "win32" ? path.win32 : path.posix;
  const homePath = input.homePath ?? resolveHostHomePath();
  const trimmedQuery = input.query.trim();
  const normalizedQuery =
    platform === "win32" && /^[A-Za-z]:$/u.test(trimmedQuery)
      ? `${trimmedQuery.slice(0, 1).toUpperCase()}:\\`
      : trimmedQuery;

  if (normalizedQuery && platformPath.isAbsolute(normalizedQuery)) {
    const resolvedTarget = platformPath.resolve(normalizedQuery);
    if (!isPathInsideRoot(homePath, resolvedTarget)) {
      const parentDir = platformPath.dirname(resolvedTarget);
      const browsesChildren = /[\\/]$/u.test(normalizedQuery) || parentDir === resolvedTarget;
      if (browsesChildren) {
        return {
          root: resolvedTarget,
          query: "",
          pathFormat: "absolute",
          pathQueryPolicy: "rooted",
          blankQueryBehavior: "children",
          rootAliases: [],
          searchesWorkspace: false,
          maxDepth: 1,
        };
      }
      return {
        root: parentDir,
        query: platformPath.basename(resolvedTarget),
        pathFormat: "absolute",
        pathQueryPolicy: "rooted",
        blankQueryBehavior: "none",
        rootAliases: [],
        searchesWorkspace: false,
        maxDepth: 1,
      };
    }
  }

  return {
    root: homePath,
    query: input.query,
    pathFormat: "absolute",
    pathQueryPolicy: "rooted",
    blankQueryBehavior: "none",
    rootAliases: ["~"],
    searchesWorkspace: false,
  };
}

async function defaultIsDirectory(targetPath: string): Promise<boolean> {
  try {
    const stats = await stat(targetPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

async function probeDriveRoot(
  drivePath: string,
  isDirectory: (targetPath: string) => Promise<boolean>,
  timeoutMs: number,
): Promise<string | null> {
  const { promise: timeoutPromise, resolve } = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => resolve(false), timeoutMs);
  timer.unref?.();
  try {
    const exists = await Promise.race([isDirectory(drivePath).catch(() => false), timeoutPromise]);
    return exists ? drivePath : null;
  } finally {
    clearTimeout(timer);
  }
}
