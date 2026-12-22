import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { readReplicaCache, writeReplicaCache } from "./replica-cache";

it("keeps the last readable conversation private to its desktop profile after a rejected write", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "desktop-replica-"));
  const other = path.join(root, "other-profile");
  try {
    await mkdir(other);
    const history = JSON.stringify({ hosts: [{ timeline: { agentId: "a" } }] });
    await writeReplicaCache(root, history);
    await writeReplicaCache(other, null);
    expect(await readReplicaCache(other)).toBeNull();
    // Under the character limit but over the 32 MiB UTF-8 limit.
    await expect(writeReplicaCache(root, "界".repeat(12 * 1024 * 1024))).rejects.toThrow();
    expect(await readReplicaCache(root)).toBe(history);
    if (process.platform !== "win32") {
      expect((await stat(path.join(root, "replica-cache.json"))).mode & 0o077).toBe(0);
    }
    await writeReplicaCache(root, null);
    expect(await readReplicaCache(root)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
