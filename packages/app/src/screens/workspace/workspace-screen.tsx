import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { JsonValue } from "@omp-desktop/protocol/agent-types";
import { getOpenAgentTabLabel } from "@omp-desktop/protocol/agent-labels";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import {
  createElement,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useIsFocused } from "@react-navigation/native";
import {
  BackHandler,
  Keyboard,
  Pressable,
  Text,
  View,
  StyleSheet as RNStyleSheet,
} from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, type Href } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { ChevronDown, PanelRight } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import { PluginWorkspaceMenu, usePluginTabMenuEntries } from "@/plugins/menus";
import invariant from "tiny-invariant";
import { SidebarMenuToggle } from "@/components/headers/menu-header";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { ScreenHeader } from "@/components/headers/screen-header";
import { WorkspaceHeaderActions } from "./workspace-header-actions";
import { DesktopWindowTitlebarActions } from "@/components/desktop-window-titlebar-actions";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import type { ShortcutKey } from "@/utils/format-shortcut";
import {
  FloatingPanelPortalHost,
  FloatingPanelPortalHostNameProvider,
} from "@/components/ui/floating-panel-portal";
import { SplitContainer } from "@/components/split-container";
import { RetainedPanel } from "@/components/retained-panel";
import { WorkspaceScriptsButton } from "@/screens/workspace/workspace-scripts-button";
import { ImportSessionSheet } from "@/components/import-session-sheet";
import { useToast } from "@/contexts/toast-context";
import { getOrCreateClientId } from "@/utils/client-id";
import { selectIsAgentListOpen, usePanelStore } from "@/stores/panel-store";
import { toggleDesktopSidebarsWithCheckoutIntent } from "@/utils/desktop-sidebar-toggle";
import {
  isSidePanelOpen,
  openSupportingTab,
  openTabInSidePanel,
  toggleSidePanel,
  useIsSidePanelOpen,
} from "@/workspace-tabs/side-panel";
import { type ExplorerCheckoutContext } from "@/stores/explorer-checkout-context";
import { traceInstant } from "@/performance/native-trace";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { requestAgentAttentionRead } from "@/stores/agent-attention-read-store";
import { navigateToWorkspaceTab } from "@/stores/navigation-active-workspace-store/navigation";
import {
  canDismissPaneInLayout,
  collectAllTabs,
  DEFAULT_PANE_ID,
  findBottomTerminalPaneId,
  findPaneById,
  FOCUSED_PANE_PLACEMENT,
  selectSidePanelPaneId,
  type WorkspaceTabPlacement,
  useWorkspaceLayoutStore,
  useWorkspaceLayoutStoreHydrated,
} from "@/stores/workspace-layout-store";
import {
  buildProjectLayoutKey,
  buildWorkspaceTabPersistenceKey,
  type WorkspaceTab,
  type WorkspaceTabTarget,
} from "@/workspace-tabs/model";
import { ensureProjectLayoutsMigrated } from "@/workspace-tabs/project-scope";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import { buildWorkspaceKeyboardHandlerId } from "@/keyboard/handler-id";
import type {
  KeyboardActionDefinition,
  WorkspacePanelTarget,
} from "@/keyboard/keyboard-action-dispatcher";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { normalizeWorkspaceTabTarget, workspaceTabTargetsEqual } from "@/workspace-tabs/identity";
import {
  closeWorkspaceDraftTab,
  resolveClosedTabWorkspaceArchives,
} from "@/workspace-tabs/close-cleanup";
import { isWorkspaceSidePanelToolTarget } from "@/workspace-tabs/side-panel-target";
import { useVisibleAgentIds } from "./visible-agent-ids";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { prefetchProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useBackgroundProcessTerminalTabs } from "@/background-processes/terminal-tabs";
import { RuntimeResourceSheet } from "@/panels/runtime-resource-list";
import {
  shouldSeedWorkspaceSetupTab,
  useWorkspaceSetupStore,
} from "@/stores/workspace-setup-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { useWorkspaceTerminalSessionRetention } from "@/terminal/hooks/use-workspace-terminal-session-retention";
import type { CheckoutStatusPayload } from "@/git/use-status-query";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useArchiveAgent } from "@/hooks/use-archive-agent";
import { archiveEmptyWorkspace } from "@/workspace/workspace-archive";
import { isWorkspaceArchivePending } from "@/contexts/session-workspace-upserts";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { buildProviderCommand } from "@/utils/provider-command-templates";
import { generateDraftId } from "@/stores/draft-keys";
import { resolveWorkspaceRouteId } from "@/utils/workspace-identity";
import { useOpenAgentTabLabels } from "@/subagents/use-open-agent-tab-labels";
import {
  WorkspaceTabPresentationResolver,
  WorkspaceTabIcon,
  WorkspaceTabOptionRow,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import {
  useWorkspaceTabRename,
  WorkspaceTabRenameModal,
} from "@/screens/workspace/use-workspace-tab-rename";
import { MobileTabTrailingAccessory } from "@/screens/workspace/workspace-tab-trailing-accessory";
import {
  WorkspaceDesktopTabsRow,
  type WorkspaceDesktopTabRowItem,
} from "@/screens/workspace/workspace-desktop-tabs-row";
import {
  buildWorkspaceTabMenuEntries,
  type WorkspaceTabMenuLabels,
} from "@/screens/workspace/workspace-tab-menu";
import { WorkspaceNewTabMenuContent } from "@/screens/workspace/workspace-new-tab-menu";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  resolveWorkspaceHeaderRenderState,
  type WorkspaceHeaderCheckoutState,
} from "@/screens/workspace/workspace-header-source";
import {
  resolveWorkspaceRouteState,
  type WorkspaceRouteState,
} from "@/screens/workspace/workspace-route-state";
import { renderWorkspaceRouteGate } from "@/screens/workspace/workspace-route-state-views";
import { useWorkspaceRecovery } from "@/workspace-recovery/use-workspace-recovery";
import type { WorkspaceRecoveryModel } from "@/workspace-recovery/model";
import {
  buildWorkspaceTabSnapshot,
  deriveWorkspaceAgentVisibility,
  workspaceAgentVisibilityEqual,
} from "@/workspace-tabs/agent-visibility";
import { deriveWorkspacePaneState } from "@/screens/workspace/workspace-pane-state";
import {
  buildWorkspacePaneContentModel,
  WorkspacePaneContent,
  type WorkspacePaneContentModel,
} from "@/screens/workspace/workspace-pane-content";
import { useMountedTabSet } from "@/screens/workspace/use-mounted-tab-set";
import { WorkspaceFocusProvider } from "@/workspace/focus";
import type { NewTabSelection } from "@/workspace-tabs/new-tab";
import {
  NewTabLauncherProvider,
  type NewTabLauncher,
  type WorkspaceTabLaunchDestination,
} from "@/workspace-tabs/launcher";
import type { TerminalTabDestination } from "@/screens/workspace/terminals/use-workspace-terminals";
import {
  buildBulkCloseConfirmationMessage,
  type BulkCloseConfirmationLabels,
  classifyBulkClosableTabs,
  closeBulkWorkspaceTabs,
} from "@/screens/workspace/workspace-bulk-close";
import { resolveCloseAgentTabPolicy } from "@/subagents";
import {
  getPanelInstanceAttributes,
  useModifiedPanelTabIds,
} from "@/panels/panel-instance-attributes";
import { findAdjacentPane } from "@/utils/split-navigation";
import {
  getIsElectronRuntime,
  supportsDesktopPaneSplits,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import type { SurfaceBackdrop } from "@/styles/surface-backdrop";
import {
  buildHostRootRoute,
  buildHostProjectRoute,
  buildSettingsHostRoute,
} from "@/utils/host-routes";
import { useWorkspaceTerminals } from "@/screens/workspace/terminals/use-workspace-terminals";
import {
  resolveWorkspaceTabWorkspaceId,
  resolveWorkspaceToolSelection,
  type WorkspaceToolSelection,
} from "@/workspace-tabs/tool-workspace-selection";
import {
  createWorkspaceFileTabTarget,
  normalizeWorkspaceFileLocation,
  type WorkspaceFileLocation,
  type WorkspaceFileOpenRequest,
} from "@/workspace/file-open";
import { RenderProfile } from "@/utils/render-profiler";
import { useWorkspaceCheckoutStatus } from "@/screens/workspace/use-workspace-checkout-status";
import { useHasPullRequest } from "@/panels/pull-request";
import { fileStateForFilesView } from "@/panels/file/state";

const WORKSPACE_FLOATING_PANEL_PORTAL_HOST_PREFIX = "workspace-floating-panels";
const EMPTY_UI_TABS: WorkspaceTab[] = [];
const EMPTY_WORKSPACE_SCRIPTS: WorkspaceDescriptor["scripts"] = [];
const EMPTY_PINNED_AGENT_IDS = new Set<string>();
const EMPTY_SET = new Set<string>();

function getWorkspaceScripts(
  workspaceDescriptor: WorkspaceDescriptor | null | undefined,
): WorkspaceDescriptor["scripts"] {
  return workspaceDescriptor?.scripts ?? EMPTY_WORKSPACE_SCRIPTS;
}

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedPanelRight = withUnistyles(PanelRight);

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const GATED_WORKSPACE_HEADER_LEFT = <SidebarMenuToggle />;

interface WorkspaceScreenProps {
  serverId: string;
  workspaceId: string;
  isRouteFocused?: boolean;
  recoveryRequested?: boolean;
  recoveryAgentId?: string | null;
}

type WorkspaceScreenContentProps = WorkspaceScreenProps & {
  isRouteFocused: boolean;
  recoveryRequested: boolean;
  recoveryAgentId: string | null;
};

function trimNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getFallbackTabOptionLabel(
  tab: WorkspaceTabDescriptor,
  labels: {
    newTab: string;
    newAgent: string;
    setup: string;
    workspace: string;
    terminal: string;
    agent: string;
    changes: string;
    files: string;
    pullRequest: string;
  },
): string {
  if (tab.target.kind === "new_tab") {
    return labels.newTab;
  }
  if (tab.target.kind === "draft") {
    return labels.newAgent;
  }
  if (tab.target.kind === "setup") {
    return labels.setup;
  }
  if (tab.target.kind === "workspace_overview") {
    return labels.workspace;
  }
  if (tab.target.kind === "quick_actions") {
    return i18n.t("quickActions.title");
  }
  if (tab.target.kind === "terminal" || tab.target.kind === "background_process") {
    return labels.terminal;
  }
  if (tab.target.kind === "file") {
    return tab.target.path.split("/").findLast(Boolean) ?? tab.target.path;
  }
  if (tab.target.kind === "local_file") {
    return tab.target.name;
  }
  if (tab.target.kind === "working_diff") {
    const path = tab.target.focusPath;
    return path ? (path.split("/").findLast(Boolean) ?? path) : labels.changes;
  }
  if (tab.target.kind === "files") {
    return labels.files;
  }
  if (tab.target.kind === "pull_request") {
    return labels.pullRequest;
  }
  if (tab.target.kind === "commit_diff") {
    return tab.target.sha.slice(0, 7);
  }
  if (tab.target.kind === "agent_btw") {
    return i18n.t("agentBtw.title");
  }
  return labels.agent;
}

function getFallbackTabOptionDescription(
  tab: WorkspaceTabDescriptor,
  labels: {
    newTab: string;
    newAgent: string;
    workspaceSetup: string;
    workspace: string;
    agent: string;
    terminal: string;
    changes: string;
    files: string;
    pullRequest: string;
  },
): string {
  if (tab.target.kind === "new_tab") {
    return labels.newTab;
  }
  if (tab.target.kind === "draft") {
    return labels.newAgent;
  }
  if (tab.target.kind === "setup") {
    return labels.workspaceSetup;
  }
  if (tab.target.kind === "workspace_overview") {
    return labels.workspace;
  }
  if (tab.target.kind === "quick_actions") {
    return i18n.t("quickActions.title");
  }
  if (tab.target.kind === "agent") {
    return labels.agent;
  }
  if (tab.target.kind === "terminal" || tab.target.kind === "background_process") {
    return labels.terminal;
  }
  if (tab.target.kind === "provider_subagent") {
    return labels.agent;
  }
  if (tab.target.kind === "prompt_analysis") {
    return i18n.t("promptAnalysis.title");
  }
  if (tab.target.kind === "agent_btw") {
    return i18n.t("agentBtw.title");
  }
  if (tab.target.kind === "commit_diff") {
    return tab.target.sha.slice(0, 7);
  }
  if (tab.target.kind === "working_diff") {
    return tab.target.focusPath ?? labels.changes;
  }
  if (tab.target.kind === "files") {
    return labels.files;
  }
  if (tab.target.kind === "pull_request") {
    return labels.pullRequest;
  }
  if (tab.target.kind === "local_file") {
    return tab.target.name;
  }
  if (tab.target.kind === "plugin") {
    return tab.target.panelId;
  }
  return tab.target.path;
}

function isPassiveBackgroundTerminalTab(
  tab: Pick<WorkspaceTabDescriptor, "target" | "state"> | undefined,
): boolean {
  return Boolean(
    tab?.target.kind === "terminal" &&
    tab.state &&
    typeof tab.state === "object" &&
    !Array.isArray(tab.state) &&
    tab.state.backgroundProcessOutput === true,
  );
}

interface MobileWorkspaceTabSwitcherProps {
  tabs: WorkspaceTabDescriptor[];
  activeTabKey: string;
  activeTab: WorkspaceTabDescriptor | null;
  tabSwitcherOptions: ComboboxOption[];
  tabByKey: Map<string, WorkspaceTabDescriptor>;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  onSelectSwitcherTab: (key: string) => void;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCopyAgentId: (agentId: string) => Promise<void> | void;
  onCopyTerminalId: (terminalId: string) => Promise<void> | void;
  onCopyFilePath: (path: string) => Promise<void> | void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCloseTabsAbove: (tabId: string) => Promise<void> | void;
  onCloseTabsBelow: (tabId: string) => Promise<void> | void;
  onCloseOtherTabs: (tabId: string) => Promise<void> | void;
}

function MobileActiveTabTrigger({
  activeTab,
  normalizedServerId,
  normalizedWorkspaceId,
  backdrop,
}: {
  activeTab: WorkspaceTabDescriptor | null;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  backdrop: SurfaceBackdrop;
}) {
  if (!activeTab) {
    return null;
  }

  return (
    <ResolvedMobileActiveTabTrigger
      activeTab={activeTab}
      normalizedServerId={normalizedServerId}
      normalizedWorkspaceId={normalizedWorkspaceId}
      backdrop={backdrop}
    />
  );
}

function ResolvedMobileActiveTabTrigger({
  activeTab,
  normalizedServerId,
  normalizedWorkspaceId,
  backdrop,
}: {
  activeTab: WorkspaceTabDescriptor;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  backdrop: SurfaceBackdrop;
}) {
  const { t } = useTranslation();
  return (
    <WorkspaceTabPresentationResolver
      tab={activeTab}
      serverId={normalizedServerId}
      workspaceId={normalizedWorkspaceId}
    >
      {(presentation) => (
        <>
          <View style={styles.switcherTriggerIcon} testID="workspace-active-tab-icon">
            <WorkspaceTabIcon presentation={presentation} active backdrop={backdrop} />
          </View>

          <Text style={styles.switcherTriggerText} numberOfLines={1}>
            {presentation.titleState === "loading"
              ? t("workspace.tabs.loading")
              : presentation.label}
          </Text>
        </>
      )}
    </WorkspaceTabPresentationResolver>
  );
}

function WorkspaceDocumentTitleEffect({
  label,
  titleState,
}: {
  label: string;
  titleState: "ready" | "loading";
}) {
  const { t } = useTranslation();
  useEffect(() => {
    if (isNative || typeof document === "undefined") {
      return;
    }
    const resolvedLabel = label.trim();
    document.title =
      titleState === "loading"
        ? t("workspace.tabs.loading")
        : resolvedLabel || t("workspace.tabs.fallback.workspace");
  }, [label, titleState, t]);

  return null;
}

function switcherTriggerStyle({ pressed }: { pressed?: boolean }) {
  return [styles.switcherTrigger, Boolean(pressed) && styles.switcherTriggerPressed];
}

function MobileWorkspaceTabOption({
  tab,
  tabIndex,
  tabCount,
  normalizedServerId,
  normalizedWorkspaceId,
  selected,
  active,
  onPress,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onCopyFilePath,
  onReloadAgent,
  onRenameTab,
  onCloseTab,
  onCloseTabsAbove,
  onCloseTabsBelow,
  onCloseOtherTabs,
}: {
  tab: WorkspaceTabDescriptor;
  tabIndex: number;
  tabCount: number;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCopyAgentId: (agentId: string) => Promise<void> | void;
  onCopyTerminalId: (terminalId: string) => Promise<void> | void;
  onCopyFilePath: (path: string) => Promise<void> | void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCloseTabsAbove: (tabId: string) => Promise<void> | void;
  onCloseTabsBelow: (tabId: string) => Promise<void> | void;
  onCloseOtherTabs: (tabId: string) => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const tabMenuLabels = useMemo<WorkspaceTabMenuLabels>(
    () => ({
      copyResumeCommand: t("workspace.tabs.menu.copyResumeCommand"),
      copyAgentId: t("workspace.tabs.menu.copyAgentId"),
      copyTerminalId: t("workspace.tabs.menu.copyTerminalId"),
      copyFilePath: t("workspace.tabs.menu.copyFilePath"),
      revealInFiles: t("workspace.tabs.menu.revealInFiles"),
      revealOutsideWorkspace: t("workspace.tabs.menu.revealOutsideWorkspace"),
      rename: t("workspace.tabs.menu.rename"),
      closeAbove: t("workspace.tabs.menu.closeAbove"),
      closeBelow: t("workspace.tabs.menu.closeBelow"),
      closeLeft: t("workspace.tabs.menu.closeLeft"),
      closeRight: t("workspace.tabs.menu.closeRight"),
      closeOthers: t("workspace.tabs.menu.closeOthers"),
      reloadAgent: t("workspace.tabs.menu.reloadAgent"),
      reloadAgentTooltip: t("workspace.tabs.menu.reloadAgentTooltip"),
      close: t("workspace.tabs.menu.close"),
    }),
    [t],
  );
  const pluginEntries = usePluginTabMenuEntries({
    hostId: normalizedServerId,
    workspaceId: normalizedWorkspaceId,
    target: tab.target,
  });
  const menuTestIDBase = `workspace-tab-menu-${tab.tabId}`;
  const menuEntries = buildWorkspaceTabMenuEntries({
    surface: "mobile",
    serverId: normalizedServerId,
    tab,
    index: tabIndex,
    tabCount,
    menuTestIDBase,
    onCopyResumeCommand,
    onCopyAgentId,
    onCopyTerminalId,
    onCopyFilePath,
    onReloadAgent,
    onRenameTab,
    onCloseTab,
    onCloseTabsBefore: onCloseTabsAbove,
    onCloseTabsAfter: onCloseTabsBelow,
    onCloseOtherTabs,
    labels: tabMenuLabels,
    pluginEntries,
  });

  const fallbackLabels = useMemo(
    () => ({
      newTab: t("workspace.tabs.actions.newTab"),
      newAgent: t("workspace.tabs.fallback.newAgent"),
      setup: t("workspace.tabs.fallback.setup"),
      workspace: t("workspace.tabs.fallback.workspace"),
      terminal: t("workspace.tabs.fallback.terminal"),
      agent: t("workspace.tabs.fallback.agent"),
      changes: t("panels.diff.changesLabel"),
      files: t("panels.files.label"),
      pullRequest: t("panels.pullRequest.label"),
    }),
    [t],
  );
  const fallbackLabel = getFallbackTabOptionLabel(tab, fallbackLabels);
  const trailingAccessory = useMemo(
    () => (
      <MobileTabTrailingAccessory
        menuTestIDBase={menuTestIDBase}
        presentationLabel={fallbackLabel}
        menuEntries={menuEntries}
      />
    ),
    [menuTestIDBase, fallbackLabel, menuEntries],
  );

  const renderPresentation = useCallback(
    (presentation: WorkspaceTabPresentation) => (
      <WorkspaceTabOptionRow
        presentation={presentation}
        selected={selected}
        active={active}
        onPress={onPress}
        trailingAccessory={trailingAccessory}
      />
    ),
    [selected, active, onPress, trailingAccessory],
  );

  return (
    <WorkspaceTabPresentationResolver
      tab={tab}
      serverId={normalizedServerId}
      workspaceId={normalizedWorkspaceId}
    >
      {renderPresentation}
    </WorkspaceTabPresentationResolver>
  );
}

const MobileWorkspaceTabSwitcher = memo(function MobileWorkspaceTabSwitcher({
  tabs,
  activeTabKey,
  activeTab,
  tabSwitcherOptions,
  tabByKey,
  normalizedServerId,
  normalizedWorkspaceId,
  onSelectSwitcherTab,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onCopyFilePath,
  onReloadAgent,
  onRenameTab,
  onCloseTab,
  onCloseTabsAbove,
  onCloseTabsBelow,
  onCloseOtherTabs,
}: MobileWorkspaceTabSwitcherProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<View>(null);
  const tabIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    tabs.forEach((tab, index) => {
      map.set(tab.key, index);
    });
    return map;
  }, [tabs]);

  const handleOpenSwitcher = useCallback(() => {
    Keyboard.dismiss();
    setIsOpen(true);
  }, []);

  const renderTabOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => {
      const tab = tabByKey.get(option.id);
      if (!tab) {
        return <View />;
      }
      const tabIndex = tabIndexByKey.get(tab.key) ?? -1;
      if (tabIndex < 0) {
        return <View />;
      }
      return (
        <MobileWorkspaceTabOption
          tab={tab}
          tabIndex={tabIndex}
          tabCount={tabs.length}
          normalizedServerId={normalizedServerId}
          normalizedWorkspaceId={normalizedWorkspaceId}
          selected={selected}
          active={active}
          onPress={onPress}
          onCopyResumeCommand={onCopyResumeCommand}
          onCopyAgentId={onCopyAgentId}
          onCopyTerminalId={onCopyTerminalId}
          onCopyFilePath={onCopyFilePath}
          onReloadAgent={onReloadAgent}
          onRenameTab={onRenameTab}
          onCloseTab={onCloseTab}
          onCloseTabsAbove={onCloseTabsAbove}
          onCloseTabsBelow={onCloseTabsBelow}
          onCloseOtherTabs={onCloseOtherTabs}
        />
      );
    },
    [
      tabByKey,
      tabIndexByKey,
      tabs.length,
      normalizedServerId,
      normalizedWorkspaceId,
      onCopyResumeCommand,
      onCopyAgentId,
      onCopyTerminalId,
      onCopyFilePath,
      onReloadAgent,
      onRenameTab,
      onCloseTab,
      onCloseTabsAbove,
      onCloseTabsBelow,
      onCloseOtherTabs,
    ],
  );

  return (
    <View style={styles.mobileTabsRow} testID="workspace-tabs-row">
      <Pressable
        ref={anchorRef}
        testID="workspace-tab-switcher-trigger"
        accessibilityRole="button"
        accessibilityLabel={t("workspace.tabs.switcher.trigger", { count: tabs.length })}
        style={switcherTriggerStyle}
        onPress={handleOpenSwitcher}
      >
        {({ pressed }) => (
          <>
            <View style={styles.switcherTriggerLeft}>
              <MobileActiveTabTrigger
                activeTab={activeTab}
                normalizedServerId={normalizedServerId}
                normalizedWorkspaceId={normalizedWorkspaceId}
                backdrop={pressed ? "surface1" : "surface0"}
              />
            </View>
            <ThemedChevronDown size={14} uniProps={mutedColorMapping} />
          </>
        )}
      </Pressable>

      <Combobox
        options={tabSwitcherOptions}
        value={activeTabKey}
        onSelect={onSelectSwitcherTab}
        searchable={false}
        title={t("workspace.tabs.switcher.title")}
        searchPlaceholder={t("workspace.tabs.switcher.searchPlaceholder")}
        open={isOpen}
        onOpenChange={setIsOpen}
        anchorRef={anchorRef}
        renderOption={renderTabOption}
      />
    </View>
  );
});

interface MobileMountedTabSlotProps {
  tabDescriptor: WorkspaceTabDescriptor;
  isVisible: boolean;
  isWorkspaceFocused: boolean;
  isPaneFocused: boolean;
  paneId: string | null;
  buildPaneContentModel: (input: {
    paneId: string | null;
    tab: WorkspaceTabDescriptor;
  }) => WorkspacePaneContentModel;
}

const MobileMountedTabSlot = memo(function MobileMountedTabSlot({
  tabDescriptor,
  isVisible,
  isWorkspaceFocused,
  isPaneFocused,
  paneId,
  buildPaneContentModel,
}: MobileMountedTabSlotProps) {
  const content = useMemo(
    () =>
      buildPaneContentModel({
        paneId,
        tab: tabDescriptor,
      }),
    [buildPaneContentModel, paneId, tabDescriptor],
  );

  return (
    <RenderProfile id={`MobileMountedTabSlot:${tabDescriptor.kind}:${tabDescriptor.tabId}`}>
      <RetainedPanel active={isVisible} style={styles.mobileMountedTabSlot}>
        <WorkspacePaneContent
          content={content}
          isWorkspaceFocused={isWorkspaceFocused}
          isPaneFocused={isPaneFocused}
        />
      </RetainedPanel>
    </RenderProfile>
  );
});

function useStableTabDescriptorMap(tabDescriptors: WorkspaceTabDescriptor[]) {
  const cacheRef = useRef(new Map<string, WorkspaceTabDescriptor>());
  const tabDescriptorMap = useMemo(() => {
    const next = new Map<string, WorkspaceTabDescriptor>();
    for (const tabDescriptor of tabDescriptors) {
      const cachedDescriptor = cacheRef.current.get(tabDescriptor.tabId);
      if (
        cachedDescriptor &&
        cachedDescriptor.key === tabDescriptor.key &&
        cachedDescriptor.kind === tabDescriptor.kind &&
        cachedDescriptor.state === tabDescriptor.state &&
        workspaceTabTargetsEqual(cachedDescriptor.target, tabDescriptor.target)
      ) {
        next.set(tabDescriptor.tabId, cachedDescriptor);
        continue;
      }
      next.set(tabDescriptor.tabId, tabDescriptor);
    }
    return next;
  }, [tabDescriptors]);
  useEffect(() => {
    cacheRef.current = tabDescriptorMap;
  }, [tabDescriptorMap]);

  return tabDescriptorMap;
}

export const WorkspaceScreen = memo(function WorkspaceScreen({
  serverId,
  workspaceId,
  isRouteFocused,
  recoveryRequested,
  recoveryAgentId,
}: WorkspaceScreenProps) {
  const navigationFocused = useIsFocused();
  useEffect(() => {
    traceInstant("paseo.workspace.mount", { serverId, workspaceId });
    return () => {
      traceInstant("paseo.workspace.unmount", { serverId, workspaceId });
    };
  }, [serverId, workspaceId]);
  return (
    <WorkspaceScreenContent
      serverId={serverId}
      workspaceId={workspaceId}
      isRouteFocused={isRouteFocused ?? navigationFocused}
      recoveryRequested={recoveryRequested ?? false}
      recoveryAgentId={recoveryAgentId ?? null}
    />
  );
});

interface UseCloseTabsResult {
  closingTabIds: Set<string>;
  closeTab: (tabId: string, action: () => Promise<void>) => Promise<void>;
}

function useCloseTabs(): UseCloseTabsResult {
  const pendingRef = useRef(new Set<string>());
  const [closingTabIds, setClosingTabIds] = useState<Set<string>>(EMPTY_SET);

  const closeTab = useCallback(async (tabId: string, action: () => Promise<void>) => {
    const normalized = tabId.trim();
    if (!normalized || pendingRef.current.has(normalized)) {
      return;
    }
    pendingRef.current.add(normalized);
    setClosingTabIds(new Set(pendingRef.current));
    try {
      await action();
    } finally {
      pendingRef.current.delete(normalized);
      setClosingTabIds(new Set(pendingRef.current));
    }
  }, []);

  return { closingTabIds, closeTab };
}

type PaneDirection = "left" | "right" | "up" | "down";

function parsePaneDirection(actionId: string): PaneDirection | null {
  const direction = actionId.split(".").pop();
  if (direction === "left" || direction === "right" || direction === "up" || direction === "down") {
    return direction;
  }
  return null;
}

interface RenderWorkspaceContentInput {
  isMissingWorkspaceDirectory: boolean;
  activeTabDescriptor: WorkspaceTabDescriptor | null;
  hasHydratedAgents: boolean;
  hasLoadedTerminals: boolean;
  mountedFocusedPaneTabIds: string[];
  focusedPaneTabDescriptorMap: Map<string, WorkspaceTabDescriptor>;
  isRouteFocused: boolean;
  focusedPaneId: string | null;
  buildMobilePaneContentModel: (input: {
    paneId: string | null;
    tab: WorkspaceTabDescriptor;
  }) => WorkspacePaneContentModel;
}

function renderWorkspaceContent(input: RenderWorkspaceContentInput): React.ReactNode {
  const {
    isMissingWorkspaceDirectory,
    activeTabDescriptor,
    hasHydratedAgents,
    hasLoadedTerminals,
    mountedFocusedPaneTabIds,
    focusedPaneTabDescriptorMap,
    isRouteFocused,
    focusedPaneId,
    buildMobilePaneContentModel,
  } = input;

  if (isMissingWorkspaceDirectory) {
    return (
      <View style={styles.emptyState}>
        <Text style={styles.emptyStateText}>
          Workspace directory is missing. Reload workspace data before opening tabs.
        </Text>
      </View>
    );
  }
  if (!hasHydratedAgents || !hasLoadedTerminals) {
    return (
      <View style={styles.emptyState}>
        <ThemedLoadingSpinner uniProps={mutedColorMapping} />
      </View>
    );
  }
  if (!activeTabDescriptor) {
    return (
      <View style={styles.emptyState}>
        <Text style={styles.emptyStateText}>
          No tabs are available yet. Use New tab to create an agent or terminal.
        </Text>
      </View>
    );
  }
  return mountedFocusedPaneTabIds.map((tabId) => {
    const tabDescriptor = focusedPaneTabDescriptorMap.get(tabId);
    if (!tabDescriptor) {
      return null;
    }
    return (
      <MobileMountedTabSlot
        key={tabId}
        tabDescriptor={tabDescriptor}
        isVisible={isRouteFocused && tabId === activeTabDescriptor.tabId}
        isWorkspaceFocused={isRouteFocused}
        isPaneFocused={tabId === activeTabDescriptor.tabId}
        paneId={focusedPaneId}
        buildPaneContentModel={buildMobilePaneContentModel}
      />
    );
  });
}

interface WorkspaceHeaderFields {
  isGitCheckout: boolean;
}

function buildWorkspaceHeaderCheckoutState(input: {
  isCheckoutStatusLoading: boolean;
  isError: boolean;
  data: CheckoutStatusPayload | undefined;
}): WorkspaceHeaderCheckoutState {
  if (input.isCheckoutStatusLoading) {
    return { kind: "pending" };
  }
  if (input.isError || !input.data) {
    return { kind: "error" };
  }
  return {
    kind: "ready",
    checkout: {
      isGit: input.data.isGit,
      currentBranch: input.data.currentBranch,
    },
  };
}

function deriveWorkspaceHeaderFields(input: {
  workspace: WorkspaceDescriptor | null;
  checkoutState: WorkspaceHeaderCheckoutState;
}): WorkspaceHeaderFields {
  const renderState = resolveWorkspaceHeaderRenderState(input);
  if (renderState.kind !== "ready") {
    return { isGitCheckout: false };
  }
  return { isGitCheckout: renderState.isGitCheckout };
}

function getHostDisplayName(host: { label?: string | null } | null, fallback: string): string {
  const trimmed = host?.label?.trim();
  return trimmed ? trimmed : fallback;
}

function useWorkspaceRouteActions(normalizedServerId: string): {
  handleRetryHost: () => void;
  handleManageHost: () => void;
  handleDismissMissingWorkspace: () => void;
} {
  const router = useRouter();
  const handleRetryHost = useCallback(() => {
    if (!normalizedServerId) {
      return;
    }
    void getHostRuntimeStore().runProbeCycleNow(normalizedServerId);
  }, [normalizedServerId]);
  const handleManageHost = useCallback(() => {
    if (!normalizedServerId) {
      return;
    }
    router.push(buildSettingsHostRoute(normalizedServerId) as Href);
  }, [normalizedServerId, router]);
  const handleDismissMissingWorkspace = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    if (normalizedServerId) {
      router.replace(buildHostRootRoute(normalizedServerId) as Href);
      return;
    }
    router.replace("/" as Href);
  }, [normalizedServerId, router]);

  return {
    handleRetryHost,
    handleManageHost,
    handleDismissMissingWorkspace,
  };
}

function useResolvedWorkspaceRouteState(input: {
  serverId: string;
  workspace: WorkspaceDescriptor | null;
  hasHydratedWorkspaces: boolean;
  recovery: WorkspaceRecoveryModel;
}): WorkspaceRouteState {
  const hosts = useHosts();
  const host = useMemo(
    () => hosts.find((entry) => entry.serverId === input.serverId) ?? null,
    [hosts, input.serverId],
  );
  const hostSnapshot = useHostRuntimeSnapshot(input.serverId);
  const hostName = useMemo(() => getHostDisplayName(host, input.serverId), [host, input.serverId]);
  return useMemo(
    () =>
      resolveWorkspaceRouteState({
        hostName,
        connectionStatus: hostSnapshot?.connectionStatus ?? "connecting",
        lastError: hostSnapshot?.lastError ?? null,
        workspace: input.workspace,
        hasHydratedWorkspaces: input.hasHydratedWorkspaces,
        recovery: input.recovery,
      }),
    [
      hostName,
      hostSnapshot?.connectionStatus,
      hostSnapshot?.lastError,
      input.workspace,
      input.hasHydratedWorkspaces,
      input.recovery,
    ],
  );
}

function shouldInspectWorkspaceRecovery(
  hasHydratedWorkspaces: boolean,
  workspace: WorkspaceDescriptor | null,
  recoveryRequested: boolean,
): boolean {
  return recoveryRequested && hasHydratedWorkspaces && workspace === null;
}

function WorkspaceScreenGateFrame({ children }: { children: ReactNode }) {
  return (
    <>
      <ScreenHeader left={GATED_WORKSPACE_HEADER_LEFT} />
      <View style={styles.centerContent}>{children}</View>
    </>
  );
}

function WorkspacePanelContent({
  launcher,
  content,
}: {
  launcher: NewTabLauncher;
  content: ReactNode;
}) {
  return (
    <NewTabLauncherProvider value={launcher}>
      <View style={styles.content}>{content}</View>
    </NewTabLauncherProvider>
  );
}

function renderWorkspaceScreenGateShell(input: {
  gate: ReactNode;
  workspaceKey: string | null;
}): ReactElement | null {
  if (!input.gate) {
    return null;
  }

  return (
    <WorkspaceFocusProvider workspaceKey={input.workspaceKey}>
      <View style={styles.container}>
        <View style={styles.threePaneRow}>
          <View style={styles.centerColumn}>
            <WorkspaceScreenGateFrame>{input.gate}</WorkspaceScreenGateFrame>
          </View>
        </View>
      </View>
    </WorkspaceFocusProvider>
  );
}

function WorkspaceDocumentTitleEffectSlot({
  tab,
  serverId,
  workspaceId,
  isRouteFocused,
}: {
  tab: WorkspaceTabDescriptor | null;
  serverId: string;
  workspaceId: string;
  isRouteFocused: boolean;
}) {
  if (!isRouteFocused || !isWeb || !tab) {
    return null;
  }

  return (
    <WorkspaceTabPresentationResolver tab={tab} serverId={serverId} workspaceId={workspaceId}>
      {(presentation) => (
        <WorkspaceDocumentTitleEffect
          label={presentation.label}
          titleState={presentation.titleState}
        />
      )}
    </WorkspaceTabPresentationResolver>
  );
}

function buildWorkspaceTerminalScopeKey(serverId: string, workspaceId: string): string | null {
  if (!serverId || !workspaceId) {
    return null;
  }
  return `${serverId}:${workspaceId}`;
}

/**
 * A pane the user acted inside owns the tab: it opens there, and an existing tab
 * moves there. No pane means the open has no opinion beyond the focused pane.
 */
function paneLocalPlacement(paneId: string | null | undefined): WorkspaceTabPlacement {
  return paneId ? { mode: "pane", paneId } : FOCUSED_PANE_PLACEMENT;
}

function canDetectPullRequest(
  isRouteFocused: boolean,
  isGitCheckout: boolean,
  isCompact: boolean,
): boolean {
  return isRouteFocused && isGitCheckout && !isCompact && supportsDesktopPaneSplits();
}

interface WorkspaceTerminalTabActionsInput {
  persistenceKey: string | null;
  openWorkspaceTabFocused: (
    workspaceKey: string,
    target: WorkspaceTabTarget,
    placement?: WorkspaceTabPlacement,
  ) => string | null;
  replaceWorkspaceTabTarget: (
    workspaceKey: string,
    tabId: string,
    target: WorkspaceTabTarget,
  ) => string | null;
  labels: {
    workspacePathUnavailable: string;
    terminalQueued: string;
  };
  toast: {
    error: (message: string) => void;
    show: (message: string) => void;
  };
}

interface WorkspaceTerminalTabActions {
  handleTerminalCreated: (input: {
    terminalId: string;
    workspaceId: string;
    destination: TerminalTabDestination;
  }) => void;
  handleScriptTerminalSelected: (terminalId: string) => void;
  handleWorkspacePathUnavailable: () => void;
  handleTerminalCreateQueued: () => void;
  handleTerminalCreateFailed: (reason: string) => void;
}

function useWorkspaceTerminalTabActions({
  persistenceKey,
  openWorkspaceTabFocused,
  replaceWorkspaceTabTarget,
  labels,
  toast,
}: WorkspaceTerminalTabActionsInput): WorkspaceTerminalTabActions {
  const handleTerminalCreated = useCallback(
    ({
      terminalId,
      workspaceId,
      destination,
    }: {
      terminalId: string;
      workspaceId: string;
      destination: TerminalTabDestination;
    }) => {
      if (!persistenceKey) {
        return;
      }
      if (destination.kind === "replace") {
        replaceWorkspaceTabTarget(persistenceKey, destination.tabId, {
          kind: "terminal",
          terminalId,
          workspaceId,
        });
        return;
      }
      openWorkspaceTabFocused(
        persistenceKey,
        { kind: "terminal", terminalId, workspaceId },
        destination.kind === "open" ? paneLocalPlacement(destination.paneId) : undefined,
      );
    },
    [openWorkspaceTabFocused, persistenceKey, replaceWorkspaceTabTarget],
  );
  const handleScriptTerminalSelected = useCallback(
    (terminalId: string) => {
      if (!persistenceKey) {
        return;
      }
      openWorkspaceTabFocused(persistenceKey, { kind: "terminal", terminalId });
    },
    [openWorkspaceTabFocused, persistenceKey],
  );
  const handleWorkspacePathUnavailable = useCallback(() => {
    toast.error(labels.workspacePathUnavailable);
  }, [labels.workspacePathUnavailable, toast]);
  const handleTerminalCreateQueued = useCallback(() => {
    toast.show(labels.terminalQueued);
  }, [labels.terminalQueued, toast]);
  const handleTerminalCreateFailed = useCallback(
    (reason: string) => {
      toast.error(reason);
    },
    [toast],
  );

  return {
    handleTerminalCreated,
    handleScriptTerminalSelected,
    handleWorkspacePathUnavailable,
    handleTerminalCreateQueued,
    handleTerminalCreateFailed,
  };
}

function resolveCommandCenterPanelTarget(target: WorkspacePanelTarget): WorkspaceTabTarget {
  switch (target) {
    case "changes":
      return { kind: "working_diff" };
    case "files":
      return { kind: "files" };
    case "pull-request":
      return { kind: "pull_request" };
  }
}

function WorkspaceScreenFocusBoundary({
  workspaceKey,
  content,
}: {
  workspaceKey: string | null;
  content: ReactNode;
}) {
  return <WorkspaceFocusProvider workspaceKey={workspaceKey}>{content}</WorkspaceFocusProvider>;
}

function resolveWorkspaceDirectoryState(workspace: WorkspaceDescriptor | null) {
  const directory = workspace?.workspaceDirectory || null;
  return {
    directory,
    isMissing: Boolean(workspace) && !directory,
  };
}

function useWorkspaceToolScope(input: {
  focusedTarget: WorkspaceTabTarget | null;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
}) {
  const focusedAgentWorkspaceId = useSessionStore((state) => {
    if (input.focusedTarget?.kind !== "agent") {
      return null;
    }
    const session = state.sessions[input.normalizedServerId];
    const agent =
      session?.agents.get(input.focusedTarget.agentId) ??
      session?.agentDetails.get(input.focusedTarget.agentId);
    return trimNonEmpty(agent?.workspaceId);
  });
  const routeSelection = useMemo(
    () =>
      input.normalizedServerId && input.normalizedWorkspaceId
        ? {
            serverId: input.normalizedServerId,
            workspaceId: input.normalizedWorkspaceId,
          }
        : null,
    [input.normalizedServerId, input.normalizedWorkspaceId],
  );
  const [lastSelection, setLastSelection] = useState<WorkspaceToolSelection | null>(null);
  const selection = useMemo(
    () =>
      resolveWorkspaceToolSelection({
        current: lastSelection,
        routeSelection,
        focusedTarget: input.focusedTarget,
        focusedAgentWorkspaceId,
      }),
    [focusedAgentWorkspaceId, input.focusedTarget, lastSelection, routeSelection],
  );
  useEffect(() => {
    setLastSelection((current) => (current === selection ? current : selection));
  }, [selection]);

  const workspaceId = selection?.activeSelection.workspaceId ?? input.normalizedWorkspaceId;
  const descriptor = useWorkspace(input.normalizedServerId, workspaceId);
  const { directory, isMissing } = resolveWorkspaceDirectoryState(descriptor);

  return {
    toolWorkspaceId: workspaceId,
    toolWorkspaceDescriptor: descriptor,
    toolWorkspaceDirectory: directory,
    toolWorkspaceScripts: getWorkspaceScripts(descriptor),
    isMissingToolWorkspaceDirectory: isMissing,
  };
}

function usePrefetchWorkspaceProviders(input: {
  client: DaemonClient | null;
  isConnected: boolean;
  isRouteFocused: boolean;
  serverId: string;
  supportsProvidersSnapshot: boolean;
}) {
  useEffect(() => {
    if (
      !input.isRouteFocused ||
      !input.isConnected ||
      !input.client ||
      !input.supportsProvidersSnapshot
    ) {
      return;
    }
    prefetchProvidersSnapshot(input.serverId, input.client);
  }, [
    input.client,
    input.isConnected,
    input.isRouteFocused,
    input.serverId,
    input.supportsProvidersSnapshot,
  ]);
}

function WorkspaceScreenContent({
  serverId,
  workspaceId,
  isRouteFocused,
  recoveryRequested,
  recoveryAgentId,
}: WorkspaceScreenContentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const leavingWorkspaceRef = useRef(false);
  const _insets = useSafeAreaInsets();
  const toast = useToast();
  const isMobile = useIsCompactFormFactor();
  const isFocusModeEnabled = usePanelStore((state) => state.desktop.focusModeEnabled);
  const toggleFocusMode = usePanelStore((state) => state.toggleFocusMode);

  const normalizedServerId = useMemo(() => trimNonEmpty(decodeSegment(serverId)) ?? "", [serverId]);

  const normalizedWorkspaceId = useMemo(
    () => resolveWorkspaceRouteId({ routeWorkspaceId: workspaceId }) ?? "",
    [workspaceId],
  );
  const workspaceDescriptor = useWorkspace(normalizedServerId, normalizedWorkspaceId);
  const { handleRetryHost, handleManageHost, handleDismissMissingWorkspace } =
    useWorkspaceRouteActions(normalizedServerId);

  const client = useHostRuntimeClient(normalizedServerId);
  const isConnected = useHostRuntimeIsConnected(normalizedServerId);
  const supportsProvidersSnapshot = useSessionStore(
    (state) => state.sessions[normalizedServerId]?.serverInfo?.features?.providersSnapshot === true,
  );
  const supportsQuickActions = useHostFeature(normalizedServerId, "quickActions");
  const { isMissing: isMissingWorkspaceDirectory } =
    resolveWorkspaceDirectoryState(workspaceDescriptor);
  const [isImportSheetVisible, setIsImportSheetVisible] = useState(false);
  const openImportSheet = useCallback(() => {
    setIsImportSheetVisible(true);
  }, []);
  const closeImportSheet = useCallback(() => {
    setIsImportSheetVisible(false);
  }, []);

  const hasHydratedWorkspaceLayoutStore = useWorkspaceLayoutStoreHydrated();
  const sessionWorkspaces = useSessionStore(
    (state) => state.sessions[normalizedServerId]?.workspaces,
  );
  const sessionAgents = useSessionStore((state) => state.sessions[normalizedServerId]?.agents);
  useLayoutEffect(() => {
    if (hasHydratedWorkspaceLayoutStore) ensureProjectLayoutsMigrated(normalizedServerId);
  }, [hasHydratedWorkspaceLayoutStore, normalizedServerId, sessionWorkspaces, sessionAgents]);
  const persistenceKey = useMemo(
    () =>
      buildProjectLayoutKey({
        serverId: normalizedServerId,
        projectId: workspaceDescriptor?.projectId ?? "",
      }),
    [normalizedServerId, workspaceDescriptor?.projectId],
  );
  const workspaceLayout = useWorkspaceLayoutStore((state) =>
    persistenceKey ? (state.layoutByWorkspace[persistenceKey] ?? null) : null,
  );
  const uiTabs = useMemo(
    () => (workspaceLayout ? collectAllTabs(workspaceLayout.root) : EMPTY_UI_TABS),
    [workspaceLayout],
  );
  const terminalScopeKeys = useMemo(() => {
    const workspaceIds = new Set([normalizedWorkspaceId]);
    for (const tab of uiTabs) {
      if (tab.target.workspaceId) workspaceIds.add(tab.target.workspaceId);
    }
    return Array.from(workspaceIds).flatMap((workspaceId) => {
      const key = buildWorkspaceTerminalScopeKey(normalizedServerId, workspaceId);
      return key ? [key] : [];
    });
  }, [normalizedServerId, normalizedWorkspaceId, uiTabs]);
  useWorkspaceTerminalSessionRetention({ scopeKeys: terminalScopeKeys });
  const focusedPaneTabState = useMemo(
    () =>
      deriveWorkspacePaneState({
        layout: workspaceLayout,
        tabs: uiTabs,
      }),
    [uiTabs, workspaceLayout],
  );
  const {
    toolWorkspaceId,
    toolWorkspaceDescriptor,
    toolWorkspaceDirectory,
    toolWorkspaceScripts,
    isMissingToolWorkspaceDirectory,
  } = useWorkspaceToolScope({
    focusedTarget: focusedPaneTabState.activeTab?.descriptor.target ?? null,
    normalizedServerId,
    normalizedWorkspaceId,
  });

  usePrefetchWorkspaceProviders({
    client,
    isConnected,
    isRouteFocused,
    serverId: normalizedServerId,
    supportsProvidersSnapshot,
  });
  const openTab = useWorkspaceLayoutStore((state) => state.openTab);
  const replaceTab = useWorkspaceLayoutStore((state) => state.replaceTab);
  const bindTarget = useCallback(
    (target: WorkspaceTabTarget, workspaceId = toolWorkspaceId): WorkspaceTabTarget => {
      if (target.workspaceId) return target;
      const session = useSessionStore.getState().sessions[normalizedServerId];
      const agentId =
        target.kind === "agent" ||
        target.kind === "agent_btw" ||
        target.kind === "background_process" ||
        target.kind === "prompt_analysis"
          ? target.agentId
          : target.kind === "provider_subagent"
            ? target.parentAgentId
            : null;
      const owner = agentId
        ? (session?.agents.get(agentId)?.workspaceId ??
          session?.agentDetails.get(agentId)?.workspaceId)
        : null;
      return { ...target, workspaceId: owner ?? workspaceId };
    },
    [normalizedServerId, toolWorkspaceId],
  );
  const replaceWorkspaceTabTarget = useCallback(
    (workspaceKey: string, tabId: string, target: WorkspaceTabTarget, state?: JsonValue) =>
      replaceTab(workspaceKey, tabId, bindTarget(target), state),
    [bindTarget, replaceTab],
  );
  const openWorkspaceTabFocused = useCallback(
    (workspaceKey: string, target: WorkspaceTabTarget, placement?: WorkspaceTabPlacement) =>
      openTab({ workspaceKey, target: bindTarget(target), intent: "reveal", placement }),
    [bindTarget, openTab],
  );
  const createWorkspaceTab = useCallback(
    (
      workspaceKey: string,
      target: WorkspaceTabTarget,
      placement?: WorkspaceTabPlacement,
      stateValue?: JsonValue,
    ) =>
      openTab({
        workspaceKey,
        target: bindTarget(target),
        intent: "new",
        placement,
        state: stateValue,
      }),
    [bindTarget, openTab],
  );
  const revealWorkspaceChildTab = useCallback(
    (
      workspaceKey: string,
      target: WorkspaceTabTarget,
      parentTabId: string,
      placement?: WorkspaceTabPlacement,
    ) =>
      openTab({
        workspaceKey,
        target: bindTarget(target),
        intent: "reveal",
        parentTabId,
        placement,
      }),
    [bindTarget, openTab],
  );
  // File targets stay identity-stable so the same path reuses its tab. Keep navigation
  // requests separate so clicking an unchanged path:line can still recenter the pane.
  const [fileNavigationRevisionByTabId, setFileNavigationRevisionByTabId] = useState<
    Record<string, number>
  >({});
  const requestFileNavigation = useCallback((tabId: string) => {
    setFileNavigationRevisionByTabId((current) => ({
      ...current,
      [tabId]: (current[tabId] ?? 0) + 1,
    }));
  }, []);
  const focusWorkspacePane = useWorkspaceLayoutStore((state) => state.focusPane);
  const splitWorkspacePaneEmpty = useWorkspaceLayoutStore((state) => state.splitPaneEmpty);
  const hasHydratedWorkspaces = useSessionStore(
    (state) => state.sessions[normalizedServerId]?.hasHydratedWorkspaces ?? false,
  );
  const workspaceRecovery = useWorkspaceRecovery({
    serverId: normalizedServerId,
    workspaceId: normalizedWorkspaceId,
    agentId: recoveryAgentId,
    enabled: shouldInspectWorkspaceRecovery(
      hasHydratedWorkspaces,
      workspaceDescriptor,
      recoveryRequested,
    ),
  });

  const {
    handleTerminalCreated,
    handleScriptTerminalSelected,
    handleWorkspacePathUnavailable,
    handleTerminalCreateQueued,
    handleTerminalCreateFailed,
  } = useWorkspaceTerminalTabActions({
    persistenceKey,
    openWorkspaceTabFocused,
    replaceWorkspaceTabTarget,
    labels: {
      workspacePathUnavailable: t("workspace.header.toasts.workspacePathUnavailable"),
      terminalQueued: t("workspace.header.toasts.terminalQueued"),
    },
    toast,
  });
  const queryClient = useQueryClient();
  const {
    createMutation: createTerminalMutation,
    createTerminal,
    handleScriptTerminalStarted,
    handleViewScriptTerminal,
    invalidateTerminals,
    killMutation: killTerminalMutation,
    knownTerminalIds,
    liveTerminalIds,
    pendingCreateInput: pendingTerminalCreateInput,
    query: terminalsQuery,
    queryKey: terminalsQueryKey,
    removeTerminalFromCache,
    standaloneTerminalIds,
  } = useWorkspaceTerminals({
    client,
    isConnected,
    isRouteFocused,
    normalizedServerId,
    normalizedWorkspaceId: toolWorkspaceId,
    workspaceDirectory: toolWorkspaceDirectory,
    workspaceScripts: toolWorkspaceScripts,
    hasHydratedWorkspaces,
    isMissingWorkspaceDirectory: isMissingToolWorkspaceDirectory,
    onTerminalCreated: handleTerminalCreated,
    onScriptTerminalSelected: handleScriptTerminalSelected,
    onWorkspacePathUnavailable: handleWorkspacePathUnavailable,
    onTerminalCreateQueued: handleTerminalCreateQueued,
    onTerminalCreateFailed: handleTerminalCreateFailed,
  });
  const { archiveAgent } = useArchiveAgent();

  const { checkoutQuery, isCheckoutStatusLoading } = useWorkspaceCheckoutStatus({
    client,
    isConnected,
    isRouteFocused,
    normalizedServerId,
    normalizedWorkspaceId: toolWorkspaceId,
    workspaceDirectory: toolWorkspaceDirectory,
  });
  const hasHydratedAgents = useSessionStore(
    (state) => state.sessions[normalizedServerId]?.hasHydratedAgents ?? false,
  );
  const workspaceRouteState = useResolvedWorkspaceRouteState({
    serverId: normalizedServerId,
    workspace: workspaceDescriptor,
    hasHydratedWorkspaces,
    recovery: workspaceRecovery.state,
  });
  const toolWorkspaceCheckoutState = buildWorkspaceHeaderCheckoutState({
    isCheckoutStatusLoading,
    isError: checkoutQuery.isError,
    data: checkoutQuery.data,
  });
  const { isGitCheckout } = deriveWorkspaceHeaderFields({
    workspace: toolWorkspaceDescriptor,
    checkoutState: toolWorkspaceCheckoutState,
  });
  const hasPullRequest = useHasPullRequest({
    serverId: normalizedServerId,
    cwd: toolWorkspaceDirectory,
    enabled: canDetectPullRequest(isRouteFocused, isGitCheckout, isMobile),
  });

  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);

  const activeExplorerCheckout = useMemo<ExplorerCheckoutContext | null>(() => {
    if (!normalizedServerId || !toolWorkspaceDirectory) {
      return null;
    }
    return {
      serverId: normalizedServerId,
      workspaceId: toolWorkspaceId,
      cwd: toolWorkspaceDirectory,
      isGit: isGitCheckout,
    };
  }, [isGitCheckout, normalizedServerId, toolWorkspaceDirectory, toolWorkspaceId]);

  const isSidePanelShowing = useIsSidePanelOpen({
    isCompact: isMobile,
    workspaceKey: persistenceKey,
  });

  const sidePanelToggleAccessibilityState = useMemo(
    () => ({ expanded: isSidePanelShowing }),
    [isSidePanelShowing],
  );

  useEffect(() => {
    // Back dismisses the compact overlay only. On a wide native layout the
    // explorer is a tab, `showMobileAgent` has no rendered consumer, and
    // returning true would swallow Back with nothing to show for it.
    if (!isRouteFocused || isWeb || !isMobile || !isSidePanelShowing) {
      return;
    }

    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      showMobileAgent();
      return true;
    });

    return () => handler.remove();
  }, [isSidePanelShowing, isMobile, isRouteFocused, showMobileAgent]);

  const sidePanelPaneId = useWorkspaceLayoutStore((state) =>
    persistenceKey ? selectSidePanelPaneId(state, persistenceKey) : null,
  );
  const workspaceSetupKey = buildWorkspaceTabPersistenceKey({
    serverId: normalizedServerId,
    workspaceId: normalizedWorkspaceId,
  });
  const workspaceSetupSnapshot = useWorkspaceSetupStore((state) =>
    workspaceSetupKey ? (state.snapshots[workspaceSetupKey] ?? null) : null,
  );
  const ensureWorkspaceSetupStatus = useWorkspaceSetupStore((state) => state.ensureSetupStatus);
  const claimFailedSetupSurface = useWorkspaceSetupStore((state) => state.claimFailedSetupSurface);
  const openAgentIds = useMemo(() => {
    const agentIds = new Set<string>();
    for (const tab of uiTabs) {
      if (tab.target.kind === "agent") {
        agentIds.add(tab.target.agentId);
      }
    }
    return agentIds;
  }, [uiTabs]);
  const workspaceAgentVisibility = useStoreWithEqualityFn(
    useSessionStore,
    (state) =>
      deriveWorkspaceAgentVisibility({
        sessionAgents: state.sessions[normalizedServerId]?.agents,
        agentDetails: state.sessions[normalizedServerId]?.agentDetails,
        workspaceId: normalizedWorkspaceId,
        openAgentIds,
      }),
    workspaceAgentVisibilityEqual,
  );
  useOpenAgentTabLabels({
    client,
    serverId: normalizedServerId,
    tabs: uiTabs,
    enabled: hasHydratedWorkspaceLayoutStore,
  });
  const openWorkspaceTabInBackground = useCallback(
    (workspaceKey: string, target: WorkspaceTabTarget, placement?: WorkspaceTabPlacement) =>
      openTab({ workspaceKey, target: bindTarget(target), intent: "background", placement }),
    [bindTarget, openTab],
  );
  const focusWorkspaceTab = useWorkspaceLayoutStore((state) => state.focusTab);
  const closeWorkspaceTab = useWorkspaceLayoutStore((state) => state.closeTab);
  const unpinWorkspaceAgent = useWorkspaceLayoutStore((state) => state.unpinAgent);
  const hideWorkspaceAgent = useWorkspaceLayoutStore((state) => state.hideAgent);
  const setWorkspaceTabState = useWorkspaceLayoutStore((state) => state.setTabState);
  const reconcileWorkspaceTabs = useWorkspaceLayoutStore((state) => state.reconcileTabs);
  const splitWorkspacePane = useWorkspaceLayoutStore((state) => state.splitPane);
  const moveWorkspaceTabToPane = useWorkspaceLayoutStore((state) => state.moveTabToPane);
  const hideWorkspacePane = useWorkspaceLayoutStore((state) => state.hidePane);
  const closeWorkspacePane = useWorkspaceLayoutStore((state) => state.closePane);
  const handleToggleSidePanel = useCallback(() => {
    toggleSidePanel({
      isCompact: isMobile,
      workspaceKey: persistenceKey,
      checkout: activeExplorerCheckout,
    });
  }, [activeExplorerCheckout, isMobile, persistenceKey]);
  const paneFocusSuppressedRef = useRef(false);
  const resizeWorkspaceSplit = useWorkspaceLayoutStore((state) => state.resizeSplit);
  const reorderWorkspaceTabsInPane = useWorkspaceLayoutStore((state) => state.reorderTabsInPane);
  const _pinnedAgentIds = useWorkspaceLayoutStore((state) =>
    persistenceKey
      ? (state.pinnedAgentIdsByWorkspace[persistenceKey] ?? EMPTY_PINNED_AGENT_IDS)
      : EMPTY_PINNED_AGENT_IDS,
  );
  const _hiddenAgentIds = useWorkspaceLayoutStore((state) =>
    persistenceKey ? (state.hiddenAgentIdsByWorkspace[persistenceKey] ?? EMPTY_SET) : EMPTY_SET,
  );
  const pendingByDraftId = useCreateFlowStore((state) => state.pendingByDraftId);
  const { closingTabIds, closeTab } = useCloseTabs();
  const closeWorkspaceTabWithCleanup = useCallback(
    function closeWorkspaceTabWithCleanup(input: {
      tabId: string;
      target?: WorkspaceTabTarget | null;
    }) {
      const normalizedTabId = trimNonEmpty(input.tabId);
      if (!normalizedTabId || !persistenceKey) {
        return;
      }
      const closingTarget =
        input.target ??
        useWorkspaceLayoutStore
          .getState()
          .getWorkspaceTabs(persistenceKey)
          .find((tab) => tab.tabId === normalizedTabId)?.target;

      if (input.target?.kind === "agent") {
        unpinWorkspaceAgent(persistenceKey, input.target.agentId);
        hideWorkspaceAgent(persistenceKey, input.target.agentId);
      }
      if (input.target?.kind === "terminal") {
        const tab = useWorkspaceLayoutStore
          .getState()
          .getWorkspaceTabs(persistenceKey)
          .find((entry) => entry.tabId === normalizedTabId);
        if (isPassiveBackgroundTerminalTab(tab)) {
          useBackgroundProcessTerminalTabs
            .getState()
            .setHidden(persistenceKey, input.target.terminalId, true);
        }
      }
      const closeResult =
        closingTarget?.kind === "draft"
          ? closeWorkspaceDraftTab({
              serverId: normalizedServerId,
              workspaceKey: persistenceKey,
              tabId: normalizedTabId,
            })
          : closeWorkspaceTab(persistenceKey, normalizedTabId);
      if (!closeResult) return;
      const routeWorkspaceEmpty = closeResult === "workspace-empty";
      const closedDraftId = closingTarget?.kind === "draft" ? closingTarget.draftId : undefined;
      resolveClosedTabWorkspaceArchives({
        routeWorkspaceId: normalizedWorkspaceId,
        closingTarget,
        routeWorkspaceEmpty,
      }).forEach((archiveWorkspaceId) => {
        void archiveEmptyWorkspace({
          client,
          workspace: {
            serverId: normalizedServerId,
            workspaceId: archiveWorkspaceId,
          },
          closedDraftId,
          hasPendingTerminalCreate:
            createTerminalMutation.isPending || pendingTerminalCreateInput !== null,
          preserveDrafts: true,
        }).catch((error: unknown) => {
          console.error("[WorkspaceScreen] Failed to archive empty workspace", {
            error,
            workspaceId: archiveWorkspaceId,
          });
          toast.error(
            t("sidebar.workspace.toasts.emptyArchiveFailed", {
              reason:
                error instanceof Error
                  ? error.message
                  : t("sidebar.workspace.toasts.archiveFailed"),
            }),
          );
        });
      });
      if (routeWorkspaceEmpty) {
        leavingWorkspaceRef.current = true;
        router.replace(
          buildHostProjectRoute(normalizedServerId, workspaceDescriptor!.projectId) as Href,
        );
      }
    },
    [
      client,
      closeWorkspaceTab,
      createTerminalMutation.isPending,
      hideWorkspaceAgent,
      normalizedServerId,
      normalizedWorkspaceId,
      workspaceDescriptor,
      pendingTerminalCreateInput,
      persistenceKey,
      router,
      t,
      toast,
      unpinWorkspaceAgent,
    ],
  );

  const viewedTimelineSync = useSessionStore(
    (state) => state.sessions[normalizedServerId]?.viewedTimelineSync ?? null,
  );
  const syncFocusedPaneOnly = useMemo(
    () => isMobile || isFocusModeEnabled || !supportsDesktopPaneSplits(),
    [isFocusModeEnabled, isMobile],
  );
  const visibleAgentIds = useVisibleAgentIds({
    layout: workspaceLayout,
    tabs: uiTabs,
    routeFocused: isRouteFocused,
    focusedPaneOnly: syncFocusedPaneOnly,
  });
  useLayoutEffect(() => {
    if (!persistenceKey || !viewedTimelineSync) {
      return;
    }
    viewedTimelineSync.replaceVisibleAgentIds(persistenceKey, visibleAgentIds);
  }, [persistenceKey, viewedTimelineSync, visibleAgentIds]);
  useEffect(() => {
    if (!persistenceKey || !viewedTimelineSync) {
      return;
    }
    return () => viewedTimelineSync.replaceVisibleAgentIds(persistenceKey, []);
  }, [persistenceKey, viewedTimelineSync]);
  const setFocusedAgentId = useSessionStore((state) => state.setFocusedAgentId);
  const setFocusedTerminalId = useSessionStore((state) => state.setFocusedTerminalId);
  const focusedPaneAgentId = useMemo(() => {
    const target = focusedPaneTabState.activeTab?.descriptor.target;
    if (target?.kind !== "agent") {
      return null;
    }
    return target.agentId;
  }, [focusedPaneTabState.activeTab]);
  const focusedPaneTerminalId = useMemo(() => {
    const target = focusedPaneTabState.activeTab?.descriptor.target;
    if (target?.kind !== "terminal") {
      return null;
    }
    return target.terminalId;
  }, [focusedPaneTabState.activeTab]);

  useEffect(() => {
    if (!isRouteFocused) {
      return;
    }
    setFocusedAgentId(normalizedServerId, focusedPaneAgentId);
    setFocusedTerminalId(normalizedServerId, focusedPaneTerminalId);
  }, [
    focusedPaneAgentId,
    focusedPaneTerminalId,
    isRouteFocused,
    normalizedServerId,
    setFocusedAgentId,
    setFocusedTerminalId,
  ]);

  useEffect(() => {
    if (!isRouteFocused) {
      return;
    }
    return () => {
      setFocusedAgentId(normalizedServerId, null);
      setFocusedTerminalId(normalizedServerId, null);
    };
  }, [isRouteFocused, normalizedServerId, setFocusedAgentId, setFocusedTerminalId]);

  const openWorkspaceDraftTab = useCallback(
    function openWorkspaceDraftTab(input?: {
      ambient?: boolean;
      draftId?: string;
      focus?: boolean;
      paneId?: string | null;
    }) {
      if (!persistenceKey) {
        return null;
      }

      const target = normalizeWorkspaceTabTarget({
        kind: "draft",
        draftId: trimNonEmpty(input?.draftId) ?? generateDraftId(),
        workspaceId: normalizedWorkspaceId,
      });
      invariant(target?.kind === "draft", "Draft tab target must be valid");
      if (input?.ambient) {
        return openWorkspaceTabFocused(persistenceKey, target);
      }
      const placement = paneLocalPlacement(input?.paneId);
      if (input?.focus === false) {
        return openWorkspaceTabInBackground(persistenceKey, target, placement);
      }
      return openWorkspaceTabFocused(persistenceKey, target, placement);
    },
    [normalizedWorkspaceId, openWorkspaceTabFocused, openWorkspaceTabInBackground, persistenceKey],
  );

  const hiddenProcessTerminalIds = useBackgroundProcessTerminalTabs((state) =>
    persistenceKey ? state.hiddenByWorkspace[persistenceKey] : undefined,
  );
  useLayoutEffect(() => {
    if (!isRouteFocused) {
      leavingWorkspaceRef.current = false;
      return;
    }
    // Closing the final conversation leaves this route; do not seed its replacement
    // while the navigation is committing.
    if (leavingWorkspaceRef.current) {
      return;
    }
    if (!normalizedServerId || !normalizedWorkspaceId || !persistenceKey) {
      return;
    }
    // A removed workspace must not seed a replacement draft: its record is gone
    // and the tab would reference an archived workspace.
    if (!workspaceDescriptor) {
      return;
    }
    if (!hasHydratedWorkspaceLayoutStore) {
      return;
    }
    // Sidebar deletion can archive before this route finishes leaving. Read the
    // shared state at effect time so reconciliation cannot recreate its draft.
    if (
      isWorkspaceArchivePending({
        serverId: normalizedServerId,
        workspaceId: normalizedWorkspaceId,
      })
    ) {
      return;
    }

    const hasActivePendingDraftCreateInWorkspace = uiTabs.some((tab) => {
      if (tab.target.kind !== "draft") {
        return false;
      }
      const pending = pendingByDraftId[tab.target.draftId];
      return pending?.serverId === normalizedServerId && pending.lifecycle === "active";
    });

    reconcileWorkspaceTabs(
      persistenceKey,
      buildWorkspaceTabSnapshot({
        workspaceId: normalizedWorkspaceId,
        terminalWorkspaceId: toolWorkspaceId,
        agentVisibility: workspaceAgentVisibility,
        agentsHydrated: hasHydratedAgents,
        terminalsHydrated: terminalsQuery.isSuccess,
        knownTerminalIds,
        standaloneTerminalIds: standaloneTerminalIds.filter(
          (id) => !hiddenProcessTerminalIds?.has(id),
        ),
        hasActivePendingTerminalCreate:
          createTerminalMutation.isPending || pendingTerminalCreateInput !== null,
        hasActivePendingDraftCreate: hasActivePendingDraftCreateInWorkspace,
      }),
    );
  }, [
    hasHydratedAgents,
    hasHydratedWorkspaceLayoutStore,
    pendingTerminalCreateInput,
    createTerminalMutation.isPending,
    isRouteFocused,
    normalizedServerId,
    normalizedWorkspaceId,
    toolWorkspaceId,
    pendingByDraftId,
    persistenceKey,
    reconcileWorkspaceTabs,
    knownTerminalIds,
    standaloneTerminalIds,
    hiddenProcessTerminalIds,
    terminalsQuery.isSuccess,
    uiTabs,
    workspaceAgentVisibility,
    workspaceDescriptor,
  ]);

  const activeTabId = focusedPaneTabState.activeTabId;
  const activeTab = focusedPaneTabState.activeTab;

  const tabs = useMemo<WorkspaceTabDescriptor[]>(
    () => focusedPaneTabState.tabs.map((tab) => tab.descriptor),
    [focusedPaneTabState.tabs],
  );
  const hasSetupTab = useMemo(
    () =>
      uiTabs.some(
        (tab) => tab.target.kind === "setup" && tab.target.workspaceId === normalizedWorkspaceId,
      ),
    [normalizedWorkspaceId, uiTabs],
  );
  const navigateToTabId = useCallback(
    function navigateToTabId(tabId: string) {
      if (!tabId || !persistenceKey) {
        return;
      }
      navigateToWorkspaceTab(
        { serverId: normalizedServerId, workspaceKey: persistenceKey, tabId },
        {
          focusTab: focusWorkspaceTab,
          getWorkspaceTabs: useWorkspaceLayoutStore.getState().getWorkspaceTabs,
          requestAgentAttentionRead,
        },
      );
    },
    [focusWorkspaceTab, normalizedServerId, persistenceKey],
  );
  const handleImportedAgent = useCallback(
    (agentId: string) => {
      if (!persistenceKey) {
        return;
      }
      const tabId = openWorkspaceTabFocused(
        persistenceKey,
        { kind: "agent", agentId },
        FOCUSED_PANE_PLACEMENT,
      );
      if (tabId) {
        navigateToTabId(tabId);
      }
    },
    [navigateToTabId, openWorkspaceTabFocused, persistenceKey],
  );

  useEffect(() => {
    if (!isRouteFocused) {
      return;
    }
    if (!persistenceKey) {
      return;
    }
    if (!shouldSeedWorkspaceSetupTab(workspaceSetupSnapshot)) {
      return;
    }

    const target = normalizeWorkspaceTabTarget({
      kind: "setup",
      workspaceId: normalizedWorkspaceId,
    });
    if (!target) {
      return;
    }
    if (
      !claimFailedSetupSurface({
        serverId: normalizedServerId,
        workspaceId: normalizedWorkspaceId,
      })
    ) {
      return;
    }
    if (hasSetupTab) {
      return;
    }

    openWorkspaceTabInBackground(persistenceKey, target, {
      mode: "prefer",
      paneId: DEFAULT_PANE_ID,
    });
  }, [
    claimFailedSetupSurface,
    hasSetupTab,
    isRouteFocused,
    normalizedWorkspaceId,
    normalizedServerId,
    openWorkspaceTabInBackground,
    persistenceKey,
    workspaceSetupSnapshot,
  ]);

  useEffect(() => {
    if (!isRouteFocused || !client || !normalizedServerId || !normalizedWorkspaceId) {
      return;
    }
    ensureWorkspaceSetupStatus({
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
      client,
    });
  }, [
    client,
    ensureWorkspaceSetupStatus,
    isRouteFocused,
    normalizedServerId,
    normalizedWorkspaceId,
  ]);

  const handleOpenFileFromChat = useCallback(
    (location: WorkspaceFileLocation, parentTabId?: string | null) => {
      const normalizedLocation = normalizeWorkspaceFileLocation(location);
      if (!normalizedLocation) {
        return;
      }
      if (isMobile) {
        showMobileAgent();
      }
      if (!persistenceKey) {
        return;
      }
      const parent = parentTabId
        ? useWorkspaceLayoutStore
            .getState()
            .getWorkspaceTabs(persistenceKey)
            .find((tab) => tab.tabId === parentTabId)
        : null;
      const target = bindTarget(
        createWorkspaceFileTabTarget(normalizedLocation),
        parent?.target.workspaceId,
      );
      const tabId = parentTabId
        ? revealWorkspaceChildTab(persistenceKey, target, parentTabId, FOCUSED_PANE_PLACEMENT)
        : openWorkspaceTabFocused(persistenceKey, target, FOCUSED_PANE_PLACEMENT);
      if (tabId) {
        requestFileNavigation(tabId);
        navigateToTabId(tabId);
      }
    },
    [
      isMobile,
      bindTarget,
      navigateToTabId,
      openWorkspaceTabFocused,
      revealWorkspaceChildTab,
      persistenceKey,
      requestFileNavigation,
      showMobileAgent,
    ],
  );

  const handleOpenAssistantFile = useCallback(
    (input: { location: WorkspaceFileLocation; parentTabId?: string | null }) => {
      const location = normalizeWorkspaceFileLocation(input.location);
      if (!location) {
        return;
      }
      if (isMobile) {
        showMobileAgent();
      }
      if (!persistenceKey) {
        return;
      }

      const parent = input.parentTabId
        ? useWorkspaceLayoutStore
            .getState()
            .getWorkspaceTabs(persistenceKey)
            .find((tab) => tab.tabId === input.parentTabId)
        : null;
      const tabId = openSupportingTab({
        isCompact: isMobile,
        workspaceKey: persistenceKey,
        target: bindTarget(createWorkspaceFileTabTarget(location), parent?.target.workspaceId),
        parentTabId: input.parentTabId,
      });
      if (tabId) {
        requestFileNavigation(tabId);
        navigateToTabId(tabId);
      }
    },
    [bindTarget, isMobile, navigateToTabId, persistenceKey, requestFileNavigation, showMobileAgent],
  );

  const handleOpenWorkspaceFileFromPane = useStableEvent(function handleOpenWorkspaceFileFromPane({
    request,
    paneId,
    parentTabId,
    focusPaneBeforeOpen,
  }: {
    request: WorkspaceFileOpenRequest;
    paneId?: string | null;
    parentTabId: string;
    focusPaneBeforeOpen?: boolean;
  }) {
    if (focusPaneBeforeOpen && paneId && persistenceKey) {
      focusWorkspacePane(persistenceKey, paneId);
    }
    if (request.disposition === "side") {
      handleOpenAssistantFile({
        location: request.location,
        parentTabId,
      });
      return;
    }
    handleOpenFileFromChat(request.location, parentTabId);
  });

  const [hoveredCloseTabKey, setHoveredCloseTabKey] = useState<string | null>(null);
  const { handleRenameTab, renamingTab, handleRenameModalSubmit, handleRenameModalClose } =
    useWorkspaceTabRename({
      client,
      normalizedServerId,
      queryClient,
      terminalsData: terminalsQuery.data,
      terminalsQueryKey,
    });

  const tabByKey = useMemo(() => {
    const map = new Map<string, WorkspaceTabDescriptor>();
    for (const tab of tabs) {
      map.set(tab.key, tab);
    }
    return map;
  }, [tabs]);

  const allTabDescriptorsById = useMemo(() => {
    const map = new Map<string, WorkspaceTabDescriptor>();
    for (const tab of uiTabs) {
      map.set(tab.tabId, {
        key: tab.tabId,
        tabId: tab.tabId,
        kind: tab.target.kind,
        target: tab.target,
      });
    }
    return map;
  }, [uiTabs]);
  const bulkCloseConfirmationLabels = useMemo<BulkCloseConfirmationLabels>(
    () => ({
      newTab: t("workspace.tabs.actions.newTab"),
      all: ({ agents, terminals: terminalCount, tabs: tabCount }) =>
        t("workspace.tabs.confirmations.bulk.all", {
          agents,
          terminals: terminalCount,
          tabs: tabCount,
        }),
      agentsAndTerminals: ({ agents, terminals: terminalCount }) =>
        t("workspace.tabs.confirmations.bulk.agentsAndTerminals", {
          agents,
          terminals: terminalCount,
        }),
      terminalsAndTabs: ({ terminals: terminalCount, tabs: tabCount }) =>
        t("workspace.tabs.confirmations.bulk.terminalsAndTabs", {
          terminals: terminalCount,
          tabs: tabCount,
        }),
      agentsAndTabs: ({ agents, tabs: tabCount }) =>
        t("workspace.tabs.confirmations.bulk.agentsAndTabs", { agents, tabs: tabCount }),
      terminals: ({ terminals: terminalCount }) =>
        t("workspace.tabs.confirmations.bulk.terminals", { terminals: terminalCount }),
      tabs: ({ tabs: tabCount }) => t("workspace.tabs.confirmations.bulk.tabs", { tabs: tabCount }),
      agents: ({ agents }) => t("workspace.tabs.confirmations.bulk.agents", { agents }),
    }),
    [t],
  );
  const sidePanelToggleLabel = isSidePanelShowing
    ? t("workspace.tabs.sidePanel.close")
    : t("workspace.tabs.sidePanel.open");

  const activeTabKey = useMemo(() => activeTabId ?? "", [activeTabId]);
  const tabFallbackLabels = useMemo(
    () => ({
      newTab: t("workspace.tabs.actions.newTab"),
      newAgent: t("workspace.tabs.fallback.newAgent"),
      setup: t("workspace.tabs.fallback.setup"),
      workspaceSetup: t("workspace.tabs.fallback.workspaceSetup"),
      workspace: t("workspace.tabs.fallback.workspace"),
      terminal: t("workspace.tabs.fallback.terminal"),
      agent: t("workspace.tabs.fallback.agent"),
      changes: t("panels.diff.changesLabel"),
      files: t("panels.files.label"),
      pullRequest: t("panels.pullRequest.label"),
    }),
    [t],
  );

  const tabSwitcherOptions = useMemo(
    () =>
      tabs.map((tab) => ({
        id: tab.key,
        label: getFallbackTabOptionLabel(tab, tabFallbackLabels),
        description: getFallbackTabOptionDescription(tab, tabFallbackLabels),
      })),
    [tabFallbackLabels, tabs],
  );

  const handleCreateDraftTab = useCallback(
    (input?: { paneId?: string }) => {
      openWorkspaceDraftTab({ paneId: input?.paneId });
    },
    [openWorkspaceDraftTab],
  );

  const handleCreateTerminal = useStableEvent((input?: { paneId?: string }) => {
    createTerminal({
      destination: input?.paneId ? { kind: "open", paneId: input.paneId } : { kind: "open" },
    });
  });

  const splitPaneDownKeys = useShortcutKeys("workspace-pane-split-down");

  const handleCreateNewTab = useCallback(
    (input?: { paneId?: string }) => {
      if (!persistenceKey) {
        return;
      }
      createWorkspaceTab(persistenceKey, { kind: "new_tab" }, paneLocalPlacement(input?.paneId));
    },
    [createWorkspaceTab, persistenceKey],
  );

  const launchWorkspaceTab = useCallback(
    (selection: NewTabSelection, destination: WorkspaceTabLaunchDestination) => {
      if (!persistenceKey) {
        return;
      }
      const openTarget = (target: WorkspaceTab["target"]) => {
        if (destination.kind === "replace") {
          replaceWorkspaceTabTarget(persistenceKey, destination.tabId, target);
        } else {
          createWorkspaceTab(persistenceKey, target, paneLocalPlacement(destination.paneId));
        }
      };
      if (selection.kind === "target") {
        if (isWorkspaceSidePanelToolTarget(selection.target)) {
          openTabInSidePanel({
            isCompact: isMobile,
            workspaceKey: persistenceKey,
            checkout: activeExplorerCheckout,
            target: bindTarget(selection.target),
          });
          return;
        }
        openTarget(selection.target);
        return;
      }
      if (selection.kind === "agent") {
        openTarget({
          kind: "draft",
          draftId: generateDraftId(),
        });
        return;
      }
      if (selection.kind === "terminal") {
        createTerminal({ destination });
        return;
      }
    },
    [
      activeExplorerCheckout,
      bindTarget,
      createTerminal,
      createWorkspaceTab,
      isMobile,
      persistenceKey,
      replaceWorkspaceTabTarget,
    ],
  );

  const handleSelectSwitcherTab = useCallback(
    (key: string) => {
      navigateToTabId(key);
    },
    [navigateToTabId],
  );

  // The new pane opens empty and the user picks what goes in it from the launcher.
  // Seeding a draft here guessed for them, and guessed "new agent" every time.
  const handleCreateEmptySplit = useCallback(
    (input: { targetPaneId: string; position: "left" | "right" | "top" | "bottom" }) => {
      if (!persistenceKey) {
        return;
      }
      splitWorkspacePaneEmpty(persistenceKey, input);
    },
    [persistenceKey, splitWorkspacePaneEmpty],
  );

  const killTerminalAsync = killTerminalMutation.mutateAsync;

  const handleCloseTerminalTab = useCallback(
    async (input: { tabId: string; terminalId: string }) => {
      const { tabId, terminalId } = input;
      await closeTab(tabId, async () => {
        const confirmed = await confirmDialog({
          title: t("workspace.tabs.confirmations.closeTerminalTitle"),
          message: t("workspace.tabs.confirmations.closeTerminalMessage"),
          confirmLabel: t("workspace.tabs.confirmations.close"),
          cancelLabel: t("workspace.tabs.confirmations.cancel"),
          destructive: true,
        });
        if (!confirmed) {
          return;
        }

        removeTerminalFromCache(terminalId);
        setHoveredCloseTabKey((current) => (current === tabId ? null : current));
        if (persistenceKey) {
          closeWorkspaceTabWithCleanup({
            tabId,
            target: { kind: "terminal", terminalId },
          });
        }

        void killTerminalAsync(terminalId).catch(invalidateTerminals);
      });
    },
    [
      closeTab,
      closeWorkspaceTabWithCleanup,
      invalidateTerminals,
      killTerminalAsync,
      persistenceKey,
      removeTerminalFromCache,
      t,
    ],
  );

  const handleCloseAgentTab = useCallback(
    async (input: { tabId: string; agentId: string }) => {
      const { tabId, agentId } = input;
      await closeTab(tabId, async () => {
        if (!normalizedServerId) {
          return;
        }

        const agent =
          useSessionStore.getState().sessions[normalizedServerId]?.agents?.get(agentId) ?? null;
        let closePolicy = resolveCloseAgentTabPolicy(agent);
        const isRunning = agent?.status === "running";

        if (isRunning && closePolicy.kind === "archive-on-close") {
          const confirmed = await confirmDialog({
            title: t("workspace.tabs.confirmations.archiveRunningAgentTitle"),
            message: t("workspace.tabs.confirmations.archiveRunningAgentMessage"),
            confirmLabel: t("workspace.tabs.confirmations.archive"),
            cancelLabel: t("workspace.tabs.confirmations.cancel"),
            destructive: true,
          });
          if (!confirmed) {
            return;
          }
        }

        if (closePolicy.kind === "layout-only" && closePolicy.syncOpenLabel) {
          const sessionClient = useSessionStore.getState().sessions[normalizedServerId]?.client;
          if (!sessionClient) {
            toast.error(t("common.errors.daemonClientUnavailable"));
            return;
          }
          try {
            const clientId = await getOrCreateClientId();
            await sessionClient.updateAgent(agentId, {
              labels: { [getOpenAgentTabLabel(clientId)]: "false" },
            });
            const latestAgent =
              useSessionStore.getState().sessions[normalizedServerId]?.agents?.get(agentId) ?? null;
            closePolicy = resolveCloseAgentTabPolicy(latestAgent);
          } catch (error) {
            console.error("[WorkspaceScreen] Failed to close subagent tab", { error, agentId });
            toast.error(t("workspace.tabs.toasts.failedToCloseAgent"));
            return;
          }
        }

        setHoveredCloseTabKey((current) => (current === tabId ? null : current));
        if (persistenceKey) {
          closeWorkspaceTabWithCleanup({
            tabId,
            target: { kind: "agent", agentId },
          });
        }

        if (closePolicy.kind === "layout-only") {
          return;
        }

        // Errors (e.g. timeout) are handled by the mutation's onSettled callback
        void archiveAgent({ serverId: normalizedServerId, agentId }).catch(() => {});
      });
    },
    [
      archiveAgent,
      closeTab,
      closeWorkspaceTabWithCleanup,
      normalizedServerId,
      persistenceKey,
      t,
      toast,
    ],
  );

  const handleClosePassiveTab = useCallback(
    function handleClosePassiveTab(input: { tabId: string; target?: WorkspaceTabTarget | null }) {
      setHoveredCloseTabKey((current) => (current === input.tabId ? null : current));
      if (persistenceKey) {
        closeWorkspaceTabWithCleanup({ tabId: input.tabId, target: input.target });
      }
    },
    [closeWorkspaceTabWithCleanup, persistenceKey],
  );

  const confirmDiscardModifiedTab = useCallback(
    async (tabId: string): Promise<boolean> => {
      const tab = allTabDescriptorsById.get(tabId);
      const attributes = getPanelInstanceAttributes({
        serverId: normalizedServerId,
        workspaceId: tab
          ? resolveWorkspaceTabWorkspaceId({
              target: tab.target,
              routeWorkspaceId: normalizedWorkspaceId,
              toolWorkspaceId,
            })
          : normalizedWorkspaceId,
        tabId,
      });
      if (!attributes.modified) return true;
      const resumePendingSave = attributes.suspendPendingSave?.();
      const confirmed = await confirmDialog({
        title: t("workspace.tabs.confirmations.unsavedTitle"),
        message: t("workspace.tabs.confirmations.unsavedMessage"),
        confirmLabel: t("workspace.tabs.confirmations.closeWithoutSaving"),
        cancelLabel: t("workspace.tabs.confirmations.cancel"),
        destructive: true,
      });
      if (!confirmed) resumePendingSave?.();
      return confirmed;
    },
    [allTabDescriptorsById, normalizedServerId, normalizedWorkspaceId, t, toolWorkspaceId],
  );

  const handleCloseTabById = useCallback(
    async (tabId: string) => {
      const tab = allTabDescriptorsById.get(tabId);
      if (!tab) {
        return;
      }
      if (!(await confirmDiscardModifiedTab(tabId))) {
        return;
      }
      if (isPassiveBackgroundTerminalTab(tab)) {
        handleClosePassiveTab({ tabId, target: tab.target });
        return;
      }
      if (tab.target.kind === "terminal") {
        await handleCloseTerminalTab({ tabId, terminalId: tab.target.terminalId });
        return;
      }
      if (tab.target.kind === "agent") {
        await handleCloseAgentTab({ tabId, agentId: tab.target.agentId });
        return;
      }
      handleClosePassiveTab({ tabId, target: tab.target });
    },
    [
      allTabDescriptorsById,
      confirmDiscardModifiedTab,
      handleCloseAgentTab,
      handleClosePassiveTab,
      handleCloseTerminalTab,
    ],
  );

  const handleCopyAgentId = useCallback(
    async (agentId: string) => {
      if (!agentId) return;
      try {
        await Clipboard.setStringAsync(agentId);
        toast.copied(t("workspace.tabs.toasts.agentIdCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [toast, t],
  );

  const handleCopyTerminalId = useCallback(
    async (terminalId: string) => {
      if (!terminalId) return;
      try {
        await Clipboard.setStringAsync(terminalId);
        toast.copied(t("workspace.tabs.toasts.terminalIdCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [toast, t],
  );

  const handleCopyFilePath = useCallback(
    async (path: string) => {
      if (!path) return;
      try {
        await Clipboard.setStringAsync(path);
        toast.copied(t("workspace.tabs.toasts.filePathCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [toast, t],
  );

  const handleCopyResumeCommand = useCallback(
    async (agentId: string) => {
      if (!agentId) return;
      const agent =
        useSessionStore.getState().sessions[normalizedServerId]?.agents?.get(agentId) ?? null;
      const providerSessionId =
        agent?.runtimeInfo?.sessionId ?? agent?.persistence?.sessionId ?? null;
      if (!agent || !providerSessionId) {
        toast.error(t("workspace.tabs.toasts.resumeIdUnavailable"));
        return;
      }

      const command =
        buildProviderCommand({
          provider: agent.provider,
          id: "resume",
          sessionId: providerSessionId,
        }) ?? null;
      if (!command) {
        toast.error(t("workspace.tabs.toasts.resumeCommandUnavailable"));
        return;
      }
      try {
        await Clipboard.setStringAsync(command);
        toast.copied(t("workspace.tabs.toasts.resumeCommandCopiedLabel"));
      } catch {
        toast.error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
    [normalizedServerId, toast, t],
  );

  const handleReloadAgent = useCallback(
    async (agentId: string) => {
      if (!client || !isConnected) {
        toast.error(t("workspace.terminal.hostDisconnected"));
        return;
      }

      toast.show(t("workspace.tabs.toasts.reloadingAgent"), { durationMs: null });
      try {
        await client.refreshAgent(agentId);
        // Send the existing cursor so the server detects the new epoch and
        // returns reset:true. Without a cursor, the server returns reset:false
        // and the client takes the incremental path, where new-epoch rows are
        // dropped against the stale cursor.
        const sessionState = useSessionStore.getState().sessions[normalizedServerId];
        const currentCursor = sessionState?.agentTimelineCursor.get(agentId);
        await getHostRuntimeStore().fetchAgentTimeline(normalizedServerId, agentId, {
          direction: "tail",
          projection: "projected",
          ...(currentCursor
            ? { cursor: { epoch: currentCursor.epoch, seq: currentCursor.endSeq } }
            : {}),
        });
        toast.show(t("workspace.tabs.toasts.reloadedAgent"), { variant: "success" });
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("workspace.tabs.toasts.failedToReloadAgent"),
        );
      }
    },
    [client, isConnected, normalizedServerId, toast, t],
  );

  const handleBulkCloseTabs = useCallback(
    async (input: {
      tabsToClose: WorkspaceTabDescriptor[];
      title: string;
      logLabel: string;
    }): Promise<boolean> => {
      const { tabsToClose, title, logLabel } = input;
      if (tabsToClose.length === 0) {
        return true;
      }

      const groups = classifyBulkClosableTabs(tabsToClose, (agentId) => {
        const agent = useSessionStore.getState().sessions[normalizedServerId]?.agents?.get(agentId);
        return resolveCloseAgentTabPolicy(agent).kind === "layout-only" ? "layout-only" : "archive";
      });
      const modifiedCount = tabsToClose.filter((tab) => {
        const tabWorkspaceId = resolveWorkspaceTabWorkspaceId({
          target: tab.target,
          routeWorkspaceId: normalizedWorkspaceId,
          toolWorkspaceId,
        });
        return getPanelInstanceAttributes({
          serverId: normalizedServerId,
          workspaceId: tabWorkspaceId,
          tabId: tab.tabId,
        }).modified;
      }).length;
      const bulkMessage = buildBulkCloseConfirmationMessage(groups, bulkCloseConfirmationLabels);
      const confirmed = await confirmDialog({
        title,
        message:
          modifiedCount > 0
            ? `${bulkMessage}\n\n${t("workspace.tabs.confirmations.bulkUnsaved", { count: modifiedCount })}`
            : bulkMessage,
        confirmLabel: t("workspace.tabs.confirmations.close"),
        cancelLabel: t("workspace.tabs.confirmations.cancel"),
        destructive: true,
      });
      if (!confirmed) {
        return false;
      }

      await closeBulkWorkspaceTabs({
        client,
        groups,
        closeTab,
        closeLayoutOnlyAgent: async (agentId) => {
          const agent =
            useSessionStore.getState().sessions[normalizedServerId]?.agents?.get(agentId) ?? null;
          const closePolicy = resolveCloseAgentTabPolicy(agent);
          if (closePolicy.kind === "layout-only" && !closePolicy.syncOpenLabel) {
            return;
          }
          if (!client) {
            throw new Error(t("common.errors.daemonClientUnavailable"));
          }
          const clientId = await getOrCreateClientId();
          await client.updateAgent(agentId, {
            labels: { [getOpenAgentTabLabel(clientId)]: "false" },
          });
          const latestAgent =
            useSessionStore.getState().sessions[normalizedServerId]?.agents?.get(agentId) ?? null;
          if (resolveCloseAgentTabPolicy(latestAgent).kind === "archive-on-close") {
            await archiveAgent({ serverId: normalizedServerId, agentId });
          }
        },
        closeWorkspaceTabWithCleanup: (cleanupInput) => {
          if (!persistenceKey) {
            return;
          }
          closeWorkspaceTabWithCleanup(cleanupInput);
        },
        logLabel,
        warn: (message, payload) => {
          console.warn(message, payload);
        },
      });

      const closedKeys = new Set(tabsToClose.map((tab) => tab.key));
      setHoveredCloseTabKey((current) => (current && closedKeys.has(current) ? null : current));
      return true;
    },
    [
      archiveAgent,
      bulkCloseConfirmationLabels,
      client,
      closeTab,
      closeWorkspaceTabWithCleanup,
      normalizedServerId,
      normalizedWorkspaceId,
      persistenceKey,
      t,
      toolWorkspaceId,
    ],
  );

  const handleCloseTabsToLeftInPane = useCallback(
    async (tabId: string, paneTabs: WorkspaceTabDescriptor[]) => {
      const index = paneTabs.findIndex((tab) => tab.tabId === tabId);
      if (index < 0) {
        return;
      }
      await handleBulkCloseTabs({
        tabsToClose: paneTabs.slice(0, index),
        title: t("workspace.tabs.confirmations.closeTabsLeftTitle"),
        logLabel: "to the left",
      });
    },
    [handleBulkCloseTabs, t],
  );

  const handleCloseTabsToLeft = useCallback(
    async (tabId: string) => {
      await handleCloseTabsToLeftInPane(tabId, tabs);
    },
    [handleCloseTabsToLeftInPane, tabs],
  );

  const handleCloseTabsToRightInPane = useCallback(
    async (tabId: string, paneTabs: WorkspaceTabDescriptor[]) => {
      const index = paneTabs.findIndex((tab) => tab.tabId === tabId);
      if (index < 0) {
        return;
      }
      await handleBulkCloseTabs({
        tabsToClose: paneTabs.slice(index + 1),
        title: t("workspace.tabs.confirmations.closeTabsRightTitle"),
        logLabel: "to the right",
      });
    },
    [handleBulkCloseTabs, t],
  );

  const handleCloseTabsToRight = useCallback(
    async (tabId: string) => {
      await handleCloseTabsToRightInPane(tabId, tabs);
    },
    [handleCloseTabsToRightInPane, tabs],
  );

  const handleCloseOtherTabsInPane = useCallback(
    async (tabId: string, paneTabs: WorkspaceTabDescriptor[]) => {
      const tabsToClose = paneTabs.filter((tab) => tab.tabId !== tabId);
      await handleBulkCloseTabs({
        tabsToClose,
        title: t("workspace.tabs.confirmations.closeOtherTabsTitle"),
        logLabel: "from close other tabs",
      });
    },
    [handleBulkCloseTabs, t],
  );

  const handleCloseOtherTabs = useCallback(
    async (tabId: string) => {
      await handleCloseOtherTabsInPane(tabId, tabs);
    },
    [handleCloseOtherTabsInPane, tabs],
  );

  const handleClosePane = useCallback(
    async (paneId: string) => {
      if (!persistenceKey || !workspaceLayout) {
        return;
      }
      const pane = findPaneById(workspaceLayout.root, paneId);
      // Ask before tearing anything down. The layout refuses to dismiss the final
      // visible pane, and discovering that after closing its tabs would cost the
      // user the tabs and leave the pane standing.
      if (!pane || !canDismissPaneInLayout(workspaceLayout, paneId)) {
        return;
      }
      const tabsToClose = pane.tabIds.flatMap((tabId) => {
        const tab = allTabDescriptorsById.get(tabId);
        return tab ? [tab] : [];
      });
      const closed = await handleBulkCloseTabs({
        tabsToClose,
        title: t("workspace.tabs.confirmations.closePaneTitle"),
        logLabel: "from pane close",
      });
      if (!closed) {
        return;
      }
      closeWorkspacePane(persistenceKey, paneId);
    },
    [
      allTabDescriptorsById,
      closeWorkspacePane,
      handleBulkCloseTabs,
      persistenceKey,
      t,
      workspaceLayout,
    ],
  );
  const headerBottomPane = useMemo(() => {
    if (!workspaceLayout) {
      return null;
    }
    const paneId = findBottomTerminalPaneId({ layout: workspaceLayout, tabs: uiTabs });
    return findPaneById(workspaceLayout.root, paneId);
  }, [uiTabs, workspaceLayout]);
  const isHeaderBottomPaneOpen = headerBottomPane !== null && headerBottomPane.hidden !== true;
  const handleToggleTerminalBelowFocusedPane = useStableEvent(() => {
    if (!persistenceKey) {
      return;
    }
    if (headerBottomPane) {
      if (headerBottomPane.hidden === true) {
        focusWorkspacePane(persistenceKey, headerBottomPane.id);
      } else {
        hideWorkspacePane(persistenceKey, headerBottomPane.id);
      }
      return;
    }
    createTerminal({ destination: { kind: "open" } });
  });

  const handleWorkspacePanelOpenAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      if (action.id !== "workspace.tab.open") return false;
      if (!persistenceKey) return true;

      const target = resolveCommandCenterPanelTarget(action.target);
      if (action.placement === "supporting") {
        openSupportingTab({
          isCompact: isMobile,
          workspaceKey: persistenceKey,
          target,
        });
        return true;
      }
      if (action.placement === "side-panel") {
        openTabInSidePanel({
          isCompact: isMobile,
          workspaceKey: persistenceKey,
          checkout: activeExplorerCheckout,
          target,
        });
        return true;
      }
      const focusedPaneId = focusedPaneTabState.pane?.id;
      openWorkspaceTabFocused(
        persistenceKey,
        target,
        focusedPaneId ? { mode: "pane", paneId: focusedPaneId } : undefined,
      );
      return true;
    },
    [
      activeExplorerCheckout,
      focusedPaneTabState.pane?.id,
      isMobile,
      openWorkspaceTabFocused,
      persistenceKey,
    ],
  );

  const handleWorkspaceCurrentTabMetadataAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      const descriptor = activeTab?.descriptor;
      switch (action.id) {
        case "workspace.tab.rename-current":
          if (descriptor) handleRenameTab(descriptor);
          return true;
        case "workspace.tab.reload-current":
          if (descriptor?.target.kind === "agent")
            void handleReloadAgent(descriptor.target.agentId);
          return true;
        case "workspace.tab.copy-resume-command":
          if (descriptor?.target.kind === "agent") {
            void handleCopyResumeCommand(descriptor.target.agentId);
          }
          return true;
        case "workspace.tab.copy-id":
          if (descriptor?.target.kind === "agent")
            void handleCopyAgentId(descriptor.target.agentId);
          if (descriptor?.target.kind === "terminal") {
            void handleCopyTerminalId(descriptor.target.terminalId);
          }
          return true;
        case "workspace.tab.copy-file-path":
          if (descriptor?.target.kind === "file") void handleCopyFilePath(descriptor.target.path);
          return true;
        default:
          return false;
      }
    },
    [
      activeTab,
      handleCopyAgentId,
      handleCopyFilePath,
      handleCopyResumeCommand,
      handleCopyTerminalId,
      handleReloadAgent,
      handleRenameTab,
    ],
  );

  const handleWorkspaceCurrentTabCloseAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      if (!activeTabId) return true;
      if (action.id === "workspace.tab.close-left") {
        void handleCloseTabsToLeft(activeTabId);
        return true;
      }
      if (action.id === "workspace.tab.close-right") {
        void handleCloseTabsToRight(activeTabId);
        return true;
      }
      if (action.id === "workspace.tab.close-others") {
        void handleCloseOtherTabs(activeTabId);
        return true;
      }
      return false;
    },
    [activeTabId, handleCloseOtherTabs, handleCloseTabsToLeft, handleCloseTabsToRight],
  );

  const handleWorkspaceTabAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      switch (action.id) {
        case "workspace.agent.new":
          handleCreateDraftTab();
          return true;
        case "workspace.terminal.new":
          handleCreateTerminal();
          return true;
        case "workspace.tab.menu.open":
          handleCreateNewTab({ paneId: focusedPaneTabState.pane?.id });
          return true;
        case "workspace.tab.close-current":
          if (activeTabId) {
            void handleCloseTabById(activeTabId);
          }
          return true;
        case "workspace.tab.navigate-index": {
          const next = tabs[action.index - 1] ?? null;
          if (next?.tabId) {
            navigateToTabId(next.tabId);
          }
          return true;
        }
        case "workspace.tab.navigate-relative": {
          if (tabs.length > 0) {
            const currentIndex = tabs.findIndex((tab) => tab.tabId === activeTabId);
            const fromIndex = currentIndex >= 0 ? currentIndex : 0;
            const nextIndex = (fromIndex + action.delta + tabs.length) % tabs.length;
            const next = tabs[nextIndex] ?? null;
            if (next?.tabId) {
              navigateToTabId(next.tabId);
            }
          }
          return true;
        }
        default:
          return false;
      }
    },
    [
      activeTabId,
      handleCloseTabById,
      handleCreateDraftTab,
      handleCreateNewTab,
      handleCreateTerminal,
      focusedPaneTabState.pane?.id,
      navigateToTabId,
      tabs,
    ],
  );

  const handleWorkspaceDirectTargetAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      const paneId = focusedPaneTabState.pane?.id;
      switch (action.id) {
        case "workspace.tab.target.agent":
          handleCreateDraftTab({ paneId });
          return true;
        case "workspace.tab.target.changes":
          if (persistenceKey && isGitCheckout) {
            openSupportingTab({
              isCompact: isMobile,
              workspaceKey: persistenceKey,
              target: { kind: "working_diff" },
            });
          }
          return true;
        case "workspace.tab.target.files":
          if (persistenceKey) {
            openTabInSidePanel({
              isCompact: isMobile,
              workspaceKey: persistenceKey,
              checkout: activeExplorerCheckout,
              target: { kind: "files" },
            });
          }
          return true;
        default:
          return false;
      }
    },
    [
      activeExplorerCheckout,
      focusedPaneTabState.pane?.id,
      handleCreateDraftTab,
      isGitCheckout,
      isMobile,
      persistenceKey,
    ],
  );

  const handleWorkspaceSidebarAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      if (action.id === "sidebar.toggle.right") {
        handleToggleSidePanel();
        return true;
      }
      if (action.id !== "sidebar.toggle.both") {
        return false;
      }
      // This screen owns the layout key and the checkout, so it is the only
      // place that can read "is the explorer open" correctly.
      const panel = usePanelStore.getState();
      toggleDesktopSidebarsWithCheckoutIntent({
        isAgentListOpen: selectIsAgentListOpen(panel, { isCompact: isMobile }),
        isExplorerOpen: isSidePanelOpen({
          isCompact: isMobile,
          workspaceKey: persistenceKey,
        }),
        openAgentList: () => panel.openAgentListForLayout({ isCompact: isMobile }),
        closeAgentList: () => panel.closeAgentListForLayout({ isCompact: isMobile }),
        toggleExplorer: handleToggleSidePanel,
      });
      return true;
    },
    [handleToggleSidePanel, isMobile, persistenceKey],
  );

  const handleWorkspacePaneAction = useCallback(
    (action: KeyboardActionDefinition): boolean => {
      if (action.id === "workspace.focus.toggle") {
        toggleFocusMode();
        return true;
      }

      if (!persistenceKey || !workspaceLayout) {
        return true;
      }

      const focusedPane = focusedPaneTabState.pane;
      if (!focusedPane) {
        return true;
      }

      if (action.id === "workspace.pane.split.right") {
        handleCreateEmptySplit({
          targetPaneId: focusedPane.id,
          position: "right",
        });
        return true;
      }

      if (action.id === "workspace.pane.split.down") {
        handleToggleTerminalBelowFocusedPane();
        return true;
      }

      if (action.id.startsWith("workspace.pane.focus.")) {
        const direction = parsePaneDirection(action.id);
        if (direction) {
          const adjacentPaneId = findAdjacentPane(workspaceLayout.root, focusedPane.id, direction);
          if (adjacentPaneId) {
            focusWorkspacePane(persistenceKey, adjacentPaneId);
          }
        }
        return true;
      }

      if (action.id.startsWith("workspace.pane.move-tab.")) {
        const direction = parsePaneDirection(action.id);
        if (direction) {
          const activePaneTabId = focusedPaneTabState.activeTabId;
          const adjacentPaneId = findAdjacentPane(workspaceLayout.root, focusedPane.id, direction);
          if (activePaneTabId && adjacentPaneId) {
            paneFocusSuppressedRef.current = true;
            moveWorkspaceTabToPane(persistenceKey, activePaneTabId, adjacentPaneId);
            requestAnimationFrame(() => {
              paneFocusSuppressedRef.current = false;
            });
          }
        }
        return true;
      }

      if (action.id === "workspace.pane.close") {
        void handleClosePane(focusedPane.id);
        return true;
      }

      return false;
    },
    [
      focusWorkspacePane,
      handleClosePane,
      handleCreateEmptySplit,
      handleToggleTerminalBelowFocusedPane,
      moveWorkspaceTabToPane,
      persistenceKey,
      focusedPaneTabState.activeTabId,
      focusedPaneTabState.pane,
      toggleFocusMode,
      workspaceLayout,
    ],
  );

  const workspaceKeyboardActionsEnabled = Boolean(
    isRouteFocused && normalizedServerId && normalizedWorkspaceId,
  );

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-tab-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: [
      "workspace.agent.new",
      "workspace.tab.close-current",
      "workspace.tab.navigate-index",
      "workspace.tab.navigate-relative",
      "workspace.terminal.new",
      "workspace.tab.menu.open",
    ] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspaceTabAction,
  });

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-direct-target-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: [
      "workspace.tab.target.agent",
      "workspace.tab.target.changes",
      "workspace.tab.target.files",
    ] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspaceDirectTargetAction,
  });

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-panel-open-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: ["workspace.tab.open"] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspacePanelOpenAction,
  });

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-current-tab-metadata-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: [
      "workspace.tab.rename-current",
      "workspace.tab.reload-current",
      "workspace.tab.copy-resume-command",
      "workspace.tab.copy-id",
      "workspace.tab.copy-file-path",
    ] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspaceCurrentTabMetadataAction,
  });

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-current-tab-close-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: [
      "workspace.tab.close-left",
      "workspace.tab.close-right",
      "workspace.tab.close-others",
    ] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspaceCurrentTabCloseAction,
  });

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-pane-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: [
      "workspace.pane.split.right",
      "workspace.pane.split.down",
      "workspace.pane.focus.left",
      "workspace.pane.focus.right",
      "workspace.pane.focus.up",
      "workspace.pane.focus.down",
      "workspace.pane.move-tab.left",
      "workspace.pane.move-tab.right",
      "workspace.pane.move-tab.up",
      "workspace.pane.move-tab.down",
      "workspace.pane.close",
      "workspace.focus.toggle",
    ] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspacePaneAction,
  });

  useKeyboardActionHandler({
    handlerId: buildWorkspaceKeyboardHandlerId({
      name: "workspace-sidebar-actions",
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
    }),
    actions: ["sidebar.toggle.right", "sidebar.toggle.both"] as const,
    enabled: workspaceKeyboardActionsEnabled,
    priority: 100,
    isActive: () => true,
    handle: handleWorkspaceSidebarAction,
  });

  const activeTabDescriptor = useMemo(() => activeTab?.descriptor ?? null, [activeTab]);
  const canRenderDesktopPaneSplits = supportsDesktopPaneSplits();
  const shouldRenderDesktopPaneFallback = useMemo(
    () => !isMobile && !canRenderDesktopPaneSplits,
    [isMobile, canRenderDesktopPaneSplits],
  );
  useEffect(() => {
    if (!isRouteFocused || isNative || typeof document === "undefined" || activeTabDescriptor) {
      return;
    }
    document.title = "Workspace";
  }, [activeTabDescriptor, isRouteFocused]);
  const buildPaneContentModel = useCallback(
    (input: {
      tab: WorkspaceTabDescriptor;
      paneId?: string | null;
      focusPaneBeforeOpen?: boolean;
    }) =>
      buildWorkspacePaneContentModel({
        tab: input.tab,
        normalizedServerId,
        normalizedWorkspaceId: resolveWorkspaceTabWorkspaceId({
          target: input.tab.target,
          routeWorkspaceId: normalizedWorkspaceId,
          toolWorkspaceId,
        }),
        isSidePanel:
          canRenderDesktopPaneSplits && input.paneId !== null && input.paneId === sidePanelPaneId,
        fileNavigationRevision: fileNavigationRevisionByTabId[input.tab.tabId] ?? 0,
        onOpenTab: (target) => {
          if (!persistenceKey) {
            return;
          }
          const tabId = revealWorkspaceChildTab(
            persistenceKey,
            bindTarget(target, input.tab.target.workspaceId ?? normalizedWorkspaceId),
            input.tab.tabId,
            paneLocalPlacement(input.focusPaneBeforeOpen ? input.paneId : null),
          );
          if (tabId) {
            navigateToTabId(tabId);
          }
        },
        onCloseCurrentTab: () => {
          void handleCloseTabById(input.tab.tabId);
        },
        onRetargetCurrentTab: (target) => {
          if (!persistenceKey) {
            return;
          }
          if (target.kind === "file" && input.tab.target.kind === "files") {
            replaceWorkspaceTabTarget(
              persistenceKey,
              input.tab.tabId,
              bindTarget(target, input.tab.target.workspaceId ?? normalizedWorkspaceId),
              fileStateForFilesView,
            );
          } else {
            replaceWorkspaceTabTarget(
              persistenceKey,
              input.tab.tabId,
              bindTarget(target, input.tab.target.workspaceId ?? normalizedWorkspaceId),
            );
          }
        },
        onSetCurrentTabState: (state) => {
          if (persistenceKey) {
            setWorkspaceTabState(persistenceKey, input.tab.tabId, state);
          }
        },
        onOpenWorkspaceFile: (request: WorkspaceFileOpenRequest) => {
          handleOpenWorkspaceFileFromPane({
            request,
            paneId: input.paneId,
            parentTabId: input.tab.tabId,
            focusPaneBeforeOpen: input.focusPaneBeforeOpen,
          });
        },
        onOpenImportSheet: openImportSheet,
      }),
    [
      handleCloseTabById,
      bindTarget,
      fileNavigationRevisionByTabId,
      handleOpenWorkspaceFileFromPane,
      navigateToTabId,
      normalizedServerId,
      normalizedWorkspaceId,
      canRenderDesktopPaneSplits,
      openImportSheet,
      revealWorkspaceChildTab,
      persistenceKey,
      replaceWorkspaceTabTarget,
      setWorkspaceTabState,
      toolWorkspaceId,
      sidePanelPaneId,
    ],
  );
  const focusedPaneId = useMemo(
    () => focusedPaneTabState.pane?.id ?? null,
    [focusedPaneTabState.pane],
  );
  const focusedPaneTabIds = useMemo(() => tabs.map((tab) => tab.tabId), [tabs]);
  const workspaceIdByTabId = useMemo(
    () =>
      new Map(
        tabs.map((tab) => [
          tab.tabId,
          resolveWorkspaceTabWorkspaceId({
            target: tab.target,
            routeWorkspaceId: normalizedWorkspaceId,
            toolWorkspaceId,
          }),
        ]),
      ),
    [tabs, normalizedWorkspaceId, toolWorkspaceId],
  );
  const modifiedFocusedPaneTabIds = useModifiedPanelTabIds({
    serverId: normalizedServerId,
    workspaceId: toolWorkspaceId,
    tabIds: focusedPaneTabIds,
    workspaceIdByTabId,
  });
  const focusedPaneTabDescriptorMap = useStableTabDescriptorMap(tabs);
  const { mountedTabIds: mountedFocusedPaneTabIdsSet } = useMountedTabSet({
    activeTabId,
    allTabIds: focusedPaneTabIds,
    retainedTabIds: modifiedFocusedPaneTabIds,
    cap: 3,
  });
  const mountedFocusedPaneTabIds = useMemo(
    () => focusedPaneTabIds.filter((tabId) => mountedFocusedPaneTabIdsSet.has(tabId)),
    [focusedPaneTabIds, mountedFocusedPaneTabIdsSet],
  );
  const buildMobilePaneContentModel = useCallback(
    function buildMobilePaneContentModel(input: {
      paneId: string | null;
      tab: WorkspaceTabDescriptor;
    }) {
      return buildPaneContentModel({
        tab: input.tab,
        paneId: input.paneId,
        focusPaneBeforeOpen: false,
      });
    },
    [buildPaneContentModel],
  );
  const content = renderWorkspaceContent({
    isMissingWorkspaceDirectory,
    activeTabDescriptor,
    hasHydratedAgents,
    hasLoadedTerminals: terminalsQuery.isSuccess,
    mountedFocusedPaneTabIds,
    focusedPaneTabDescriptorMap,
    isRouteFocused,
    focusedPaneId,
    buildMobilePaneContentModel,
  });

  const buildDesktopPaneContentModel = useCallback(
    function buildDesktopPaneContentModel(input: { paneId: string; tab: WorkspaceTabDescriptor }) {
      return buildPaneContentModel({
        tab: input.tab,
        paneId: input.paneId,
        focusPaneBeforeOpen: true,
      });
    },
    [buildPaneContentModel],
  );

  const desktopTabRowItems = useMemo<WorkspaceDesktopTabRowItem[]>(
    () =>
      tabs.map((tab) => ({
        tab,
        isActive: tab.tabId === activeTabDescriptor?.tabId,
        isCloseHovered: hoveredCloseTabKey === tab.key,
        isClosingTab: closingTabIds.has(tab.tabId),
      })),
    [activeTabDescriptor?.tabId, closingTabIds, hoveredCloseTabKey, tabs],
  );

  const handleFocusPane = useStableEvent(function handleFocusPane(paneId: string) {
    if (!persistenceKey || paneFocusSuppressedRef.current) {
      return;
    }
    focusWorkspacePane(persistenceKey, paneId);
  });

  const handleSplitPane = useCallback(
    function handleSplitPane(input: {
      tabId: string;
      targetPaneId: string;
      position: "left" | "right" | "top" | "bottom";
    }) {
      if (!persistenceKey) {
        return;
      }
      splitWorkspacePane(persistenceKey, input);
    },
    [persistenceKey, splitWorkspacePane],
  );

  const handleMoveTabToPane = useCallback(
    function handleMoveTabToPane(tabId: string, toPaneId: string) {
      if (!persistenceKey) {
        return;
      }
      moveWorkspaceTabToPane(persistenceKey, tabId, toPaneId);
    },
    [moveWorkspaceTabToPane, persistenceKey],
  );

  const handleResizePaneSplit = useCallback(
    function handleResizePaneSplit(groupId: string, sizes: number[]) {
      if (!persistenceKey) {
        return;
      }
      resizeWorkspaceSplit(persistenceKey, groupId, sizes);
    },
    [persistenceKey, resizeWorkspaceSplit],
  );

  const handleReorderTabsInPane = useCallback(
    function handleReorderTabsInPane(paneId: string, tabIds: string[]) {
      if (!persistenceKey) {
        return;
      }
      reorderWorkspaceTabsInPane(persistenceKey, paneId, tabIds);
    },
    [persistenceKey, reorderWorkspaceTabsInPane],
  );

  const handleReorderTabsInFocusedPane = useCallback(
    (nextTabs: WorkspaceTabDescriptor[]) => {
      if (!focusedPaneId) {
        return;
      }
      handleReorderTabsInPane(
        focusedPaneId,
        nextTabs.map((tab) => tab.tabId),
      );
    },
    [focusedPaneId, handleReorderTabsInPane],
  );

  const containerStyle = [styles.container, styles.containerWorkspaceBackground];

  const workspaceScreenGate = renderWorkspaceRouteGate({
    state: workspaceRouteState,
    actions: {
      onRetryHost: handleRetryHost,
      onManageHost: handleManageHost,
      onDismissMissingWorkspace: handleDismissMissingWorkspace,
      onRecoverWorkspace: workspaceRecovery.restore,
      onRetryRecoveryInspection: workspaceRecovery.retryInspection,
    },
  });
  const gatedWorkspaceScreen = renderWorkspaceScreenGateShell({
    gate: workspaceScreenGate,
    workspaceKey: persistenceKey,
  });

  const focusedPaneIdOrUndefined = useMemo(() => focusedPaneId ?? undefined, [focusedPaneId]);
  const hasDesktopWindowTitlebar = !isMobile && getIsElectronRuntime();
  const workspaceHeaderActions = useMemo(
    () => (
      <>
        <PluginWorkspaceMenu hostId={normalizedServerId} workspaceId={toolWorkspaceId} />
        <WorkspaceHeaderActions
          showPanels={Boolean(toolWorkspaceDirectory)}
          showNewTab={Boolean(persistenceKey)}
          bottomPaneOpen={isHeaderBottomPaneOpen}
          onToggleBottomPane={handleToggleTerminalBelowFocusedPane}
          bottomPaneKeys={splitPaneDownKeys?.[0] ?? []}
          onToggleSidePanel={handleToggleSidePanel}
          sidePanelLabel={sidePanelToggleLabel}
          sidePanelOpen={sidePanelToggleAccessibilityState.expanded}
          sidePanelKeys={EXPLORER_TOGGLE_KEYS}
        >
          <WorkspaceNewTabMenuContent
            serverId={normalizedServerId}
            purpose="primary"
            paneId={focusedPaneIdOrUndefined}
            align="end"
          />
        </WorkspaceHeaderActions>
      </>
    ),
    [
      focusedPaneIdOrUndefined,
      handleToggleSidePanel,
      handleToggleTerminalBelowFocusedPane,
      isHeaderBottomPaneOpen,
      normalizedServerId,
      persistenceKey,
      sidePanelToggleAccessibilityState.expanded,
      sidePanelToggleLabel,
      splitPaneDownKeys,
      toolWorkspaceDirectory,
      toolWorkspaceId,
    ],
  );
  const desktopWorkspaceScriptsButton = useMemo(
    () =>
      toolWorkspaceDescriptor && (toolWorkspaceScripts.length > 0 || supportsQuickActions) ? (
        <WorkspaceScriptsButton
          serverId={normalizedServerId}
          workspaceId={toolWorkspaceId}
          projectId={toolWorkspaceDescriptor.projectId}
          workspaceName={toolWorkspaceDescriptor.name}
          workspaceDirectory={toolWorkspaceDirectory ?? ""}
          projectRootPath={toolWorkspaceDescriptor.projectRootPath}
          scripts={toolWorkspaceScripts}
          liveTerminalIds={liveTerminalIds}
          onScriptTerminalStarted={handleScriptTerminalStarted}
          onViewTerminal={handleViewScriptTerminal}
          hideLabels
        />
      ) : null,
    [
      handleScriptTerminalStarted,
      handleViewScriptTerminal,
      liveTerminalIds,
      normalizedServerId,
      supportsQuickActions,
      toolWorkspaceDescriptor,
      toolWorkspaceDirectory,
      toolWorkspaceId,
      toolWorkspaceScripts,
    ],
  );
  const headerRight = useMemo(
    () => (
      <View style={styles.headerRight}>
        {!isMobile ? desktopWorkspaceScriptsButton : null}
        {!isMobile && !hasDesktopWindowTitlebar ? workspaceHeaderActions : null}
        {isMobile ? (
          <HeaderToggleButton
            testID="workspace-explorer-toggle"
            onPress={handleToggleSidePanel}
            tooltipLabel={t("workspace.tabs.sidePanel.toggle")}
            tooltipKeys={EXPLORER_TOGGLE_KEYS}
            tooltipSide="left"
            style={styles.headerActionButton}
            accessible
            accessibilityRole="button"
            accessibilityLabel={sidePanelToggleLabel}
            accessibilityState={sidePanelToggleAccessibilityState}
          >
            {({ hovered }) => {
              const colorMapping = hovered ? foregroundColorMapping : mutedColorMapping;
              // Matches the ghost scripts Play icon in the same header (16 / 1.5).
              return <ThemedPanelRight size={16} strokeWidth={1.5} uniProps={colorMapping} />;
            }}
          </HeaderToggleButton>
        ) : null}
      </View>
    ),
    [
      desktopWorkspaceScriptsButton,
      handleToggleSidePanel,
      isMobile,
      sidePanelToggleAccessibilityState,
      sidePanelToggleLabel,
      t,
      hasDesktopWindowTitlebar,
      workspaceHeaderActions,
    ],
  );

  const createTerminalDisabled = useMemo(
    () => createTerminalMutation.isPending || pendingTerminalCreateInput !== null,
    [createTerminalMutation.isPending, pendingTerminalCreateInput],
  );
  const newTabLauncher = useMemo<NewTabLauncher>(
    () => ({
      workspaceId: normalizedWorkspaceId,
      showChanges: isGitCheckout,
      showPullRequest: hasPullRequest,
      terminalDisabled: createTerminalDisabled,
      launch: launchWorkspaceTab,
    }),
    [
      createTerminalDisabled,
      hasPullRequest,
      isGitCheckout,
      launchWorkspaceTab,
      normalizedWorkspaceId,
    ],
  );
  const desktopFocusModeEnabled = useMemo(
    () => isFocusModeEnabled && !isMobile,
    [isFocusModeEnabled, isMobile],
  );
  const workspaceFloatingPanelPortalHostName = useMemo(
    () =>
      `${WORKSPACE_FLOATING_PANEL_PORTAL_HOST_PREFIX}:${normalizedServerId}:${normalizedWorkspaceId}`,
    [normalizedServerId, normalizedWorkspaceId],
  );
  const desktopSplitContent = useMemo(() => {
    if (!canRenderDesktopPaneSplits || !workspaceLayout || !persistenceKey) {
      return null;
    }
    return (
      <SplitContainer
        layout={workspaceLayout}
        focusModeEnabled={desktopFocusModeEnabled}
        onExitFocusMode={toggleFocusMode}
        workspaceKey={persistenceKey}
        normalizedServerId={normalizedServerId}
        normalizedWorkspaceId={toolWorkspaceId}
        isWorkspaceFocused={isRouteFocused}
        uiTabs={uiTabs}
        hoveredCloseTabKey={hoveredCloseTabKey}
        setHoveredCloseTabKey={setHoveredCloseTabKey}
        closingTabIds={closingTabIds}
        onNavigateTab={navigateToTabId}
        onCloseTab={handleCloseTabById}
        onCopyResumeCommand={handleCopyResumeCommand}
        onCopyAgentId={handleCopyAgentId}
        onCopyTerminalId={handleCopyTerminalId}
        onCopyFilePath={handleCopyFilePath}
        onReloadAgent={handleReloadAgent}
        onRenameTab={handleRenameTab}
        onCloseTabsToLeft={handleCloseTabsToLeftInPane}
        onCloseTabsToRight={handleCloseTabsToRightInPane}
        onCloseOtherTabs={handleCloseOtherTabsInPane}
        onCreateNewTab={handleCreateNewTab}
        buildPaneContentModel={buildDesktopPaneContentModel}
        onFocusPane={handleFocusPane}
        onSplitPane={handleSplitPane}
        onSplitPaneEmpty={handleCreateEmptySplit}
        onMoveTabToPane={handleMoveTabToPane}
        onResizeSplit={handleResizePaneSplit}
        onReorderTabsInPane={handleReorderTabsInPane}
      />
    );
  }, [
    canRenderDesktopPaneSplits,
    workspaceLayout,
    persistenceKey,
    desktopFocusModeEnabled,
    toggleFocusMode,
    normalizedServerId,
    toolWorkspaceId,
    isRouteFocused,
    uiTabs,
    hoveredCloseTabKey,
    closingTabIds,
    navigateToTabId,
    handleCloseTabById,
    handleCopyResumeCommand,
    handleCopyAgentId,
    handleCopyTerminalId,
    handleCopyFilePath,
    handleReloadAgent,
    handleRenameTab,
    handleCloseTabsToLeftInPane,
    handleCloseTabsToRightInPane,
    handleCloseOtherTabsInPane,
    handleCreateNewTab,
    buildDesktopPaneContentModel,
    handleFocusPane,
    handleSplitPane,
    handleCreateEmptySplit,
    handleMoveTabToPane,
    handleResizePaneSplit,
    handleReorderTabsInPane,
  ]);
  const desktopContent = desktopSplitContent ?? content;

  const workspacePanelContent = (
    <WorkspacePanelContent
      launcher={newTabLauncher}
      content={isMobile ? content : desktopContent}
    />
  );

  const workspaceCenterColumn = (
    <NewTabLauncherProvider value={newTabLauncher}>
      {hasDesktopWindowTitlebar ? (
        <DesktopWindowTitlebarActions active={isRouteFocused}>
          {desktopWorkspaceScriptsButton}
          {workspaceHeaderActions}
        </DesktopWindowTitlebarActions>
      ) : null}
      <View style={styles.centerColumn}>
        {!hasDesktopWindowTitlebar ? (
          <ScreenHeader
            left={
              <>
                <SidebarMenuToggle />
                {isMobile &&
                toolWorkspaceDescriptor &&
                (toolWorkspaceScripts.length > 0 || supportsQuickActions) ? (
                  <WorkspaceScriptsButton
                    serverId={normalizedServerId}
                    workspaceId={toolWorkspaceId}
                    projectId={toolWorkspaceDescriptor.projectId}
                    workspaceName={toolWorkspaceDescriptor.name}
                    workspaceDirectory={toolWorkspaceDirectory ?? ""}
                    projectRootPath={toolWorkspaceDescriptor.projectRootPath}
                    scripts={toolWorkspaceScripts}
                    liveTerminalIds={liveTerminalIds}
                    onScriptTerminalStarted={handleScriptTerminalStarted}
                    onViewTerminal={handleViewScriptTerminal}
                    hideLabels
                    presentation="ghost"
                  />
                ) : null}
              </>
            }
            right={headerRight}
          />
        ) : null}

        {isMobile ? (
          <MobileWorkspaceTabSwitcher
            tabs={tabs}
            activeTabKey={activeTabKey}
            activeTab={activeTabDescriptor}
            tabSwitcherOptions={tabSwitcherOptions}
            tabByKey={tabByKey}
            normalizedServerId={normalizedServerId}
            normalizedWorkspaceId={toolWorkspaceId}
            onSelectSwitcherTab={handleSelectSwitcherTab}
            onCopyResumeCommand={handleCopyResumeCommand}
            onCopyAgentId={handleCopyAgentId}
            onCopyTerminalId={handleCopyTerminalId}
            onCopyFilePath={handleCopyFilePath}
            onReloadAgent={handleReloadAgent}
            onRenameTab={handleRenameTab}
            onCloseTab={handleCloseTabById}
            onCloseTabsAbove={handleCloseTabsToLeft}
            onCloseTabsBelow={handleCloseTabsToRight}
            onCloseOtherTabs={handleCloseOtherTabs}
          />
        ) : null}

        {shouldRenderDesktopPaneFallback ? (
          // The splits path renders tab rows inside WorkspacePanelContent, which is what
          // provides NewTabLauncherProvider. This fallback row sits outside it, and its
          // new-tab menu content mounts eagerly, so without its own provider every
          // non-compact native layout (tablets, foldables in landscape) crashed on mount
          // with "NewTabLauncherProvider is required" (#3750).
          <NewTabLauncherProvider value={newTabLauncher}>
            <WorkspaceDesktopTabsRow
              paneId={focusedPaneIdOrUndefined}
              isFocused={isRouteFocused}
              tabs={desktopTabRowItems}
              normalizedServerId={normalizedServerId}
              normalizedWorkspaceId={toolWorkspaceId}
              setHoveredCloseTabKey={setHoveredCloseTabKey}
              onNavigateTab={navigateToTabId}
              onCloseTab={handleCloseTabById}
              onCopyResumeCommand={handleCopyResumeCommand}
              onCopyAgentId={handleCopyAgentId}
              onCopyTerminalId={handleCopyTerminalId}
              onCopyFilePath={handleCopyFilePath}
              onReloadAgent={handleReloadAgent}
              onRenameTab={handleRenameTab}
              onCloseTabsToLeft={handleCloseTabsToLeft}
              onCloseTabsToRight={handleCloseTabsToRight}
              onCloseOtherTabs={handleCloseOtherTabs}
              onCreateNewTab={handleCreateNewTab}
              onReorderTabs={handleReorderTabsInFocusedPane}
              focusModeEnabled={desktopFocusModeEnabled}
              onExitFocusMode={toggleFocusMode}
            />
          </NewTabLauncherProvider>
        ) : null}

        <View style={styles.centerContent}>{workspacePanelContent}</View>
      </View>
    </NewTabLauncherProvider>
  );

  const renderedWorkspaceScreen = (
    <RenderProfile id="WorkspaceScreenContent">
      <View style={containerStyle}>
        <WorkspaceDocumentTitleEffectSlot
          tab={activeTabDescriptor}
          serverId={normalizedServerId}
          workspaceId={toolWorkspaceId}
          isRouteFocused={isRouteFocused}
        />
        <View style={styles.threePaneRow}>
          <FloatingPanelPortalHostNameProvider hostName={workspaceFloatingPanelPortalHostName}>
            {workspaceCenterColumn}
          </FloatingPanelPortalHostNameProvider>
          <FloatingPanelPortalHost name={workspaceFloatingPanelPortalHostName} />
        </View>
        <ImportSessionSheet
          visible={isRouteFocused && isImportSheetVisible}
          client={client}
          serverId={normalizedServerId}
          cwd={toolWorkspaceDirectory}
          workspaceId={toolWorkspaceId}
          onClose={closeImportSheet}
          onImportedAgent={handleImportedAgent}
        />
        <WorkspaceTabRenameModal
          renamingTab={isRouteFocused ? renamingTab : null}
          onSubmit={handleRenameModalSubmit}
          onClose={handleRenameModalClose}
        />
        <RuntimeResourceSheet serverId={normalizedServerId} active={isRouteFocused} />
      </View>
    </RenderProfile>
  );

  if (gatedWorkspaceScreen) {
    return gatedWorkspaceScreen;
  }
  return createElement(WorkspaceScreenFocusBoundary, {
    workspaceKey: persistenceKey,
    content: renderedWorkspaceScreen,
  });
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  containerWorkspaceBackground: {
    backgroundColor: theme.colors.surfaceWorkspace,
  },
  threePaneRow: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    alignItems: "stretch",
  },
  centerColumn: {
    flex: 1,
    minHeight: 0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: {
      xs: theme.spacing[1],
      md: theme.spacing[2],
    },
  },
  headerActionButton: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  newTabActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  newTabActionButton: {
    width: 30,
    height: 30,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    alignItems: "center",
    justifyContent: "center",
  },
  newTabActionButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  newTabTooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  newTabTooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  newTabTooltipShortcut: {},
  mobileTabsRow: {
    backgroundColor: theme.colors.surface0,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  switcherTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2] + theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  switcherTriggerPressed: {
    backgroundColor: theme.colors.surface1,
  },
  switcherTriggerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flex: 1,
    minWidth: 0,
  },
  switcherTriggerIcon: {
    flexShrink: 0,
  },
  switcherTriggerText: {
    minWidth: 0,
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  headerMenuProfileIconWrapper: {
    width: 16,
    height: 16,
  },
  tabsContainer: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    flexDirection: "row",
    alignItems: "center",
  },
  tabsScroll: {
    flex: 1,
    minWidth: 0,
  },
  tabsContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  tabsActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingRight: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  centerContent: {
    flex: 1,
    minHeight: 0,
  },
  tab: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    maxWidth: 260,
  },
  tabHandle: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flex: 1,
    minWidth: 0,
  },
  tabIcon: {
    flexShrink: 0,
  },
  tabActive: {
    backgroundColor: theme.colors.surface2,
  },
  tabHovered: {
    backgroundColor: theme.colors.surface2,
  },
  tabLabel: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  tabLabelWithCloseButton: {
    paddingRight: 0,
  },
  tabLabelActive: {
    color: theme.colors.foreground,
  },
  tabCloseButton: {
    width: 18,
    height: 18,
    marginLeft: 0,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  tabCloseButtonShown: {
    opacity: 1,
  },
  tabCloseButtonHidden: {
    opacity: 0,
  },
  tabCloseButtonActive: {
    backgroundColor: theme.colors.surface3,
  },
  content: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
    position: "relative",
  },
  mobileMountedTabSlot: {
    ...RNStyleSheet.absoluteFillObject,
  },
  contentPlaceholder: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
}));

const EXPLORER_TOGGLE_KEYS: ShortcutKey[] = ["mod", "E"];
