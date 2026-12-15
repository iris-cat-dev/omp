import { describe, expect, it, vi } from "vitest";
import {
  getHostFilesystemRoots,
  listFilesystemRoots,
  resolveDirectorySuggestionScope,
} from "./filesystem-roots.js";

describe("filesystem-roots", () => {
  it("returns POSIX root on non-Windows platforms without probing drives", async () => {
    let probed = false;
    const result = await getHostFilesystemRoots({
      platform: "darwin",
      homePath: "/Users/alice",
      isDirectory: async () => {
        probed = true;
        return true;
      },
    });

    expect(probed).toBe(false);
    expect(result).toEqual({
      homePath: "/Users/alice",
      roots: ["/"],
    });
  });

  it("enumerates accessible Windows drive roots and preserves the home drive", async () => {
    const existing = new Set(["D:\\", "E:\\"]);
    const roots = await listFilesystemRoots({
      platform: "win32",
      homePath: "c:\\Users\\Alice",
      isDirectory: async (candidate) => existing.has(candidate),
    });

    expect(roots).toEqual(["C:\\", "D:\\", "E:\\"]);
  });

  it("does not hang when a mapped Windows drive probe stalls", async () => {
    vi.useFakeTimers();
    try {
      const pending = listFilesystemRoots({
        platform: "win32",
        homePath: "C:\\Users\\Alice",
        probeTimeoutMs: 25,
        isDirectory: (candidate) => {
          if (candidate === "C:\\" || candidate === "D:\\") {
            return Promise.resolve(true);
          }
          if (candidate === "Z:\\") {
            return Promise.withResolvers<boolean>().promise;
          }
          return Promise.resolve(false);
        },
      });

      await vi.advanceTimersByTimeAsync(25);
      await expect(pending).resolves.toEqual(["C:\\", "D:\\"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps home-scoped searches unchanged for relative, tilde, and inside-home queries", () => {
    expect(
      resolveDirectorySuggestionScope({
        query: "my-project",
        homePath: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toEqual({
      root: "C:\\Users\\Alice",
      query: "my-project",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "none",
      rootAliases: ["~"],
      searchesWorkspace: false,
    });

    expect(
      resolveDirectorySuggestionScope({
        query: "C:\\Users\\Alice\\dev",
        homePath: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toEqual({
      root: "C:\\Users\\Alice",
      query: "C:\\Users\\Alice\\dev",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "none",
      rootAliases: ["~"],
      searchesWorkspace: false,
    });
  });

  it("scopes absolute outside-home Windows drive queries without whole-drive recursion", () => {
    expect(
      resolveDirectorySuggestionScope({
        query: "d:",
        homePath: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toEqual({
      root: "D:\\",
      query: "",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "children",
      rootAliases: [],
      searchesWorkspace: false,
      maxDepth: 1,
    });

    expect(
      resolveDirectorySuggestionScope({
        query: "D:\\",
        homePath: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toEqual({
      root: "D:\\",
      query: "",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "children",
      rootAliases: [],
      searchesWorkspace: false,
      maxDepth: 1,
    });

    expect(
      resolveDirectorySuggestionScope({
        query: "D:\\Pro",
        homePath: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toEqual({
      root: "D:\\",
      query: "Pro",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "none",
      rootAliases: [],
      searchesWorkspace: false,
      maxDepth: 1,
    });

    expect(
      resolveDirectorySuggestionScope({
        query: "D:\\Projects\\",
        homePath: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toEqual({
      root: "D:\\Projects",
      query: "",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "children",
      rootAliases: [],
      searchesWorkspace: false,
      maxDepth: 1,
    });
  });

  it("scopes absolute outside-home POSIX path queries to one directory level", () => {
    expect(
      resolveDirectorySuggestionScope({
        query: "/Volumes/",
        homePath: "/Users/alice",
        platform: "darwin",
      }),
    ).toEqual({
      root: "/Volumes",
      query: "",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "children",
      rootAliases: [],
      searchesWorkspace: false,
      maxDepth: 1,
    });

    expect(
      resolveDirectorySuggestionScope({
        query: "/opt",
        homePath: "/Users/alice",
        platform: "darwin",
      }),
    ).toEqual({
      root: "/",
      query: "opt",
      pathFormat: "absolute",
      pathQueryPolicy: "rooted",
      blankQueryBehavior: "none",
      rootAliases: [],
      searchesWorkspace: false,
      maxDepth: 1,
    });
  });
});
