import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import {
  QUICK_ACTION_AUTH_POLICY_VERSION,
  QUICK_ACTION_DEFAULT_DIAGNOSTIC_PROMPT,
  type ActionModel,
} from "@omp-desktop/protocol/quick-actions";
import { readValidatedJson } from "@/storage/validated-storage";

export const QUICK_ACTION_AUTH_STORAGE_KEY = "@omp-desktop:quick-action-authorizations";
const MAX_STORED_AUTHORIZATIONS = 500;

export interface QuickActionAuthFingerprint {
  serverId: string;
  projectId: string;
  workspaceId: string;
  cwd: string;
  id: string;
  revision: string;
  provider: string;
  model: string;
  thinkingOptionId: string | null;
  defaultPromptHash: string;
  policyVersion: number;
}

const StoredAuthorizationsSchema = z.strictObject({
  version: z.literal(1),
  fingerprints: z.array(z.string()),
});

function fnv1aHex(input: string): string {
  let hash1 = 0x811c9dc5;
  let hash2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    hash1 ^= code;
    hash1 = Math.imul(hash1, 0x01000193);
    hash2 ^= code + ((i + 1) & 0xff);
    hash2 = Math.imul(hash2, 0x01000193);
  }
  return `${(hash1 >>> 0).toString(16).padStart(8, "0")}${(hash2 >>> 0).toString(16).padStart(8, "0")}`;
}

export const DEFAULT_DIAGNOSTIC_PROMPT_HASH = fnv1aHex(QUICK_ACTION_DEFAULT_DIAGNOSTIC_PROMPT);

export function buildQuickActionAuthFingerprint(input: {
  serverId: string;
  projectId: string;
  workspaceId: string;
  cwd: string;
  id: string;
  revision: string;
  selection: ActionModel;
  isDefaultDiagnosis: boolean;
}): QuickActionAuthFingerprint {
  return {
    serverId: input.serverId,
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    cwd: input.cwd,
    id: input.id,
    revision: input.revision,
    provider: input.selection.provider,
    model: input.selection.model,
    thinkingOptionId: input.selection.thinkingOptionId ?? null,
    defaultPromptHash: input.isDefaultDiagnosis ? DEFAULT_DIAGNOSTIC_PROMPT_HASH : "",
    policyVersion: QUICK_ACTION_AUTH_POLICY_VERSION,
  };
}

export function serializeQuickActionAuthFingerprint(
  fingerprint: QuickActionAuthFingerprint,
): string {
  return fnv1aHex(
    JSON.stringify([
      fingerprint.policyVersion,
      fingerprint.serverId,
      fingerprint.projectId,
      fingerprint.workspaceId,
      fingerprint.cwd,
      fingerprint.id,
      fingerprint.revision,
      fingerprint.provider,
      fingerprint.model,
      fingerprint.thinkingOptionId,
      fingerprint.defaultPromptHash,
    ]),
  );
}

export interface QuickActionAuthorizationStorage {
  readKeys(): Promise<string[]>;
  writeKeys(keys: string[]): Promise<void>;
}

class AsyncStorageQuickActionAuthorizationStorage implements QuickActionAuthorizationStorage {
  async readKeys(): Promise<string[]> {
    const parsed = await readValidatedJson(
      AsyncStorage,
      QUICK_ACTION_AUTH_STORAGE_KEY,
      StoredAuthorizationsSchema,
    );
    return parsed?.fingerprints ?? [];
  }

  async writeKeys(keys: string[]): Promise<void> {
    await AsyncStorage.setItem(
      QUICK_ACTION_AUTH_STORAGE_KEY,
      JSON.stringify({ version: 1, fingerprints: keys }),
    );
  }
}

export class QuickActionAuthorizationStore {
  private loaded: Set<string> | null = null;
  private loadPromise: Promise<Set<string>> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly storage: QuickActionAuthorizationStorage) {}

  private async ensureLoaded(): Promise<Set<string>> {
    if (this.loaded) return this.loaded;
    this.loadPromise ??= this.storage.readKeys().then((keys) => {
      const set = new Set(keys);
      this.loaded = set;
      return set;
    });
    return this.loadPromise;
  }

  async isAuthorized(fingerprint: QuickActionAuthFingerprint): Promise<boolean> {
    const set = await this.ensureLoaded();
    return set.has(serializeQuickActionAuthFingerprint(fingerprint));
  }

  async remember(fingerprint: QuickActionAuthFingerprint): Promise<void> {
    const key = serializeQuickActionAuthFingerprint(fingerprint);
    const run = async () => {
      const set = await this.ensureLoaded();
      set.delete(key);
      set.add(key);
      while (set.size > MAX_STORED_AUTHORIZATIONS) {
        const oldest = set.values().next().value;
        if (oldest === undefined) break;
        set.delete(oldest);
      }
      await this.storage.writeKeys(Array.from(set));
    };
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    await next;
  }

  resetCache(): void {
    this.loaded = null;
    this.loadPromise = null;
  }
}

export const quickActionAuthorizationStore = new QuickActionAuthorizationStore(
  new AsyncStorageQuickActionAuthorizationStorage(),
);
