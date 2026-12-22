import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { isElectronRuntimeMac } from "@/desktop/host";
import { REPLICA_CACHE_KEY, type ReplicaCacheStorage } from "./index";

const DATABASE_NAME = "omp-desktop-replica-cache";
const STORE_NAME = "key-value";

let databasePromise: Promise<IDBDatabase> | null = null;

// macOS mini-electron's IndexedDB does not survive a process restart.
function useDesktopReplicaFile(key: string): boolean {
  return key === REPLICA_CACHE_KEY && isElectronRuntimeMac();
}

function openDatabase(): Promise<IDBDatabase> {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.addEventListener("upgradeneeded", () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    });
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () =>
      reject(request.error ?? new Error("Failed to open replica cache")),
    );
    request.addEventListener("blocked", () =>
      reject(new Error("Replica cache database upgrade was blocked")),
    );
  });
  return databasePromise;
}

async function getItem(key: string): Promise<string | null> {
  if (useDesktopReplicaFile(key)) return invokeDesktopCommand<string | null>("read_replica_cache");
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
    request.addEventListener("success", () =>
      resolve(typeof request.result === "string" ? request.result : null),
    );
    request.addEventListener("error", () =>
      reject(request.error ?? new Error("Failed to read replica cache")),
    );
  });
}

async function setItem(key: string, value: string): Promise<void> {
  if (useDesktopReplicaFile(key)) return invokeDesktopCommand<void>("write_replica_cache", { value });
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(value, key);
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () =>
      reject(transaction.error ?? new Error("Failed to write replica cache")),
    );
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("Replica cache write was aborted")),
    );
  });
}

async function removeItem(key: string): Promise<void> {
  if (useDesktopReplicaFile(key)) {
    return invokeDesktopCommand<void>("write_replica_cache", { value: null });
  }
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(key);
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () =>
      reject(transaction.error ?? new Error("Failed to remove replica cache")),
    );
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("Replica cache removal was aborted")),
    );
  });
}

export const replicaCacheStorage: ReplicaCacheStorage = { getItem, setItem, removeItem };
