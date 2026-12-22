import "@/styles/unistyles";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalProvider } from "@gorhom/portal";
import { QueryClientProvider } from "@tanstack/react-query";
import { Stack, useNavigationContainerRef, usePathname, useRouter } from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState, Text, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { GitBranch } from "lucide-react-native";
import { AppearanceProvider } from "@/appearance/provider";
import { CommandCenter } from "@/command-center/command-center";
import { CommandCenterRootActions } from "@/command-center/root-registration";
import { CommandCenterProvider } from "@/command-center/provider";
import { CommandCenterWorkspaceActions } from "@/command-center/workspace-registration";
import { AddProjectFlowHost } from "@/components/add-project-flow-host";
import { ConfirmDialogHost } from "@/components/confirm-dialog-host";
import { CloseChoiceDialogHost } from "@/components/close-choice-dialog-host";
import { ExternalFileDropPreview } from "@/components/file-drop/external-file-drop-preview";
import { VisualFeedbackHost } from "@/visual-feedback/host";
import { PairingLinkListener } from "@/components/pairing-link-listener";
import { DownloadToast } from "@/components/download-toast";
import { QuittingOverlay } from "@/components/quitting-overlay";
import { KeyboardShortcutsDialog } from "@/components/keyboard-shortcuts-dialog";
import { AppDiagnosticHost } from "@/components/app-diagnostic-host";
import { LeftSidebar } from "@/components/left-sidebar";
import { WindowSidebarMenuToggle } from "@/components/headers/menu-header";
import { ScreenHeader } from "@/components/headers/screen-header";
import { SidebarModelProvider } from "@/components/sidebar/sidebar-model";
import { WorkspacePinShortcutHandler } from "@/components/workspace-pin-shortcut-handler";
import { CompactExplorerSidebarHost } from "@/components/compact-explorer-sidebar-host";
import { RootErrorBoundary } from "@/components/root-error-boundary";
import { WorkspaceSetupDialog } from "@/components/workspace-setup-dialog";
import { WorkspaceShortcutTargetsSubscriber } from "@/components/workspace-shortcut-targets-subscriber";
import { FloatingPanelPortalHost } from "@/components/ui/floating-panel-portal";
import {
  DesktopWindowTitlebarActionsHost,
  DesktopWindowTitlebarActionsProvider,
} from "@/components/desktop-window-titlebar-actions";
import { HostChooserModal, useHostChooser } from "@/hosts/host-chooser";
import {
  getIsElectronRuntime,
  HEADER_INNER_HEIGHT,
  useIsCompactFormFactor,
} from "@/constants/layout";
import {
  canDesktopAppSidebarShare,
  resolveDesktopAppContentMinimum,
  resolveDesktopSidebarVisibility,
  resolveRequestedSidebarWidth,
} from "@/components/desktop-sidebar-layout";
import { useTouchInteraction } from "@/hooks/use-fine-pointer";
import { isIPadWeb, isNative, isWeb } from "@/constants/platform";
import { SessionProvider } from "@/contexts/session-context";
import { SidebarCalloutProvider } from "@/contexts/sidebar-callout-context";
import { ToastProvider } from "@/contexts/toast-context";
import {
  resolveStartupBlocker,
  resolveStartupNavigationReady,
  shouldRunStartupGiveUpTimer,
  startHostRuntimeBootstrap,
  isDesktopStartupReady,
  type StartupBlocker,
} from "@/navigation/host-runtime-bootstrap";
import { registerWorkspaceRouteNavigationRef } from "@/navigation/workspace-route-navigation";
import { ThemedStack } from "@/navigation/themed-stack";
import { shouldUseDesktopDaemon } from "@/desktop/daemon/desktop-daemon";
import { AgentNavigationListener } from "@/desktop/agent-navigation";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { updateDesktopWindowControls } from "@/desktop/electron/window";
import { getDesktopHost } from "@/desktop/host";
import { loadDesktopSettings } from "@/desktop/settings/desktop-settings";
import { useGlobalNewWorkspaceAction } from "@/hooks/use-global-new-workspace-action";
import { DesktopUpdateProvider } from "@/desktop/updates/desktop-update-provider";
import { PluginRuntime } from "@/plugins/runtime";
import { PluginOverlays } from "@/plugins/overlays";
import { PluginCommandCenterActions } from "@/plugins/commands";
import { useLatchedBoolean } from "@/hooks/use-latched-boolean";
import { useFaviconStatus } from "@/hooks/use-favicon-status";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { KeyboardShiftProvider } from "@/hooks/use-keyboard-shift-style";
import { useCompactWebViewportZoomLock } from "@/hooks/use-compact-web-viewport-zoom-lock";
import { installWebVisualViewport } from "@/utils/web-visual-viewport";
import { PluginBackground } from "@/plugins/background";
import { useOpenProject } from "@/hooks/use-open-project";
import { useAppSettings } from "@/hooks/use-settings";
import { useStableEvent } from "@/hooks/use-stable-event";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { I18nProvider } from "@/i18n/provider";
import {
  KeyboardActionDispatcherProvider,
  useKeyboardActionDispatcher,
} from "@/keyboard/keyboard-action-dispatcher-context";
import { polyfillCrypto } from "@/polyfills/crypto";
import { polyfillNavigator } from "@/polyfills/navigator";
import { queryClient } from "@/data/query-client";
import {
  getHostRuntimeStore,
  hasConfiguredLocalDaemonOverride,
  useHostRegistryLoaded,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { getDaemonStartService } from "@/runtime/daemon-start-service";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useFormPreferences } from "@/hooks/use-form-preferences";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import { selectIsAgentListOpen, usePanelStore } from "@/stores/panel-store";
import { flushDraftPersistStorage } from "@/stores/draft-store";
import { getNextThemePreference } from "@/styles/theme";
import { useSessionStore } from "@/stores/session-store";
import {
  useActiveProjectSelection,
  useActiveWorkspaceSelection,
  useIsLastWorkspaceSelectionHydrated,
} from "@/stores/navigation-active-workspace-store";
import { useWorkspaceLayoutStoreHydrated } from "@/stores/workspace-layout-store";
import { installWebScrollbarStyles } from "@/styles/install-web-scrollbar-styles";
import type { HostProfile } from "@/types/host-connection";
import { WindowChromeProvider, WindowChromeRegion } from "@/utils/desktop-window";
import {
  parseHostWorkspaceRouteFromPathname,
  parseServerIdFromPathname,
} from "@/utils/host-routes";
import { projectDisplayNameFromProjectId } from "@/utils/project-display-name";
import { buildNotificationRoute, resolveNotificationTarget } from "@/utils/notification-routing";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import {
  ensureOsNotificationPermission,
  WEB_NOTIFICATION_CLICK_EVENT,
  type WebNotificationClickDetail,
} from "@/utils/os-notifications";

polyfillNavigator();
polyfillCrypto();

export interface HostRuntimeBootstrapState {
  splashError: string | null;
  retry: () => void;
  hasGivenUpWaitingForHost: boolean;
  storeReady: boolean;
  startupBlocker: StartupBlocker;
  startupSettled: boolean;
}

const HostRuntimeBootstrapContext = createContext<HostRuntimeBootstrapState>({
  splashError: null,
  retry: () => {},
  hasGivenUpWaitingForHost: false,
  storeReady: false,
  startupBlocker: { kind: "none" },
  startupSettled: false,
});

function PushNotificationRouter() {
  const router = useRouter();
  const tabHost = useActiveWorkspaceSelection();
  const openNotification = useStableEvent((data: Record<string, unknown> | undefined) => {
    const target = resolveNotificationTarget(data);
    const serverId = target.serverId;
    const workspaceId = target.workspaceId;
    const agentId = target.agentId;
    if (serverId && workspaceId && agentId) {
      navigateToAgent({ serverId, workspaceId, agentId, pin: true, tabHost });
      return;
    }

    router.navigate(buildNotificationRoute(data));
  });

  useEffect(() => {
    if (isWeb) {
      let removeDesktopNotificationListener: (() => void) | null = null;
      let cancelled = false;

      if (getIsElectronRuntime()) {
        void ensureOsNotificationPermission();

        const unlistenResult = getDesktopHost()?.events?.on?.(
          "notification-click",
          (payload: unknown) => {
            const data =
              typeof payload === "object" &&
              payload !== null &&
              "data" in payload &&
              typeof (payload as { data?: unknown }).data === "object" &&
              (payload as { data?: unknown }).data !== null
                ? (payload as { data: Record<string, unknown> }).data
                : undefined;
            openNotification(data);
          },
        );

        void Promise.resolve(unlistenResult).then((unlisten) => {
          if (typeof unlisten !== "function") {
            return;
          }
          if (cancelled) {
            unlisten();
            return;
          }
          removeDesktopNotificationListener = unlisten;
          return;
        });
      }

      const openFromWebClick = (event: Event) => {
        const customEvent = event as CustomEvent<WebNotificationClickDetail>;
        event.preventDefault();
        openNotification(customEvent.detail?.data);
      };

      window.addEventListener(WEB_NOTIFICATION_CLICK_EVENT, openFromWebClick as EventListener);

      return () => {
        cancelled = true;
        removeDesktopNotificationListener?.();
        window.removeEventListener(WEB_NOTIFICATION_CLICK_EVENT, openFromWebClick as EventListener);
      };
    }

    return undefined;
  }, [openNotification]);

  return null;
}

function ManagedDaemonSession({ daemon }: { daemon: HostProfile }) {
  const client = useHostRuntimeClient(daemon.serverId);

  if (!client) {
    return null;
  }

  return (
    <SessionProvider key={daemon.serverId} serverId={daemon.serverId} client={client}>
      {null}
    </SessionProvider>
  );
}

function DesktopOmpCreateModelSync() {
  const serverId = useLocalDaemonServerId();
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const { preferences, isLoading } = useFormPreferences();
  const omp = preferences.providerPreferences?.omp;
  const modelId = omp?.model?.trim() || undefined;
  const thinkingOptionId = modelId
    ? omp?.thinkingByModel?.[modelId]?.trim() || undefined
    : undefined;
  const syncedModelId = config?.ompCreateModelPreference?.modelId;
  const syncedThinkingOptionId = config?.ompCreateModelPreference?.thinkingOptionId;
  const ready = isConnected && config !== null && !isLoading;

  useEffect(() => {
    if (
      !ready ||
      !serverId ||
      (modelId === syncedModelId && thinkingOptionId === syncedThinkingOptionId)
    ) {
      return;
    }
    void patchConfig({
      ompCreateModelPreference: modelId ? { modelId, thinkingOptionId } : null,
    }).catch((error: unknown) => {
      console.warn("[Desktop] Failed to sync the remembered OMP create model", error);
    });
  }, [
    ready,
    serverId,
    modelId,
    thinkingOptionId,
    syncedModelId,
    syncedThinkingOptionId,
    patchConfig,
  ]);

  return null;
}

function HostSessionManager() {
  const hosts = useHosts();

  if (hosts.length === 0) {
    return null;
  }

  return (
    <>
      {hosts.map((daemon) => (
        <ManagedDaemonSession key={daemon.serverId} daemon={daemon} />
      ))}
    </>
  );
}

export function useEarliestOnlineHostServerId(): string | null {
  const store = getHostRuntimeStore();
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribeAll = store.subscribeAll(listener);
      const unsubscribeHostList = store.subscribeHostList(listener);
      return () => {
        unsubscribeAll();
        unsubscribeHostList();
      };
    },
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    () => store.getEarliestOnlineHostServerId(),
    () => store.getEarliestOnlineHostServerId(),
  );
}

function useDaemonStartLastError(): string | null {
  const service = getDaemonStartService({ store: getHostRuntimeStore() });
  return useSyncExternalStore(
    (listener) => service.subscribe(listener),
    () => service.getLastError(),
    () => service.getLastError(),
  );
}

function useDaemonStartIsRunning(): boolean {
  const service = getDaemonStartService({ store: getHostRuntimeStore() });
  return useSyncExternalStore(
    (listener) => service.subscribe(listener),
    () => service.isRunning(),
    () => service.isRunning(),
  );
}

const STARTUP_GIVE_UP_TIMEOUT_MS = 5_000;

async function shouldStartBuiltInDaemon(): Promise<boolean> {
  if (!shouldUseDesktopDaemon()) {
    return false;
  }
  if (hasConfiguredLocalDaemonOverride()) {
    return false;
  }
  const settings = await loadDesktopSettings();
  return settings.daemon.manageBuiltInDaemon;
}

function HostRuntimeBootstrapProvider({ children }: { children: ReactNode }) {
  const [startupSettled, setStartupSettled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const store = getHostRuntimeStore();
    const daemonStartService = getDaemonStartService({ store });
    void startHostRuntimeBootstrap({
      store,
      daemonStartService,
      shouldStartDaemon: shouldStartBuiltInDaemon,
    }).finally(() => {
      if (!cancelled) setStartupSettled(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const anyOnlineHostServerId = useEarliestOnlineHostServerId();
  const daemonStartError = useDaemonStartLastError();
  const daemonStartIsRunning = useDaemonStartIsRunning();
  const [hasGivenUpWaitingForHost, setHasGivenUpWaitingForHost] = useState(false);
  const isDesktopRuntime = shouldUseDesktopDaemon();
  const startupBlocker = useMemo(
    () =>
      resolveStartupBlocker({
        isDesktopRuntime,
        anyOnlineHostServerId,
        daemonStartIsRunning,
        daemonStartError,
      }),
    [anyOnlineHostServerId, daemonStartError, daemonStartIsRunning, isDesktopRuntime],
  );
  const shouldRunGiveUpTimer = shouldRunStartupGiveUpTimer({
    startupBlocker,
    anyOnlineHostServerId,
    hasGivenUpWaitingForHost,
  });

  useEffect(() => {
    if (!shouldRunGiveUpTimer) {
      return;
    }
    const handle = setTimeout(() => {
      setHasGivenUpWaitingForHost(true);
    }, STARTUP_GIVE_UP_TIMEOUT_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [shouldRunGiveUpTimer]);

  const retry = useCallback(() => {
    const daemonStartService = getDaemonStartService({ store: getHostRuntimeStore() });
    void daemonStartService.startIfEnabled({ shouldStart: shouldStartBuiltInDaemon });
  }, []);

  const splashError =
    startupBlocker.kind === "managed-daemon-error" ? startupBlocker.message : null;
  const storeReady = resolveStartupNavigationReady({ startupBlocker });

  const state = useMemo<HostRuntimeBootstrapState>(
    () => ({
      splashError,
      retry,
      hasGivenUpWaitingForHost,
      storeReady,
      startupBlocker,
      startupSettled,
    }),
    [splashError, retry, hasGivenUpWaitingForHost, storeReady, startupBlocker, startupSettled],
  );

  return (
    <HostRuntimeBootstrapContext.Provider value={state}>
      {children}
    </HostRuntimeBootstrapContext.Provider>
  );
}

export function useStoreReady(): boolean {
  return useContext(HostRuntimeBootstrapContext).storeReady;
}

export function useHostRuntimeBootstrapState(): HostRuntimeBootstrapState {
  return useContext(HostRuntimeBootstrapContext);
}

function DesktopWindowContentReadySignal() {
  const { isLoading } = useAppSettings();
  const notified = useRef(false);

  useEffect(() => {
    const host = getDesktopHost();
    const notify = host?.window?.contentReady;
    if (isLoading || !notify || notified.current || !isWeb) return;
    const signalContentReady = notify;
    let firstFrame = 0;
    let secondFrame = 0;
    let scheduled = false;
    let presenting = false;
    async function notifyContentReady(): Promise<void> {
      if (notified.current || presenting) return;
      presenting = true;
      try {
        await signalContentReady();
        notified.current = true;
      } catch (error) {
        console.error("[startup] Window presentation failed", error);
      } finally {
        presenting = false;
      }
    }
    if (host?.platform === "darwin") {
      // React has committed the layout. The native host requests and waits for
      // a fresh frame; a hidden renderer cannot reliably produce one on its own.
      void notifyContentReady();
      return;
    }
    const afterContentPaint = () => {
      if (scheduled) return;
      scheduled = true;
      firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => void notifyContentReady());
      });
    };
    // Do not hide indefinitely if this platform does not deliver a paint entry.
    const fallback = window.setTimeout(() => void notifyContentReady(), 2_000);
    const observer =
      typeof PerformanceObserver !== "undefined" &&
      PerformanceObserver.supportedEntryTypes?.includes("paint")
        ? new PerformanceObserver((list) => {
            if (list.getEntries().some((entry) => entry.name === "first-contentful-paint")) {
              afterContentPaint();
            }
          })
        : null;
    observer?.observe({ type: "paint", buffered: true });
    return () => {
      observer?.disconnect();
      window.clearTimeout(fallback);
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [isLoading]);
  return null;
}

function DesktopStartupReadySignal() {
  const { startupSettled, startupBlocker } = useHostRuntimeBootstrapState();
  const pathname = usePathname();
  const onlineHost = useEarliestOnlineHostServerId();
  const hosts = useHosts();
  const serverId = parseServerIdFromPathname(pathname) ?? onlineHost ?? hosts[0]?.serverId ?? null;
  const host = useHostRuntimeSnapshot(serverId ?? "");
  const registryLoaded = useHostRegistryLoaded();
  const selectionHydrated = useIsLastWorkspaceSelectionHydrated();
  const layoutHydrated = useWorkspaceLayoutStoreHydrated();
  const settingsLoaded = !useAppSettings().isLoading;
  const notified = useRef(false);
  const ready = isDesktopStartupReady({
    startupSettled,
    startupBlocker,
    pathname,
    registryLoaded,
    selectionHydrated,
    layoutHydrated,
    settingsLoaded,
    host,
  });

  useEffect(() => {
    const notify = getDesktopHost()?.plugins?.startupReady;
    if (!ready || !notify || notified.current) return;
    const signalStartupReady = notify;
    async function notifyStartupReady(): Promise<void> {
      notified.current = true;
      try {
        await signalStartupReady();
      } catch (error) {
        console.error("[startup] Plugin readiness failed", error);
      }
    }
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => void notifyStartupReady());
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [ready]);
  return null;
}

function QueryProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const rowStyle = { flex: 1, flexDirection: "row" } as const;
const flexStyle = { flex: 1 } as const;

interface AppContainerProps {
  children: ReactNode;
  chromeEnabled?: boolean;
}

const DEV_BUILD_LABEL = process.env.EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL?.trim() || null;

function AppContainer({ children, chromeEnabled: chromeEnabledOverride }: AppContainerProps) {
  const keyboardActionDispatcher = useKeyboardActionDispatcher();
  const { t } = useTranslation();
  const daemons = useHosts();
  const { settings, updateSettings } = useAppSettings();
  const toggleMobileAgentList = usePanelStore((state) => state.toggleMobileAgentList);
  const toggleDesktopAgentList = usePanelStore((state) => state.toggleDesktopAgentList);
  const exitFocusMode = usePanelStore((state) => state.exitFocusMode);
  const isFocusModeEnabled = usePanelStore((state) => state.desktop.focusModeEnabled);
  const isDesktopAgentListOpen = usePanelStore((state) => state.desktop.agentListOpen);
  const sidebarWidth = usePanelStore((state) => state.sidebarWidth);
  const { width: viewportWidth } = useWindowDimensions();
  const activeProjectSelection = useActiveProjectSelection();
  const activeProjectName = useSessionStore((state) => {
    if (!activeProjectSelection) return null;
    const project = state.sessions[activeProjectSelection.serverId]?.projects.get(
      activeProjectSelection.projectId,
    );
    return (
      project?.projectCustomName ??
      project?.projectDisplayName ??
      projectDisplayNameFromProjectId(activeProjectSelection.projectId)
    );
  });

  useEffect(() => {
    const setContextMenuLabels = getDesktopHost()?.menu?.setContextMenuLabels;
    if (!setContextMenuLabels) {
      return;
    }
    void setContextMenuLabels({
      addToDictionary: t("contextMenu.addToDictionary"),
      clear: t("contextMenu.clear"),
      copy: t("contextMenu.copy"),
      copyAddress: t("contextMenu.copyAddress"),
      copyImage: t("contextMenu.copyImage"),
      cut: t("contextMenu.cut"),
      inspectElement: t("contextMenu.inspectElement"),
      noSuggestions: t("contextMenu.noSuggestions"),
      openExternal: t("contextMenu.openExternal"),
      paste: t("contextMenu.paste"),
      quitApp: t("contextMenu.quitApp"),
      saveImageAs: t("contextMenu.saveImageAs"),
      selectAll: t("contextMenu.selectAll"),
      showApp: t("contextMenu.showApp"),
    }).catch((error: unknown) => {
      console.error("[desktop-menu] Failed to synchronize context menu labels", error);
    });
  }, [t]);

  const cycleTheme = useCallback(() => {
    void updateSettings({ theme: getNextThemePreference(settings.theme) });
  }, [settings.theme, updateSettings]);

  const isCompactLayout = useIsCompactFormFactor();
  const isTouchInteraction = useTouchInteraction();
  useCompactWebViewportZoomLock(isCompactLayout);
  const pathname = usePathname();
  const isWorkspaceRoute = parseHostWorkspaceRouteFromPathname(pathname) !== null;
  const isWorkspaceFocusModeEnabled = isWorkspaceRoute && isFocusModeEnabled;
  const chromeEnabled = chromeEnabledOverride ?? daemons.length > 0;
  const hasMountedDesktopSidebar = useLatchedBoolean(chromeEnabled);
  const toggleAgentList = isCompactLayout ? toggleMobileAgentList : toggleDesktopAgentList;
  const toggleDesktopSidebars = useCallback(() => {
    // The focused workspace owns its layout key, its checkout, and therefore the
    // only correct answer to "is the explorer open". Let it decide when there is
    // one: the pathname alone cannot identify the active workspace, because
    // desktop cold-starts at "/" and restores the workspace from route params.
    if (keyboardActionDispatcher.dispatch({ id: "sidebar.toggle.both", scope: "sidebar" })) {
      return;
    }
    // Off a workspace route there is no explorer — only the agent list.
    toggleAgentList();
  }, [keyboardActionDispatcher, toggleAgentList]);
  // TODO: stop matching pathname here as a branch. `chromeEnabled` should not
  // conflate workspace/project-specific chrome (sidebar, mobile gesture) with
  // global concerns like keyboard shortcuts. Split those out so settings (and
  // other non-workspace routes) don't need a special-case to keep shortcuts alive.
  const keyboardShortcutsEnabled = chromeEnabled || pathname.startsWith("/settings");

  useKeyboardShortcuts({
    enabled: keyboardShortcutsEnabled,
    isMobile: isCompactLayout,
    isWorkspaceFocusModeEnabled,
    toggleAgentList,
    toggleBothSidebars: toggleDesktopSidebars,
    exitFocusMode,
    cycleTheme,
  });

  useGlobalNewWorkspaceAction();

  const appContentMinimumWidth = resolveDesktopAppContentMinimum({
    isSettingsRoute: pathname.includes("/settings"),
  });
  const desktopSidebarMounted = hasMountedDesktopSidebar && !isWorkspaceFocusModeEnabled;
  const desktopSidebarVisible = resolveDesktopSidebarVisibility({
    chromeEnabled,
    isCompactLayout,
    isMounted: desktopSidebarMounted,
    isOpen: isDesktopAgentListOpen,
    canShare: canDesktopAppSidebarShare({
      contentMinimumWidth: appContentMinimumWidth,
      requestedSidebarWidth: resolveRequestedSidebarWidth({
        sidebarWidth,
        isTouchInteraction,
        touchWidthLimit: viewportWidth - appContentMinimumWidth,
      }),
      viewportWidth,
    }),
  });
  const hasWindowTitlebar = !isCompactLayout && getIsElectronRuntime();
  const sidebarChrome = (
    <SidebarChrome
      mounted={isCompactLayout ? chromeEnabled : desktopSidebarMounted}
      visible={isCompactLayout ? chromeEnabled : desktopSidebarVisible}
      keyboardShortcutsEnabled={keyboardShortcutsEnabled}
    />
  );
  const workspaceChrome = (
    <View style={rowStyle}>
      {!isCompactLayout ? sidebarChrome : null}
      {isCompactLayout ? (
        <CompactExplorerSidebarHost enabled={chromeEnabled}>
          <View style={flexStyle}>{children}</View>
        </CompactExplorerSidebarHost>
      ) : (
        <View style={flexStyle}>{children}</View>
      )}
    </View>
  );

  const surface = (
    <View style={layoutStyles.surfaceFill}>
      {hasWindowTitlebar ? (
        <DesktopWindowTitlebar
          projectName={activeProjectName}
          sidebarControlsEnabled={chromeEnabled && !isWorkspaceFocusModeEnabled}
        />
      ) : null}
      <WindowChromeRegion corners={hasWindowTitlebar ? "none" : "both"}>
        {workspaceChrome}
      </WindowChromeRegion>
      <FloatingPanelPortalHost />
      {isCompactLayout ? sidebarChrome : null}
      <DownloadToast />
      <CommandCenterRootActions />
      <CommandCenterWorkspaceActions />
      <PluginCommandCenterActions />
      <WorkspacePinShortcutHandler />
      <CommandCenter />
      <AddProjectFlowHost />
      <HostChooserModal />
      <WorkspaceSetupDialog />
      <KeyboardShortcutsDialog />
      <AppDiagnosticHost />
      <ConfirmDialogHost />
      <CloseChoiceDialogHost />
      <QuittingOverlay />
    </View>
  );

  return (
    <DesktopWindowTitlebarActionsProvider>
      <CommandCenterProvider>{surface}</CommandCenterProvider>
    </DesktopWindowTitlebarActionsProvider>
  );
}

function DesktopWindowTitlebar({
  projectName,
  sidebarControlsEnabled,
}: {
  projectName: string | null;
  sidebarControlsEnabled: boolean;
}) {
  const { theme } = useUnistyles();
  const sidebarToggle = useMemo(
    () =>
      sidebarControlsEnabled ? <WindowSidebarMenuToggle testID="window-sidebar-toggle" /> : null,
    [sidebarControlsEnabled],
  );
  return (
    <View style={layoutStyles.windowTitlebar} testID="desktop-window-titlebar">
      <ScreenHeader
        chrome
        left={sidebarToggle}
        right={
          <>
            <DesktopWindowTitlebarActionsHost />
            {DEV_BUILD_LABEL ? (
              <View
                pointerEvents="none"
                style={layoutStyles.devBuildBadge}
                testID="dev-build-label"
                accessibilityLabel={`Development build: ${DEV_BUILD_LABEL}`}
              >
                <GitBranch size={12} color={theme.colors.accentForeground} />
                <Text numberOfLines={1} ellipsizeMode="tail" style={layoutStyles.devBuildBadgeText}>
                  {DEV_BUILD_LABEL}
                </Text>
              </View>
            ) : null}
          </>
        }
        rightStyle={layoutStyles.windowTitlebarRight}
      />
      {projectName ? (
        <View
          pointerEvents="none"
          style={layoutStyles.windowProjectTitle}
          testID="window-active-project-title"
        >
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={layoutStyles.windowProjectTitleText}
          >
            {projectName}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function SidebarChrome({
  mounted,
  visible,
  keyboardShortcutsEnabled,
}: {
  mounted: boolean;
  visible: boolean;
  keyboardShortcutsEnabled: boolean;
}) {
  const isCompactLayout = useIsCompactFormFactor();
  const isOpen = usePanelStore((state) =>
    selectIsAgentListOpen(state, { isCompact: isCompactLayout }),
  );
  const active = visible && isOpen;
  return (
    <SidebarModelProvider active={active}>
      {mounted ? <LeftSidebar active={active} /> : null}
      <WorkspaceShortcutTargetsSubscriber enabled={keyboardShortcutsEnabled} />
    </SidebarModelProvider>
  );
}

function ProvidersWrapper({ children }: { children: ReactNode }) {
  return (
    <AppearanceProvider>
      <DesktopWindowControlsSync />
      <HostSessionManager />
      <FaviconStatusSync />
      {children}
    </AppearanceProvider>
  );
}

function DesktopWindowControlsSync() {
  const { isLoading } = useAppSettings();
  const { theme } = useUnistyles();
  const foreground = theme.colors.foreground;

  useEffect(() => {
    if (isLoading || isNative) return;
    void updateDesktopWindowControls({
      // The HTML titlebar paints the shared backdrop beneath native controls.
      backgroundColor: "#00000000",
      height: HEADER_INNER_HEIGHT,
      foregroundColor: foreground,
      trafficLightOffsetY: -5,
    }).catch((error) => {
      console.warn("[DesktopWindow] Failed to update window controls overlay", error);
    });
  }, [isLoading, foreground]);

  return null;
}

interface OpenProjectEventPayload {
  path?: unknown;
}

interface PendingOpenProjectRequest {
  id: number;
  serverId: string;
  path: string;
}

let nextOpenProjectRequestId = 1;

function OpenProjectListener() {
  const chooseHost = useHostChooser();
  const hostRegistryLoaded = useHostRegistryLoaded();
  const [request, setRequest] = useState<PendingOpenProjectRequest | null>(null);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const openProject = useOpenProject(request?.serverId ?? null);

  const openPathOnChosenHost = useCallback(
    (path: string) => {
      const nextPath = path.trim();
      if (!nextPath) {
        return;
      }

      if (!hostRegistryLoaded) {
        setPendingPath(nextPath);
        return;
      }

      chooseHost({
        title: "Choose host",
        onChooseHost: (serverId) => {
          setRequest({
            id: nextOpenProjectRequestId++,
            serverId,
            path: nextPath,
          });
        },
      });
    },
    [chooseHost, hostRegistryLoaded],
  );

  useEffect(() => {
    if (!hostRegistryLoaded || !pendingPath) {
      return;
    }
    const nextPath = pendingPath;
    setPendingPath(null);
    openPathOnChosenHost(nextPath);
  }, [hostRegistryLoaded, openPathOnChosenHost, pendingPath]);

  useEffect(() => {
    if (!request) {
      return;
    }
    let cancelled = false;
    void openProject(request.path).then((result) => {
      if (cancelled) {
        return null;
      }

      if (!result.ok) {
        setRequest((current) => (current?.id === request.id ? null : current));
        return null;
      }

      setRequest((current) => (current?.id === request.id ? null : current));
      return null;
    });
    return () => {
      cancelled = true;
    };
  }, [openProject, request]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void getDesktopHost()
      ?.getPendingOpenProject?.()
      ?.then((pending) => {
        if (!disposed && pending) {
          openPathOnChosenHost(pending);
        }
        return;
      })
      .catch(() => undefined);

    // Listen for hot-start paths relayed via the second-instance event.
    void listenToDesktopEvent<OpenProjectEventPayload>("open-project", (payload) => {
      if (disposed) {
        return;
      }
      const nextPath = typeof payload?.path === "string" ? payload.path.trim() : "";
      openPathOnChosenHost(nextPath);
    })
      .then((dispose) => {
        if (disposed) {
          dispose();
          return;
        }
        unlisten = dispose;
        return;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openPathOnChosenHost]);

  return null;
}

function AppWithSidebar({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const hosts = useHosts();
  const storeReady = useStoreReady();
  const routeServerId = useMemo(() => parseServerIdFromPathname(pathname), [pathname]);
  const routeHasKnownHost =
    routeServerId !== null && hosts.some((host) => host.serverId === routeServerId);
  const shouldShowAppChrome =
    storeReady &&
    (pathname === "/open-project" ||
      pathname === "/sessions" ||
      pathname === "/file-preview" ||
      /^\/plugin\/[^/]+\/(?:sidebar|surface)\/[^/]+\/?$/.test(pathname) ||
      routeHasKnownHost);

  return <AppContainer chromeEnabled={shouldShowAppChrome}>{children}</AppContainer>;
}

function FaviconStatusSync() {
  useFaviconStatus();
  return null;
}

const ROOT_STACK_SCREEN_OPTIONS = {
  headerShown: false,
  animation: "none" as const,
};

function RootStack() {
  const storeReady = useStoreReady();
  return (
    <ThemedStack screenOptions={ROOT_STACK_SCREEN_OPTIONS}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={storeReady}>
        <Stack.Screen name="welcome" />
        <Stack.Screen name="settings/index" />
        <Stack.Screen name="settings/[section]" />
        {/* Sidebar and command center pushes should keep Back, not duplicate these screens. */}
        <Stack.Screen name="open-project" dangerouslySingular />
        <Stack.Screen name="sessions" dangerouslySingular />
        <Stack.Screen name="file-preview" />
        <Stack.Screen name="plugin/[pluginId]/[contributionKind]/[contributionId]" />
      </Stack.Protected>
      <Stack.Screen name="h/[serverId]" />
      <Stack.Screen name="settings/hosts/[serverId]/index" />
      <Stack.Screen name="settings/hosts/[serverId]/[hostSection]" />
      <Stack.Screen name="settings/hosts/[serverId]/projects/index" />
      <Stack.Screen name="settings/hosts/[serverId]/projects/[projectId]" />
    </ThemedStack>
  );
}

function WorkspaceRouteNavigationBridge() {
  const navigationRef = useNavigationContainerRef();

  useEffect(() => {
    return registerWorkspaceRouteNavigationRef(navigationRef);
  }, [navigationRef]);

  return null;
}

function AppShell() {
  return (
    <MobilePanelsProvider>
      <OpenProjectListener />
      <PairingLinkListener />
      <AgentNavigationListener />
      <AppWithSidebar>
        <WorkspaceRouteNavigationBridge />
        <RootStack />
      </AppWithSidebar>
    </MobilePanelsProvider>
  );
}

function RuntimeProviders({ children }: { children: ReactNode }) {
  return (
    <HostRuntimeBootstrapProvider>
      <PluginRuntime />
      <DesktopOmpCreateModelSync />
      <PushNotificationRouter />
      <DesktopStartupReadySignal />
      <SidebarCalloutProvider>
        <DesktopUpdateProvider>
          <ProvidersWrapper>
            <PluginOverlays />
            {children}
          </ProvidersWrapper>
        </DesktopUpdateProvider>
      </SidebarCalloutProvider>
    </HostRuntimeBootstrapProvider>
  );
}

// PortalProvider must stay inside normal app-wide context providers.
// `@gorhom/portal` renders portaled children at the host's location in the
// tree, so any context a portaled sheet might consume (QueryClient, theme,
// auth, settings, ...) must wrap PortalProvider, not be wrapped by it.
// BottomSheetModalProvider is the exception: Gorhom modals consume portal
// context and need one shared provider for sibling sheets to stack.
function RootProviders({ children }: { children: ReactNode }) {
  return (
    <KeyboardActionDispatcherProvider>
      <WindowChromeProvider>
        <KeyboardProvider>
          <KeyboardShiftProvider>
            <ToastProvider>
              <PortalProvider>
                <BottomSheetModalProvider>{children}</BottomSheetModalProvider>
              </PortalProvider>
            </ToastProvider>
          </KeyboardShiftProvider>
        </KeyboardProvider>
      </WindowChromeProvider>
    </KeyboardActionDispatcherProvider>
  );
}

function recordUserActivity(): void {
  getHostRuntimeStore().recordUserActivity();
}

function RootAppTree() {
  return (
    <GestureHandlerRootView
      style={flexStyle}
      onTouchStart={recordUserActivity}
      onTouchEnd={recordUserActivity}
      onTouchCancel={recordUserActivity}
    >
      <PluginBackground />
      <View style={[layoutStyles.surfaceFill, layoutStyles.wallpaperContent]}>
        <RootProviders>
          <RuntimeProviders>
            <AppShell />
            <ExternalFileDropPreview />
            <VisualFeedbackHost />
          </RuntimeProviders>
        </RootProviders>
      </View>
    </GestureHandlerRootView>
  );
}

export default function RootLayout() {
  useEffect(() => installWebScrollbarStyles(), []);
  useEffect(() => {
    if (isIPadWeb()) return installWebVisualViewport();
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        void flushDraftPersistStorage();
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <QueryProvider>
      <I18nProvider>
        <SafeAreaProvider>
          <DesktopWindowContentReadySignal />
          <RootErrorBoundary>
            <RootAppTree />
          </RootErrorBoundary>
        </SafeAreaProvider>
      </I18nProvider>
    </QueryProvider>
  );
}

const layoutStyles = StyleSheet.create((theme) => ({
  surfaceFill: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  wallpaperContent: {
    position: "relative",
    zIndex: 1,
  },
  windowTitlebar: {
    position: "relative",
    flexShrink: 0,
  },
  windowTitlebarRight: {
    maxWidth: "25%",
  },
  windowProjectTitle: {
    position: "absolute",
    top: 0,
    left: "25%",
    right: "25%",
    zIndex: 10,
    height: HEADER_INNER_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  windowProjectTitleText: {
    maxWidth: "100%",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  devBuildBadge: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  devBuildBadgeText: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
}));
