import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  WallpaperAddedCandidates,
  WallpaperCandidate,
  WallpaperLegacyResult,
  WallpaperLibrary,
  WallpaperMigration,
  WallpaperRemoveResult,
  WallpaperValidatedFile,
} from "@omp-desktop/protocol/desktop-wallpaper";
import type * as WallpaperSchemas from "@omp-desktop/protocol/desktop-wallpaper";

import type {
  LocalPluginDocument,
  LocalPluginRecord,
  LocalPluginPatch,
} from "@omp-desktop/protocol/desktop-local-plugins";

import type { AppReleaseChannel } from "../features/auto-updater.js";
import {
  isBrowserTargetId,
  validateCustomBrowserConfig,
  type BrowserTargetId,
  type CustomBrowserConfig,
} from "../features/browser-targets.js";
import {
  applyLocalPluginPatch,
  clonePluginDocument,
  createLocalPluginDocument,
  parseLocalPluginDocument,
  validatePluginConfig,
} from "./plugin-records.js";

export interface DesktopSettings {
  releaseChannel: AppReleaseChannel;
  keyboardShortcutOverrides?: Record<string, string | null>;
  browser: {
    target: BrowserTargetId;
    custom: CustomBrowserConfig;
  };
  notifications: {
    playSound: boolean;
    notifyOnChoice: boolean;
    notifyOnFinished: boolean;
  };
  daemon: {
    manageBuiltInDaemon: boolean;
    keepRunningAfterQuit: boolean;
  };
  window: {
    closeBehavior: "ask" | "background" | "quit";
    showSystemTray: boolean;
  };
}

interface DesktopSettingsPatch {
  releaseChannel?: AppReleaseChannel;
  keyboardShortcutOverrides?: DesktopSettings["keyboardShortcutOverrides"];
  browser?: Partial<DesktopSettings["browser"]>;
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
  window?: Partial<DesktopSettings["window"]>;
}

interface DesktopSettingsDocument {
  version: 1;
  settings: DesktopSettings;
  wallpaperLibrary?: WallpaperLibrary;
  plugins?: LocalPluginDocument;
  migrations: {
    legacyRendererSettingsImported: boolean;
    // Installs created before the stop-on-quit default persisted the old
    // `keepRunningAfterQuit: true` default to disk, so the new default alone
    // would only reach fresh installs. Reset it once; a later explicit toggle
    // persists this flag and is never overridden again.
    daemonStopOnQuitDefaultApplied: boolean;
    wallpaperImported?: WallpaperMigration | null;
  };
}

type PersistedDesktopSettingsDocument = Required<Omit<DesktopSettingsDocument, "migrations">> & {
  migrations: Required<DesktopSettingsDocument["migrations"]>;
};

export interface DesktopSettingsStore {
  get(): Promise<DesktopSettings>;
  patch(patch: unknown): Promise<DesktopSettings>;
  migrateLegacyRendererSettings(legacySettings: unknown): Promise<DesktopSettings>;
  subscribe(listener: (settings: DesktopSettings) => void): () => void;
  getPlugins(): Promise<LocalPluginDocument>;
  patchPlugin(patch: LocalPluginPatch, authorize?: () => void): Promise<LocalPluginDocument>;
  selectPluginBackground(provider: LocalPluginDocument["backgroundProvider"], expectedRevision: number): Promise<LocalPluginDocument>;
  advancePluginGeneration(installationId: string): Promise<LocalPluginDocument>;
  setPluginInstalled(installationId: string, installed: boolean, expectedRevision: number): Promise<LocalPluginDocument>;
  installPlugin(record: LocalPluginRecord, expectedRevision: number): Promise<LocalPluginDocument>;
  resetPluginConfiguration(installationId: string, config: Record<string, unknown>, expectedRevision: number): Promise<LocalPluginDocument>;
  subscribePlugins(listener: (plugins: LocalPluginDocument) => void): () => void;
  getWallpaperLibrary(): Promise<WallpaperLibrary>;
  addWallpaperCandidates(
    files: readonly WallpaperValidatedFile[],
  ): Promise<WallpaperAddedCandidates>;
  removeWallpaperCandidates(candidateIds: readonly string[]): Promise<WallpaperRemoveResult>;
  importLegacyWallpaper(
    file: WallpaperValidatedFile | null,
    reason: string | null,
  ): Promise<WallpaperLegacyResult>;
  subscribeWallpaperLibrary(listener: (library: WallpaperLibrary) => void): () => void;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  releaseChannel: "stable",
  browser: {
    target: "system",
    custom: { executable: "", args: ["{url}"] },
  },
  notifications: {
    playSound: true,
    notifyOnChoice: true,
    notifyOnFinished: true,
  },
  daemon: {
    manageBuiltInDaemon: true,
    keepRunningAfterQuit: false,
  },
  window: {
    closeBehavior: "ask",
    showSystemTray: true,
  },
};

const DESKTOP_SETTINGS_FILENAME = "desktop-settings.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceReleaseChannel(value: unknown): AppReleaseChannel | null {
  if (value === "beta") {
    return "beta";
  }
  if (value === "stable") {
    return "stable";
  }
  return null;
}

function coerceBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function coerceCloseBehavior(value: unknown): DesktopSettings["window"]["closeBehavior"] | null {
  if (value === "ask" || value === "background" || value === "quit") {
    return value;
  }
  return null;
}


function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

function copyBrowserSettings(browser: DesktopSettings["browser"]): DesktopSettings["browser"] {
  return {
    ...browser,
    custom: { ...browser.custom, args: [...browser.custom.args] },
  };
}

function buildDefaultDocument(): PersistedDesktopSettingsDocument {
  return {
    version: 1,
    settings: {
      releaseChannel: DEFAULT_DESKTOP_SETTINGS.releaseChannel,
      notifications: { ...DEFAULT_DESKTOP_SETTINGS.notifications },
      browser: copyBrowserSettings(DEFAULT_DESKTOP_SETTINGS.browser),
      daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon },
      window: { ...DEFAULT_DESKTOP_SETTINGS.window },
    },
    wallpaperLibrary: createEmptyWallpaperLibrary(),
    plugins: createLocalPluginDocument(),
    migrations: {
      legacyRendererSettingsImported: false,
      daemonStopOnQuitDefaultApplied: true,
      wallpaperImported: null,
    },
  };
}

function createEmptyWallpaperLibrary(): WallpaperLibrary {
  return { version: 1, revision: 0, items: [] };
}

function coerceNotificationSettings(input: unknown): Partial<DesktopSettings["notifications"]> {
  const patch: Partial<DesktopSettings["notifications"]> = {};
  if (isRecord(input)) {
    for (const key of ["playSound", "notifyOnChoice", "notifyOnFinished"] as const) {
      const value = coerceBoolean(input[key]);
      if (value !== null) patch[key] = value;
    }
  }
  return patch;
}

function isKeyboardShortcutOverrides(
  input: unknown,
): input is NonNullable<DesktopSettings["keyboardShortcutOverrides"]> {
  return (
    isRecord(input) &&
    Object.values(input).every((value) => value === null || typeof value === "string")
  );
}

function coerceDesktopSettings(input: unknown): DesktopSettings {
  const result: DesktopSettings = {
    releaseChannel: DEFAULT_DESKTOP_SETTINGS.releaseChannel,
    browser: copyBrowserSettings(DEFAULT_DESKTOP_SETTINGS.browser),
    notifications: { ...DEFAULT_DESKTOP_SETTINGS.notifications },
    daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon },
    window: { ...DEFAULT_DESKTOP_SETTINGS.window },
  };

  if (!isRecord(input)) {
    return result;
  }

  const releaseChannel = coerceReleaseChannel(input.releaseChannel);
  if (releaseChannel) {
    result.releaseChannel = releaseChannel;
  }
  if (isKeyboardShortcutOverrides(input.keyboardShortcutOverrides)) {
    result.keyboardShortcutOverrides = input.keyboardShortcutOverrides;
  }

  if (isRecord(input.browser)) {
    if (isBrowserTargetId(input.browser.target)) result.browser.target = input.browser.target;
    if (Object.hasOwn(input.browser, "custom")) {
      try {
        validateCustomBrowserConfig(input.browser.custom);
        result.browser.custom = {
          ...input.browser.custom,
          args: [...input.browser.custom.args],
        };
      } catch {
        // Old or malformed documents retain the unconfigured default; launch validates again.
      }
    }
  }

  Object.assign(result.notifications, coerceNotificationSettings(input.notifications));

  if (isRecord(input.daemon)) {
    const manageBuiltInDaemon = coerceBoolean(input.daemon.manageBuiltInDaemon);
    if (manageBuiltInDaemon !== null) {
      result.daemon.manageBuiltInDaemon = manageBuiltInDaemon;
    }

    const keepRunningAfterQuit = coerceBoolean(input.daemon.keepRunningAfterQuit);
    if (keepRunningAfterQuit !== null) {
      result.daemon.keepRunningAfterQuit = keepRunningAfterQuit;
    }
  }

  if (isRecord(input.window)) {
    const closeBehavior = coerceCloseBehavior(input.window.closeBehavior);
    if (closeBehavior) {
      result.window.closeBehavior = closeBehavior;
    }
    const showSystemTray = coerceBoolean(input.window.showSystemTray);
    if (showSystemTray !== null) {
      result.window.showSystemTray = showSystemTray;
    }
  }

  return result;
}

function coerceDesktopSettingsPatch(input: unknown): DesktopSettingsPatch {
  if (!isRecord(input)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};

  const releaseChannel = coerceReleaseChannel(input.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }
  if (isKeyboardShortcutOverrides(input.keyboardShortcutOverrides)) {
    patch.keyboardShortcutOverrides = input.keyboardShortcutOverrides;
  }

  if (isRecord(input.browser)) {
    const browser: Partial<DesktopSettings["browser"]> = {};
    if (isBrowserTargetId(input.browser.target)) browser.target = input.browser.target;
    if (Object.hasOwn(input.browser, "custom")) {
      validateCustomBrowserConfig(input.browser.custom);
      browser.custom = {
        ...input.browser.custom,
        args: [...input.browser.custom.args],
      };
    }
    patch.browser = browser;
  }

  const notifications = coerceNotificationSettings(input.notifications);
  if (Object.keys(notifications).length > 0) patch.notifications = notifications;

  if (isRecord(input.daemon)) {
    const daemonPatch: Partial<DesktopSettings["daemon"]> = {};
    const manageBuiltInDaemon = coerceBoolean(input.daemon.manageBuiltInDaemon);
    if (manageBuiltInDaemon !== null) {
      daemonPatch.manageBuiltInDaemon = manageBuiltInDaemon;
    }
    const keepRunningAfterQuit = coerceBoolean(input.daemon.keepRunningAfterQuit);
    if (keepRunningAfterQuit !== null) {
      daemonPatch.keepRunningAfterQuit = keepRunningAfterQuit;
    }
    if (Object.keys(daemonPatch).length > 0) {
      patch.daemon = daemonPatch;
    }
  }

  if (isRecord(input.window)) {
    const windowPatch: Partial<DesktopSettings["window"]> = {};
    const closeBehavior = coerceCloseBehavior(input.window.closeBehavior);
    if (closeBehavior) {
      windowPatch.closeBehavior = closeBehavior;
    }
    const showSystemTray = coerceBoolean(input.window.showSystemTray);
    if (showSystemTray !== null) {
      windowPatch.showSystemTray = showSystemTray;
    }
    if (Object.keys(windowPatch).length > 0) {
      patch.window = windowPatch;
    }
  }

  return patch;
}

function pickDesktopSettingsFromLegacyRendererSettings(
  legacySettings: unknown,
): DesktopSettingsPatch {
  if (!isRecord(legacySettings)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};
  const releaseChannel = coerceReleaseChannel(legacySettings.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }

  const manageBuiltInDaemon = coerceBoolean(legacySettings.manageBuiltInDaemon);
  if (manageBuiltInDaemon !== null) {
    patch.daemon = { manageBuiltInDaemon };
  }

  return patch;
}

function mergeDesktopSettings(
  current: DesktopSettings,
  patch: DesktopSettingsPatch,
): DesktopSettings {
  return {
    releaseChannel: patch.releaseChannel ?? current.releaseChannel,
    keyboardShortcutOverrides: patch.keyboardShortcutOverrides ?? current.keyboardShortcutOverrides,
    browser: copyBrowserSettings({ ...current.browser, ...patch.browser }),
    notifications: { ...current.notifications, ...patch.notifications },
    daemon: { ...current.daemon, ...patch.daemon },
    window: { ...current.window, ...patch.window },
  };
}

function hasLegacyRendererOwnedPatch(patch: DesktopSettingsPatch): boolean {
  return patch.releaseChannel !== undefined || patch.daemon?.manageBuiltInDaemon !== undefined;
}

function coerceDocument(input: Record<string, unknown>): DesktopSettingsDocument {
  if (Object.hasOwn(input, "migrations") && !isRecord(input.migrations)) {
    throw new TypeError("Invalid desktop settings migrations.");
  }
  const settings = coerceDesktopSettings(input.settings);
  const migrations = {
    legacyRendererSettingsImported:
      isRecord(input.migrations) && input.migrations.legacyRendererSettingsImported === true,
    daemonStopOnQuitDefaultApplied:
      isRecord(input.migrations) && input.migrations.daemonStopOnQuitDefaultApplied === true,
  };
  if (!migrations.daemonStopOnQuitDefaultApplied) {
    settings.daemon.keepRunningAfterQuit = DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit;
    migrations.daemonStopOnQuitDefaultApplied = true;
  }

  return { version: 1, settings, migrations };
}

export function createDesktopSettingsStore({
  userDataPath,
  onWallpaperLibraryCommitted,
}: {
  userDataPath: string;
  onWallpaperLibraryCommitted?: (library: WallpaperLibrary) => void;
}): DesktopSettingsStore {
  const filePath = path.join(userDataPath, DESKTOP_SETTINGS_FILENAME);
  let cachedDocument: DesktopSettingsDocument | null = null;
  let preservedDocument: Record<string, unknown> | null = null;
  let wallpaperLibraryPublished = false;
  let operationQueue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(settings: DesktopSettings) => void>();
  const wallpaperListeners = new Set<(library: WallpaperLibrary) => void>();
  const pluginListeners = new Set<(plugins: LocalPluginDocument) => void>();

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const queued = operationQueue.then(operation, operation);
    operationQueue = queued.catch(() => undefined);
    return queued;
  }

  function copySettings(settings: DesktopSettings): DesktopSettings {
    return {
      ...settings,
      ...(settings.keyboardShortcutOverrides && {
        keyboardShortcutOverrides: { ...settings.keyboardShortcutOverrides },
      }),
      notifications: { ...settings.notifications },
      browser: copyBrowserSettings(settings.browser),
      daemon: { ...settings.daemon },
      window: { ...settings.window },
    };
  }

  function copyCandidate(candidate: WallpaperCandidate): WallpaperCandidate {
    return {
      candidateId: candidate.candidateId,
      directory: candidate.directory,
      path: candidate.path,
      name: candidate.name,
      kind: candidate.kind,
    };
  }

  function copyLibrary(library: WallpaperLibrary): WallpaperLibrary {
    return { ...library, items: library.items.map(copyCandidate) };
  }

  function publishLibrary(library: WallpaperLibrary, notifyListeners: boolean): void {
    onWallpaperLibraryCommitted?.(copyLibrary(library));
    if (!notifyListeners) return;
    for (const listener of wallpaperListeners) {
      try {
        listener(copyLibrary(library));
      } catch {
        // A failed consumer cannot undo a committed library or block other consumers.
      }
    }
  }

  function appendCandidates(
    library: WallpaperLibrary,
    files: readonly WallpaperValidatedFile[],
  ): { library: WallpaperLibrary; added: WallpaperCandidate[]; duplicates: WallpaperCandidate[] } {
    const byPath = new Map(library.items.map((item) => [item.path, item]));
    const added: WallpaperCandidate[] = [];
    const duplicates: WallpaperCandidate[] = [];
    for (const file of files) {
      const existing = byPath.get(file.path);
      if (existing) {
        duplicates.push(existing);
      } else {
        const candidate = { ...file, candidateId: randomUUID() };
        added.push(candidate);
        byPath.set(file.path, candidate);
      }
    }
    return {
      library: added.length
        ? {
            version: 1,
            revision: incrementRevision(library.revision),
            items: [...library.items, ...added],
          }
        : library,
      added,
      duplicates,
    };
  }

  function incrementRevision(revision: number): number {
    if (revision === Number.MAX_SAFE_INTEGER) {
      throw new RangeError("Wallpaper library revision is exhausted.");
    }
    return revision + 1;
  }

  async function persistDocument(
    document: PersistedDesktopSettingsDocument,
    libraryChanged = false,
  ): Promise<void> {
    await mkdir(userDataPath, { recursive: true });
    const tempFilePath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    try {
      const persisted = {
        ...preservedDocument,
        ...document,
        settings: { ...(isRecord(preservedDocument?.settings) ? preservedDocument.settings : {}), ...document.settings },
        migrations: { ...(isRecord(preservedDocument?.migrations) ? preservedDocument.migrations : {}), ...document.migrations },
      };
      await writeFile(tempFilePath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");
      await rename(tempFilePath, filePath);
    } catch (error) {
      await rm(tempFilePath, { force: true }).catch(() => undefined);
      throw error;
    }
    cachedDocument = document;
    if (libraryChanged) publishLibrary(document.wallpaperLibrary, true);
  }

  function notify(settings: DesktopSettings): void {
    for (const listener of listeners) {
      try {
        listener(copySettings(settings));
      } catch {
        // Persistence has already succeeded; continue notifying other consumers.
      }
    }
  }

  async function loadDocument(): Promise<DesktopSettingsDocument> {
    if (cachedDocument) {
      return cachedDocument;
    }

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") {
        throw error;
      }
      const document = buildDefaultDocument();
      await persistDocument(document);
      return document;
    }
    const input: unknown = JSON.parse(raw);
    if (!isRecord(input)) {
      throw new TypeError("Invalid desktop settings document.");
    }
    const document = coerceDocument(input);
    preservedDocument = input;
    cachedDocument = document;
    return document;
  }

  function loadWallpaperDomain(document: DesktopSettingsDocument): WallpaperLibrary {
    if (document.wallpaperLibrary) return document.wallpaperLibrary;

    const rawLibrary = preservedDocument && Object.hasOwn(preservedDocument, "wallpaperLibrary")
      ? preservedDocument.wallpaperLibrary
      : undefined;
    const rawMigrations = preservedDocument?.migrations;
    const rawBinding = isRecord(rawMigrations) && Object.hasOwn(rawMigrations, "wallpaperImported")
      ? rawMigrations.wallpaperImported
      : undefined;
    let library: WallpaperLibrary;
    let binding: WallpaperMigration | null = null;
    if (rawLibrary !== undefined || rawBinding != null) {
      // Loading preferences alone should not evaluate the wallpaper schemas.
      const { WallpaperLibrarySchema, WallpaperMigrationSchema } =
        require("@omp-desktop/protocol/desktop-wallpaper") as typeof WallpaperSchemas;
      try {
        library = rawLibrary === undefined
          ? createEmptyWallpaperLibrary()
          : WallpaperLibrarySchema.parse(rawLibrary);
        if (rawBinding != null) binding = WallpaperMigrationSchema.parse(rawBinding);
      } catch (cause) {
        throw new Error("Invalid persisted wallpaper data.", { cause });
      }
    } else {
      library = createEmptyWallpaperLibrary();
    }
    document.wallpaperLibrary = library;
    document.migrations.wallpaperImported = binding;
    return library;
  }

  function loadPluginDomain(document: DesktopSettingsDocument): LocalPluginDocument {
    if (document.plugins) return document.plugins;

    const rawPlugins = preservedDocument && Object.hasOwn(preservedDocument, "plugins")
      ? preservedDocument.plugins
      : undefined;
    if (rawPlugins === undefined) {
      document.plugins = createLocalPluginDocument();
    } else {
      try {
        document.plugins = parseLocalPluginDocument(rawPlugins);
      } catch (cause) {
        throw new Error("Invalid persisted local plugin data.", { cause });
      }
    }
    return document.plugins;
  }

  function publishInitialLibrary(library: WallpaperLibrary): void {
    if (wallpaperLibraryPublished) return;
    wallpaperLibraryPublished = true;
    publishLibrary(library, false);
  }

  function validateForWrite(
    document: DesktopSettingsDocument,
    purpose?: "wallpaper",
  ): PersistedDesktopSettingsDocument {
    // Even an unrelated write replaces both sections of the shared document.
    const library = loadWallpaperDomain(document);
    loadPluginDomain(document);
    if (purpose === "wallpaper") publishInitialLibrary(library);
    // Both loaders fill their validated sections in place; do not copy the document.
    return document as PersistedDesktopSettingsDocument;
  }

  return {
    get(): Promise<DesktopSettings> {
      return serialize(async () => copySettings((await loadDocument()).settings));
    },

    patch(patch: unknown): Promise<DesktopSettings> {
      return serialize(async () => {
        const coercedPatch = coerceDesktopSettingsPatch(patch);
        const current = validateForWrite(await loadDocument());
        const next = mergeDesktopSettings(current.settings, coercedPatch);
        await persistDocument({
          ...current,
          settings: next,
          migrations: {
            ...current.migrations,
            legacyRendererSettingsImported:
              current.migrations.legacyRendererSettingsImported ||
              hasLegacyRendererOwnedPatch(coercedPatch),
          },
        });
        notify(next);
        return copySettings(next);
      });
    },

    migrateLegacyRendererSettings(legacySettings: unknown): Promise<DesktopSettings> {
      return serialize(async () => {
        const document = await loadDocument();
        if (document.migrations.legacyRendererSettingsImported)
          return copySettings(document.settings);
        const current = validateForWrite(document);
        const next = mergeDesktopSettings(
          current.settings,
          pickDesktopSettingsFromLegacyRendererSettings(legacySettings),
        );
        await persistDocument({
          ...current,
          settings: next,
          migrations: { ...current.migrations, legacyRendererSettingsImported: true },
        });
        notify(next);
        return copySettings(next);
      });
    },

    getPlugins(): Promise<LocalPluginDocument> {
      return serialize(async () => clonePluginDocument(loadPluginDomain(await loadDocument())));
    },

    patchPlugin(patch, authorize): Promise<LocalPluginDocument> {
      return serialize(async () => {
        const current = validateForWrite(await loadDocument());
        authorize?.();
        const plugins = applyLocalPluginPatch(current.plugins, patch);
        await persistDocument({ ...current, plugins });
        for (const listener of pluginListeners) listener(clonePluginDocument(plugins));
        return clonePluginDocument(plugins);
      });
    },


    subscribePlugins(listener): () => void {
      pluginListeners.add(listener);
      return () => { pluginListeners.delete(listener); };
    },

    selectPluginBackground(provider, expectedRevision): Promise<LocalPluginDocument> {
      return serialize(async () => {
        const current = validateForWrite(await loadDocument());
        if (current.plugins.revision !== expectedRevision) throw new Error("Plugin registry changed. Reload it before selecting a background.");
        if (provider && current.plugins.installations.some((record) => record.id === provider.installationId && record.source.type !== "local")) throw new Error("Legacy bundled plugins cannot provide a background.");
        if (provider && !current.plugins.installations.some(({ id }) => id === provider.installationId)) throw new Error("Background provider is not installed.");
        const plugins = clonePluginDocument(current.plugins);
        plugins.backgroundProvider = provider ? { ...provider } : null;
        plugins.backgroundSelectionEdited = true;
        plugins.revision = incrementRevision(plugins.revision);
        await persistDocument({ ...current, plugins });
        for (const listener of pluginListeners) listener(clonePluginDocument(plugins));
        return clonePluginDocument(plugins);
      });
    },

    advancePluginGeneration(installationId): Promise<LocalPluginDocument> {
      return serialize(async () => {
        const current = validateForWrite(await loadDocument());
        const plugins = clonePluginDocument(current.plugins);
        const record = plugins.installations.find(({ id }) => id === installationId);
        if (!record) throw new Error("Plugin installation is not installed.");
        if (record.source.type !== "local") throw new Error("Legacy bundled plugin records cannot be activated.");
        record.generation = incrementRevision(record.generation);
        plugins.revision = incrementRevision(plugins.revision);
        await persistDocument({ ...current, plugins });
        for (const listener of pluginListeners) listener(clonePluginDocument(plugins));
        return clonePluginDocument(plugins);
      });
    },

    setPluginInstalled(installationId, installed, expectedRevision): Promise<LocalPluginDocument> {
      return serialize(async () => {
        const current = validateForWrite(await loadDocument());
        const plugins = applyLocalPluginPatch(current.plugins, { installationId, expectedRevision, patch: { enabled: false } });
        const record = plugins.installations.find(({ id }) => id === installationId)!;
        record.installed = installed;
        await persistDocument({ ...current, plugins });
        for (const listener of pluginListeners) listener(clonePluginDocument(plugins));
        return clonePluginDocument(plugins);
      });
    },

    installPlugin(record, expectedRevision): Promise<LocalPluginDocument> {
      return serialize(async () => {
        if (record.source.type !== "local") throw new Error("Only folder plugins can be installed.");
        const current = validateForWrite(await loadDocument());
        if (current.plugins.revision !== expectedRevision) throw new Error("Plugin registry changed. Reload it before installing.");
        const plugins = clonePluginDocument(current.plugins);
        const existing = plugins.installations.find(({ id }) => id === record.id);
        const installation = { ...record, config: existing?.config ?? record.config, revision: existing ? incrementRevision(existing.revision) : 0, generation: existing?.generation ?? 0 };
        if (existing) plugins.installations = plugins.installations.map((value) => value.id === installation.id ? installation : value);
        else plugins.installations.push(installation);
        plugins.revision = incrementRevision(plugins.revision);
        await persistDocument({ ...current, plugins });
        for (const listener of pluginListeners) listener(clonePluginDocument(plugins));
        return clonePluginDocument(plugins);
      });
    },

    resetPluginConfiguration(installationId, config, expectedRevision): Promise<LocalPluginDocument> {
      return serialize(async () => {
        const current = validateForWrite(await loadDocument());
        const plugins = applyLocalPluginPatch(current.plugins, { installationId, expectedRevision, patch: { enabled: false } });
        const record = plugins.installations.find(({ id }) => id === installationId)!;
        record.config = validatePluginConfig(config);
        await persistDocument({ ...current, plugins });
        for (const listener of pluginListeners) listener(clonePluginDocument(plugins));
        return clonePluginDocument(plugins);
      });
    },

    getWallpaperLibrary(): Promise<WallpaperLibrary> {
      return serialize(async () => {
        const library = loadWallpaperDomain(await loadDocument());
        publishInitialLibrary(library);
        return copyLibrary(library);
      });
    },

    addWallpaperCandidates(files): Promise<WallpaperAddedCandidates> {
      const input = files.map(({ directory, path: mediaPath, name, kind }) => ({
        directory,
        path: mediaPath,
        name,
        kind,
      }));
      return serialize(async () => {
        const current = validateForWrite(await loadDocument(), "wallpaper");
        const result = appendCandidates(current.wallpaperLibrary, input);
        if (result.added.length) {
          await persistDocument({ ...current, wallpaperLibrary: result.library }, true);
        }
        return {
          library: copyLibrary(result.library),
          added: result.added.map(copyCandidate),
          duplicates: result.duplicates.map(copyCandidate),
        };
      });
    },

    removeWallpaperCandidates(candidateIds): Promise<WallpaperRemoveResult> {
      const ids = new Set(candidateIds);
      return serialize(async () => {
        const current = validateForWrite(await loadDocument(), "wallpaper");
        const removedCandidateIds = current.wallpaperLibrary.items
          .filter((item) => ids.has(item.candidateId))
          .map((item) => item.candidateId);
        if (!removedCandidateIds.length) {
          return { library: copyLibrary(current.wallpaperLibrary), removedCandidateIds };
        }
        const library: WallpaperLibrary = {
          version: 1,
          revision: incrementRevision(current.wallpaperLibrary.revision),
          items: current.wallpaperLibrary.items.filter((item) => !ids.has(item.candidateId)),
        };
        await persistDocument({ ...current, wallpaperLibrary: library }, true);
        return { library: copyLibrary(library), removedCandidateIds };
      });
    },

    importLegacyWallpaper(file, reason): Promise<WallpaperLegacyResult> {
      const input = file ? { ...file } : null;
      return serialize(async () => {
        const current = validateForWrite(await loadDocument(), "wallpaper");
        if (current.migrations.wallpaperImported) {
          return {
            ...current.migrations.wallpaperImported,
            library: copyLibrary(current.wallpaperLibrary),
          };
        }
        const result = appendCandidates(current.wallpaperLibrary, input ? [input] : []);
        const binding: WallpaperMigration = {
          candidateId: input ? (result.added[0] ?? result.duplicates[0])!.candidateId : null,
          reason: input ? null : reason,
        };
        await persistDocument(
          {
            ...current,
            wallpaperLibrary: result.library,
            migrations: { ...current.migrations, wallpaperImported: binding },
          },
          result.added.length > 0,
        );
        return { ...binding, library: copyLibrary(result.library) };
      });
    },

    subscribeWallpaperLibrary(listener): () => void {
      wallpaperListeners.add(listener);
      return () => {
        wallpaperListeners.delete(listener);
      };
    },

    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
