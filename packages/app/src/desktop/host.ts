import { Platform } from "react-native";
import { getElectronHost } from "@/desktop/electron/host";
import type {
  LocalPluginPatch,
  LocalPluginSnapshot,
  LocalPluginDirectoryInstall,
  LocalPluginDirectoryInspection,
  LocalPluginLogEntry,
} from "@omp-desktop/protocol/desktop-local-plugins";
import type { VisualFeedbackImage } from "@omp-desktop/protocol/visual-feedback";
import type {
  PluginClientTrustInstallation,
  PluginClientTrustRequest,
} from "@omp-desktop/protocol/plugin-client-trust";
import type {
  LocalModelProtectionResult,
  LocalModelProtectionSnapshot,
  LocalModelProtectionWrite,
} from "@omp-desktop/protocol/local-models";

export type DesktopNotificationPermission = "granted" | "denied" | "default";

export interface DesktopDialogAskOptions {
  title?: string;
  okLabel?: string;
  cancelLabel?: string;
  kind?: "info" | "warning" | "error";
}

export interface DesktopDialogOpenOptions {
  title?: string;
  defaultPath?: string;
  directory?: boolean;
  createDirectory?: boolean;
  multiple?: boolean;
  filters?: Array<{
    name: string;
    extensions: string[];
  }>;
}

export interface DesktopDialogAskWithCheckboxOptions extends DesktopDialogAskOptions {
  checkboxLabel: string;
  checkboxChecked?: boolean;
}

export interface DesktopDialogAskWithCheckboxResult {
  confirmed: boolean;
  dontAskAgain: boolean;
}

export interface DesktopDialogBridge {
  ask?: (message: string, options?: DesktopDialogAskOptions) => Promise<boolean>;
  askWithCheckbox?: (
    message: string,
    options: DesktopDialogAskWithCheckboxOptions,
  ) => Promise<DesktopDialogAskWithCheckboxResult>;
  open?: (options?: DesktopDialogOpenOptions) => Promise<string | string[] | null>;
}

export interface DesktopNotificationBridge {
  isSupported?: () => Promise<boolean>;
  openSettings?: () => Promise<void>;
  sendNotification?: (
    payload: string | { title: string; body?: string; data?: Record<string, unknown> },
  ) => Promise<boolean>;
}

export type DesktopBrowserTargetId =
  | "system"
  | "chrome"
  | "edge"
  | "firefox"
  | "brave"
  | "chromium"
  | "safari"
  | "custom";

export interface DesktopBrowserTargetDescriptor {
  id: DesktopBrowserTargetId;
  label: string;
  available: boolean;
}

export interface DesktopIsolatedLoginInput {
  flowId: string;
  serverId: string;
  url: string;
  proxyUrl?: string;
  strictProxy?: boolean;
}

export interface DesktopIsolatedLoginResult {
  browserId: string;
  browserLabel: string;
  usingProxyBridge: boolean;
}

export interface DesktopOpenerBridge {
  listBrowsers?: () => Promise<DesktopBrowserTargetDescriptor[]>;
  openUrl?: (url: string) => Promise<void>;
  openIsolatedLogin?: (input: DesktopIsolatedLoginInput) => Promise<DesktopIsolatedLoginResult>;
  cleanupIsolatedLogin?: (flowId: string) => Promise<void>;
  openPath?: (input: { path: string; workspaceRoot: string }) => Promise<void>;
  openWindowsChatPath?: (input: { path: string; locale: string }) => Promise<void>;
  previewWindowsChatPath?: (input: {
    path: string;
    locale: string;
  }) => Promise<
    | { bytes: Uint8Array<ArrayBuffer> }
    | { error: "unsupported" | "tooLarge" | "imageTooLarge" }
    | undefined
  >;
  revealPath?: (input: { path: string; workspaceRoot: string }) => Promise<void>;
}

export interface DesktopEditorTargetDescriptor {
  id: string;
  label: string;
  kind: "editor" | "file-manager";
}

export interface DesktopEditorOpenTargetInput {
  editorId: string;
  workspacePath: string;
  filePath?: string;
  line?: number;
  column?: number;
}

export interface DesktopEditorBridge {
  listTargets?: () => Promise<DesktopEditorTargetDescriptor[]>;
  openTarget?: (input: DesktopEditorOpenTargetInput) => Promise<void>;
}

export interface DesktopWebUtilsBridge {
  getPathForFile?: (file: File) => string;
}

export type DesktopTerminalContextMenuAction = "clear";
export type DesktopFileLinkContextMenuAction = "reveal-in-file-manager";
export type DesktopContextMenuAction =
  | DesktopTerminalContextMenuAction
  | DesktopFileLinkContextMenuAction;

export type DesktopContextMenuInput =
  | {
      kind: "composer-input";
      hasSelection: boolean;
      isEditable: boolean;
    }
  | {
      kind: "terminal";
      hasSelection?: boolean;
      clearLabel?: string;
    }
  | {
      kind: "assistant-http-link";
      url: string;
      openExternalLabel: string;
      copyAddressLabel: string;
    }
  | {
      kind: "assistant-file-link";
      revealLabel: string;
      copyPath?: { path: string; label: string };
    };

export interface DesktopContextMenuLabels {
  addToDictionary: string;
  clear: string;
  copy: string;
  copyAddress: string;
  copyImage: string;
  cut: string;
  inspectElement: string;
  noSuggestions: string;
  openExternal: string;
  paste: string;
  quitApp: string;
  saveImageAs: string;
  selectAll: string;
  showApp: string;
}

export interface DesktopMenuBridge {
  showContextMenu?: (input: DesktopContextMenuInput) => Promise<DesktopContextMenuAction | null>;
  setContextMenuLabels?: (labels: DesktopContextMenuLabels) => Promise<void>;
  setCapturingShortcut?: (capturing: boolean) => Promise<void>;
}

export interface DesktopWindowControlsOverlayUpdate {
  height?: number;
  backgroundColor?: string;
  foregroundColor?: string;
  trafficLightOffsetY?: number;
}

export type DesktopCloseChoice = "background" | "quit" | "cancel";

export interface DesktopCloseChoiceRequest {
  requestId: number;
}

export interface DesktopCloseChoiceResponse extends DesktopCloseChoiceRequest {
  choice: DesktopCloseChoice;
  remember: boolean;
}

export interface DesktopCloseChoiceBridge {
  ready?: () => Promise<DesktopCloseChoiceRequest | null>;
  respond?: (response: DesktopCloseChoiceResponse) => Promise<boolean>;
}

export interface DesktopWindowBridge {
  label?: string;
  toggleMaximize?: () => Promise<void>;
  setFullscreen?: (fullscreen: boolean) => Promise<void>;
  isFullscreen?: () => Promise<boolean>;
  isMaximized?: () => Promise<boolean>;
  updateWindowControls?: (update: DesktopWindowControlsOverlayUpdate) => Promise<void>;
  onResized?: <TEvent = unknown>(
    handler: (event: TEvent) => void,
  ) => Promise<() => void> | (() => void);
  setBadgeCount?: (count?: number) => Promise<void>;
}

export interface DesktopWindowModuleBridge {
  contentReady?: () => Promise<void>;
  openNew?: (options?: { pendingOpenProjectPath?: string | null }) => Promise<void>;
  closeChoice?: DesktopCloseChoiceBridge;
  getCurrentWindow?: () => DesktopWindowBridge;
}

export interface DesktopEventsBridge {
  on?: (event: string, handler: (payload: unknown) => void) => Promise<() => void> | (() => void);
}

export interface DesktopAgentNavigationBridge {
  ready?: () => Promise<{ serverId: string; agentId: string } | null>;
}

export interface DesktopRemoteSshTarget {
  host: string;
  username?: string;
  port?: number;
  identityFile?: string;
}

export interface DesktopRemoteSshStartInput {
  operationId: string;
  target: DesktopRemoteSshTarget;
  relayAddress?: string;
  expectedServerId?: string;
}

export interface DesktopRemoteSshDeployResult {
  operationId: string;
  offerUrl: string;
  hostname: string;
  platform: "linux" | "darwin";
  arch: "x64" | "arm64";
  runtimeRoot: string;
  deployedVersion: string;
  target: DesktopRemoteSshTarget;
}

export interface DesktopRemoteSshProfile {
  serverId: string;
  target: DesktopRemoteSshTarget;
  runtimeRoot: string;
  deployedVersion: string;
  modelSource?: "local" | "remote";
}

export type DesktopRemoteSshEvent =
  | {
      operationId: string;
      type: "phase";
      phase:
        | "connecting"
        | "inspecting"
        | "downloading"
        | "preparing-runtime"
        | "uploading"
        | "installing"
        | "starting"
        | "pairing"
        | "complete";
      message: string;
      progress?: number;
    }
  | { operationId: string; type: "terminal"; data: string }
  | { operationId: string; type: "interactive"; enabled: boolean }
  | { operationId: string; type: "failed"; message: string };

export interface DesktopRemoteSshBridge {
  start?: (input: DesktopRemoteSshStartInput) => Promise<DesktopRemoteSshDeployResult>;
  writeInput?: (input: { operationId: string; input: string }) => Promise<void>;
  cancel?: (input: { operationId: string }) => Promise<void>;
  getProfile?: (serverId: string) => Promise<DesktopRemoteSshProfile | null>;
  saveProfile?: (profile: DesktopRemoteSshProfile) => Promise<void>;
  removeProfile?: (serverId: string) => Promise<void>;
}

export interface DesktopInvokeBridge {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export interface DesktopPluginsBridge {
  startupReady(): Promise<void>;
  getSnapshot(): Promise<LocalPluginSnapshot>;
  patch(input: LocalPluginPatch): Promise<LocalPluginSnapshot>;
  selectBackground(input: {
    provider: { installationId: string; extensionId: string } | null;
    expectedRevision: number;
  }): Promise<LocalPluginSnapshot>;
  reload(input: { installationId: string; expectedRevision: number }): Promise<LocalPluginSnapshot>;
  remove(input: { installationId: string; expectedRevision: number }): Promise<LocalPluginSnapshot>;
  reinstall(input: {
    installationId: string;
    expectedRevision: number;
  }): Promise<LocalPluginSnapshot>;
  clearData(input: {
    installationId: string;
    expectedRevision: number;
  }): Promise<LocalPluginSnapshot>;
  inspectDirectory(input: { directory: string }): Promise<LocalPluginDirectoryInspection>;
  installDirectory(input: LocalPluginDirectoryInstall): Promise<LocalPluginSnapshot>;
  getLogs(input: { installationId: string }): Promise<LocalPluginLogEntry[]>;
  publish(input: {
    installationId: string;
    generation: number;
    clientActivationId: string;
    method: string;
    input?: unknown;
  }): Promise<unknown>;
  openClientScope(input: {
    installationId: string;
    generation: number;
    clientActivationId: string;
    mode: "manage" | "active";
  }): Promise<void>;
  releaseClientScope(input: {
    installationId: string;
    generation: number;
    clientActivationId: string;
  }): Promise<void>;
}

export interface DesktopHostBridge {
  platform?: string;
  beginSaveLocalFile?: (
    suggestedFileName: string,
  ) => Promise<{ saveId: string; fileName: string } | null>;
  commitSaveLocalFile?: (saveId: string, bytes: Uint8Array) => Promise<void>;
  abortSaveLocalFile?: (saveId: string) => Promise<void>;
  loginShell?: string;
  invoke?: DesktopInvokeBridge["invoke"];
  signBrowserScriptDecision?: (id: string, decision: "approved" | "cancelled") => Promise<string>;
  recordRenderingIssue?: () => Promise<boolean>;
  getPendingOpenProject?: () => Promise<string | null>;
  agentNavigation?: DesktopAgentNavigationBridge;
  plugins?: DesktopPluginsBridge;
  pluginClientTrust?: {
    access(request: PluginClientTrustRequest): Promise<boolean | null>;
    onChanged(handler: (installation: PluginClientTrustInstallation) => void): () => void;
  };
  localModelProtection?: {
    read(): Promise<LocalModelProtectionSnapshot>;
    write(request: LocalModelProtectionWrite): Promise<LocalModelProtectionResult>;
    onChanged(handler: (snapshot: LocalModelProtectionSnapshot) => void): () => void;
  };
  screenshot?: { capture: () => Promise<VisualFeedbackImage | null> };
  events?: DesktopEventsBridge;
  remoteSsh?: DesktopRemoteSshBridge;
  window?: DesktopWindowModuleBridge;
  dialog?: DesktopDialogBridge;
  notification?: DesktopNotificationBridge;
  opener?: DesktopOpenerBridge;
  editor?: DesktopEditorBridge;
  webUtils?: DesktopWebUtilsBridge;
  menu?: DesktopMenuBridge;
}

declare global {
  interface Window {
    paseoDesktop?: DesktopHostBridge;
  }
}

export function getDesktopHost(): DesktopHostBridge | null {
  if (Platform.OS !== "web") {
    return null;
  }
  return getElectronHost();
}

export function isElectronRuntime(): boolean {
  return getDesktopHost() !== null;
}

export function isElectronRuntimeMac(): boolean {
  if (!isElectronRuntime()) {
    return false;
  }
  if (typeof navigator === "undefined") {
    return false;
  }
  const hostPlatform = getDesktopHost()?.platform?.toLowerCase();
  if (hostPlatform === "darwin" || hostPlatform === "mac" || hostPlatform === "macos") {
    return true;
  }
  const ua = navigator.userAgent;
  return ua.includes("Mac OS") || ua.includes("Macintosh");
}
