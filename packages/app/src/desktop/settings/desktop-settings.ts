import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getIsElectron } from "@/constants/platform";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import {
  useDesktopIpcErrorReporter,
  useDesktopIpcQueryErrorToast,
} from "@/desktop/hooks/desktop-ipc-error";
import type { ReleaseChannel } from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";
import type { DesktopBrowserTargetId } from "@/desktop/host";
import { getDesktopHost } from "@/desktop/host";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import type { ShortcutOverrides } from "@/keyboard/keyboard-shortcuts";
import { ShortcutOverridesSchema } from "@/keyboard/shortcut-override-store";

const DESKTOP_SETTINGS_QUERY_KEY = ["desktop-settings"] as const;

export interface DesktopSettings {
  releaseChannel: ReleaseChannel;
  keyboardShortcutOverrides?: ShortcutOverrides;
  browser: {
    target: DesktopBrowserTargetId;
    custom: {
      executable: string;
      args: string[];
    };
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
    showSystemTray: boolean;
  };
}

export interface DesktopSettingsPatch {
  releaseChannel?: ReleaseChannel;
  keyboardShortcutOverrides?: ShortcutOverrides;
  browser?: Partial<DesktopSettings["browser"]>;
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
  window?: Partial<DesktopSettings["window"]>;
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
    showSystemTray: true,
  },
};

export function useDesktopSettings(): {
  settings: DesktopSettings;
  isLoading: boolean;
  isSaving: boolean;
  error: unknown;
  updateSettings: (updates: DesktopSettingsPatch) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const reportError = useDesktopIpcErrorReporter();
  const nativeSettingsRevision = useRef(0);
  useEffect(() => {
    if (!getDesktopHost()?.events?.on) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenToDesktopEvent<unknown>("desktop-settings-changed", (raw) => {
      nativeSettingsRevision.current += 1;
      void queryClient.cancelQueries({ queryKey: DESKTOP_SETTINGS_QUERY_KEY });
      queryClient.setQueryData(DESKTOP_SETTINGS_QUERY_KEY, parseDesktopSettings(raw));
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
        return undefined;
      })
      .catch((error: unknown) => {
        reportError({
          error,
          message: i18n.t("desktop.settings.loadFailed"),
          logLabel: "[DesktopSettings] Failed to subscribe to settings",
        });
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient, reportError]);
  const {
    data,
    isPending,
    error: loadError,
  } = useQuery<DesktopSettings, Error>({
    queryKey: DESKTOP_SETTINGS_QUERY_KEY,
    queryFn: loadDesktopSettings,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  useDesktopIpcQueryErrorToast({
    error: loadError,
    message: i18n.t("desktop.settings.loadFailed"),
    logLabel: "[DesktopSettings] Failed to load settings",
  });

  const { mutateAsync: saveDesktopSettings, isPending: isSaving } = useMutation<
    DesktopSettings,
    Error,
    DesktopSettingsPatch,
    DesktopSettingsMutationContext
  >({
    mutationFn: updatePersistedDesktopSettings,
    onMutate: async (updates) => {
      await queryClient.cancelQueries({ queryKey: DESKTOP_SETTINGS_QUERY_KEY });
      const previous =
        queryClient.getQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY) ??
        DEFAULT_DESKTOP_SETTINGS;
      const revision = nativeSettingsRevision.current;
      const optimistic = queryClient.setQueryData<DesktopSettings>(
        DESKTOP_SETTINGS_QUERY_KEY,
        mergeDesktopSettings(previous, updates),
      );
      return { previous, optimistic, revision };
    },
    onSuccess: (persisted, _updates, context) => {
      if (!context || context.revision === nativeSettingsRevision.current) {
        queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, persisted);
      }
    },
    onError: (saveError, _updates, context) => {
      if (
        context &&
        context.revision === nativeSettingsRevision.current &&
        queryClient.getQueryData(DESKTOP_SETTINGS_QUERY_KEY) === context.optimistic
      ) {
        queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, context.previous);
      }
      reportError({
        error: saveError,
        message: i18n.t("desktop.settings.saveFailed"),
        logLabel: "[DesktopSettings] Failed to save settings",
      });
    },
  });

  const updateSettings = useCallback(
    async (updates: DesktopSettingsPatch) => {
      if (!getIsElectron()) {
        return;
      }

      await saveDesktopSettings(updates);
    },
    [saveDesktopSettings],
  );

  return {
    settings: data ?? DEFAULT_DESKTOP_SETTINGS,
    isLoading: isPending,
    isSaving,
    error: loadError ?? null,
    updateSettings,
  };
}

interface DesktopSettingsMutationContext {
  previous: DesktopSettings;
  optimistic: DesktopSettings | undefined;
  revision: number;
}

export async function loadDesktopSettings(): Promise<DesktopSettings> {
  if (!getIsElectron()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  return parseDesktopSettings(await invokeDesktopCommand<unknown>("get_desktop_settings"));
}

export async function updatePersistedDesktopSettings(
  updates: DesktopSettingsPatch,
): Promise<DesktopSettings> {
  if (!getIsElectron()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  return parseDesktopSettings(
    await invokeDesktopCommand<unknown>("patch_desktop_settings", normalizePatch(updates)),
  );
}

export async function migrateLegacyDesktopSettings(input: {
  manageBuiltInDaemon?: boolean;
  releaseChannel?: ReleaseChannel;
}): Promise<void> {
  if (!getIsElectron()) {
    return;
  }
  await invokeDesktopCommand("migrate_legacy_desktop_settings", input);
}

function parseDesktopSettings(raw: unknown): DesktopSettings {
  const record = isRecord(raw) ? raw : {};
  const notifications = isRecord(record.notifications) ? record.notifications : {};
  const daemon = isRecord(record.daemon) ? record.daemon : {};
  const browser = isRecord(record.browser) ? record.browser : {};
  const customBrowser = isRecord(browser.custom) ? browser.custom : {};
  const window = isRecord(record.window) ? record.window : {};
  const shortcutOverrides = ShortcutOverridesSchema.safeParse(record.keyboardShortcutOverrides);

  return {
    releaseChannel: record.releaseChannel === "beta" ? "beta" : "stable",
    ...(shortcutOverrides.success && { keyboardShortcutOverrides: shortcutOverrides.data }),
    browser: {
      target: isDesktopBrowserTargetId(browser.target)
        ? browser.target
        : DEFAULT_DESKTOP_SETTINGS.browser.target,
      custom: {
        executable: typeof customBrowser.executable === "string" ? customBrowser.executable : "",
        args:
          Array.isArray(customBrowser.args) &&
          customBrowser.args.every((arg): arg is string => typeof arg === "string")
            ? customBrowser.args
            : ["{url}"],
      },
    },
    notifications: {
      playSound:
        typeof notifications.playSound === "boolean"
          ? notifications.playSound
          : DEFAULT_DESKTOP_SETTINGS.notifications.playSound,
      notifyOnChoice:
        typeof notifications.notifyOnChoice === "boolean"
          ? notifications.notifyOnChoice
          : DEFAULT_DESKTOP_SETTINGS.notifications.notifyOnChoice,
      notifyOnFinished:
        typeof notifications.notifyOnFinished === "boolean"
          ? notifications.notifyOnFinished
          : DEFAULT_DESKTOP_SETTINGS.notifications.notifyOnFinished,
    },
    daemon: {
      manageBuiltInDaemon:
        typeof daemon.manageBuiltInDaemon === "boolean"
          ? daemon.manageBuiltInDaemon
          : DEFAULT_DESKTOP_SETTINGS.daemon.manageBuiltInDaemon,
      keepRunningAfterQuit:
        typeof daemon.keepRunningAfterQuit === "boolean"
          ? daemon.keepRunningAfterQuit
          : DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit,
    },
    window: {
      showSystemTray:
        typeof window.showSystemTray === "boolean"
          ? window.showSystemTray
          : DEFAULT_DESKTOP_SETTINGS.window.showSystemTray,
    },
  };
}

function mergeDesktopSettings(
  current: DesktopSettings,
  updates: DesktopSettingsPatch,
): DesktopSettings {
  return {
    releaseChannel: updates.releaseChannel ?? current.releaseChannel,
    keyboardShortcutOverrides: updates.keyboardShortcutOverrides ?? current.keyboardShortcutOverrides,
    browser: {
      ...current.browser,
      ...updates.browser,
    },
    notifications: {
      ...current.notifications,
      ...updates.notifications,
    },
    daemon: {
      ...current.daemon,
      ...updates.daemon,
    },
    window: {
      ...current.window,
      ...updates.window,
    },
  };
}

function normalizePatch(updates: DesktopSettingsPatch): Record<string, unknown> {
  return {
    ...(updates.releaseChannel ? { releaseChannel: updates.releaseChannel } : {}),
    ...(updates.keyboardShortcutOverrides && {
      keyboardShortcutOverrides: updates.keyboardShortcutOverrides,
    }),
    ...(updates.browser ? { browser: updates.browser } : {}),
    ...(updates.notifications ? { notifications: updates.notifications } : {}),
    ...(updates.daemon ? { daemon: updates.daemon } : {}),
    ...(updates.window ? { window: updates.window } : {}),
  };
}

function isDesktopBrowserTargetId(value: unknown): value is DesktopBrowserTargetId {
  return (
    value === "system" ||
    value === "chrome" ||
    value === "edge" ||
    value === "firefox" ||
    value === "brave" ||
    value === "chromium" ||
    value === "safari" ||
    value === "custom"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
