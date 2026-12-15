import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { isAbsolutePath } from "@/utils/path";
import { extractWindowsDriveRoot, normalizeBrowserDirectoryPath } from "./options";

const WINDOWS_DRIVE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LEGACY_DRIVE_PROBE_TIMEOUT_MS = 1_500;

export interface HostFilesystemRootsData {
  homePath: string | null;
  roots: string[];
}

export type HostFilesystemRootsClient = Pick<
  DaemonClient,
  "getFilesystemRoots" | "getDirectorySuggestions" | "directoryExists"
>;

export async function fetchHostFilesystemRoots(input: {
  client: HostFilesystemRootsClient;
  supportsFilesystemRoots: boolean;
  probeTimeoutMs?: number;
}): Promise<HostFilesystemRootsData> {
  if (input.supportsFilesystemRoots) {
    const payload = await input.client.getFilesystemRoots();
    if (payload.error) {
      throw new Error(payload.error);
    }
    const homePath = payload.homePath.trim()
      ? normalizeBrowserDirectoryPath(payload.homePath)
      : null;
    const roots = normalizeRootList(payload.roots, homePath);
    return { homePath, roots };
  }

  return fetchLegacyHostFilesystemRoots(
    input.client,
    input.probeTimeoutMs ?? LEGACY_DRIVE_PROBE_TIMEOUT_MS,
  );
}

async function fetchLegacyHostFilesystemRoots(
  client: Pick<DaemonClient, "getDirectorySuggestions" | "directoryExists">,
  probeTimeoutMs: number,
): Promise<HostFilesystemRootsData> {
  const home = await client.getDirectorySuggestions({
    query: "~/.",
    matchMode: "suffix",
    includeDirectories: true,
    includeFiles: false,
    limit: 1,
  });
  if (home.error) {
    throw new Error(home.error);
  }

  const entry = home.entries.find(
    (candidate) => candidate.kind === "directory" && isAbsolutePath(candidate.path),
  );
  if (!entry) {
    return { homePath: null, roots: [] };
  }

  const homePath = normalizeBrowserDirectoryPath(entry.path);
  const homeDrive = extractWindowsDriveRoot(homePath);
  if (!homeDrive) {
    return { homePath, roots: ["/"] };
  }

  const candidates = Array.from(WINDOWS_DRIVE_LETTERS, (letter) => `${letter}:\\`);
  const probed = await Promise.all(
    candidates.map((drivePath) => probeLegacyDrive(client, drivePath, probeTimeoutMs)),
  );
  const roots = normalizeRootList(
    probed.filter((drive): drive is string => drive !== null),
    homePath,
  );
  return { homePath, roots };
}

async function probeLegacyDrive(
  client: Pick<DaemonClient, "directoryExists">,
  drivePath: string,
  timeoutMs: number,
): Promise<string | null> {
  const { promise: timeoutPromise, resolve } = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => resolve(false), timeoutMs);
  try {
    const exists = await Promise.race([
      client.directoryExists(drivePath).catch(() => false),
      timeoutPromise,
    ]);
    return exists ? drivePath : null;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeRootList(rawRoots: readonly string[], homePath: string | null): string[] {
  const unique = new Set<string>();
  for (const root of rawRoots) {
    const normalized = normalizeBrowserDirectoryPath(root);
    if (normalized) {
      unique.add(normalized);
    }
  }
  const homeDrive = homePath ? extractWindowsDriveRoot(homePath) : null;
  if (homeDrive) {
    unique.add(homeDrive);
  }
  return [...unique].sort((left, right) => left.localeCompare(right));
}
