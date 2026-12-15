import { describe, expect, it, vi } from "vitest";
import { fetchHostFilesystemRoots, type HostFilesystemRootsClient } from "./host-roots";

function createClient(
  overrides: Partial<HostFilesystemRootsClient> = {},
): HostFilesystemRootsClient {
  return {
    getFilesystemRoots: vi.fn(async () => ({
      homePath: "C:\\Users\\Alice",
      roots: ["C:\\", "D:\\"],
      error: null,
      requestId: "req-1",
    })),
    getDirectorySuggestions: vi.fn(async () => ({
      directories: [],
      entries: [],
      error: null,
      requestId: "req-2",
    })),
    directoryExists: vi.fn(async () => false),
    ...overrides,
  };
}

describe("fetchHostFilesystemRoots", () => {
  it("uses the daemon filesystem_roots RPC when advertised", async () => {
    const client = createClient({
      getFilesystemRoots: vi.fn(async () => ({
        homePath: "c:\\Users\\Alice\\",
        roots: ["d:/", "c:\\"],
        error: null,
        requestId: "req-roots",
      })),
    });

    await expect(
      fetchHostFilesystemRoots({ client, supportsFilesystemRoots: true }),
    ).resolves.toEqual({
      homePath: "C:\\Users\\Alice",
      roots: ["C:\\", "D:\\"],
    });
    expect(client.getFilesystemRoots).toHaveBeenCalledTimes(1);
    expect(client.directoryExists).not.toHaveBeenCalled();
  });

  it("falls back to resolving home and probing Windows drives on older daemons", async () => {
    vi.useFakeTimers();
    try {
      const existingDrives = new Set(["C:\\", "D:\\", "F:\\"]);
      const client = createClient({
        getDirectorySuggestions: vi.fn(async () => ({
          directories: ["C:\\Users\\Alice"],
          entries: [{ path: "C:\\Users\\Alice", kind: "directory" as const }],
          error: null,
          requestId: "req-home",
        })),
        directoryExists: vi.fn(async (candidate: string) => {
          if (candidate === "Z:\\") {
            return Promise.withResolvers<boolean>().promise;
          }
          if (candidate === "E:\\") {
            throw new Error("EIO: empty drive");
          }
          return existingDrives.has(candidate);
        }),
      });

      const pending = fetchHostFilesystemRoots({
        client,
        supportsFilesystemRoots: false,
        probeTimeoutMs: 25,
      });

      await vi.advanceTimersByTimeAsync(25);
      await expect(pending).resolves.toEqual({
        homePath: "C:\\Users\\Alice",
        roots: ["C:\\", "D:\\", "F:\\"],
      });
      expect(client.getFilesystemRoots).not.toHaveBeenCalled();
      expect(client.directoryExists).toHaveBeenCalledTimes(26);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to POSIX root without probing Windows drives on older Unix daemons", async () => {
    const client = createClient({
      getDirectorySuggestions: vi.fn(async () => ({
        directories: ["/Users/alice"],
        entries: [{ path: "/Users/alice", kind: "directory" as const }],
        error: null,
        requestId: "req-home",
      })),
    });

    await expect(
      fetchHostFilesystemRoots({ client, supportsFilesystemRoots: false }),
    ).resolves.toEqual({
      homePath: "/Users/alice",
      roots: ["/"],
    });
    expect(client.directoryExists).not.toHaveBeenCalled();
  });
});
