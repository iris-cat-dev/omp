import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Keep the renderer's bounded replica separate from settings and attachment GC.
const MAX_REPLICA_BYTES = 32 * 1024 * 1024;

export async function readReplicaCache(userData: string): Promise<string | null> {
  try {
    return await readFile(path.join(userData, "replica-cache.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function writeReplicaCache(userData: string, value: unknown): Promise<void> {
  const file = path.join(userData, "replica-cache.json");
  if (value === null) {
    await rm(file, { force: true });
    return;
  }
  if (typeof value !== "string" || Buffer.byteLength(value) > MAX_REPLICA_BYTES) {
    throw new Error("Invalid desktop replica cache payload");
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, value, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
