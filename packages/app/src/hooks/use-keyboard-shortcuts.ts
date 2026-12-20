import { useEffect, useMemo, useRef } from "react";
import { usePathname, useRouter } from "expo-router";
import { getIsElectronRuntime } from "@/constants/layout";
import { getDesktopHost } from "@/desktop/host";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { setCommandCenterFocusRestoreElement } from "@/utils/command-center-focus-restore";
import { returnFromSettings } from "@/navigation/settings-navigation";
import { useKeyboardActionDispatcher } from "@/keyboard/keyboard-action-dispatcher-context";
import {
  type ChordState,
  type KeyboardShortcutInput,
  resolveKeyboardShortcut,
  buildEffectiveBindings,
  getWorkspaceIndexJumpModifierKey,
} from "@/keyboard/keyboard-shortcuts";
import { resolveKeyboardFocusScope } from "@/keyboard/focus-scope";
import type { KeyboardFocusScope, KeyboardShortcutPayload } from "@/keyboard/actions";
import {
  routeKeyboardShortcut,
  type ShortcutAction,
  type ShortcutCallbackName,
} from "@/keyboard/route-shortcut";
import { getShortcutOs } from "@/utils/shortcut-platform";
import { useOpenAddProject } from "@/hooks/use-open-add-project";
import { useKeyboardShortcutOverrides } from "@/hooks/use-keyboard-shortcut-overrides";
import { isNative } from "@/constants/platform";
import { keyboardShortcutsAvailable } from "@/keyboard/availability";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import {
  type ActiveWorkspaceSelection,
  navigateToWorkspace,
  useActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { dispatchTopWebOverlayKeyDown } from "@/lib/overlay-root";

export function useKeyboardShortcuts({
  enabled,
  isMobile,
  isWorkspaceFocusModeEnabled,
  toggleAgentList,
  toggleBothSidebars,
  exitFocusMode,
  cycleTheme,
}: {
  enabled: boolean;
  isMobile: boolean;
  isWorkspaceFocusModeEnabled: boolean;
  toggleAgentList: () => void;
  toggleBothSidebars?: () => void;
  exitFocusMode: () => void;
  cycleTheme?: () => void;
}) {
  const keyboardActionDispatcher = useKeyboardActionDispatcher();
  const pathname = usePathname();
  const router = useRouter();
  const resetModifiers = useKeyboardShortcutsStore((s) => s.resetModifiers);
  const isDesktopApp = getIsElectronRuntime();
  const { overrides, isLoaded: shortcutsLoaded } = useKeyboardShortcutOverrides({
    syncDesktopWindows: isDesktopApp,
  });
  const appShortcutsEnabled =
    enabled && keyboardShortcutsAvailable({ isNative, isCompact: isMobile });
  const bindings = useMemo(() => {
    if (!appShortcutsEnabled && !isDesktopApp) return [];
    const effective = buildEffectiveBindings(overrides);
    // Window creation also works from compact or hostless desktop windows.
    return appShortcutsEnabled
      ? effective
      : effective.filter(({ action }) => action === "window.new");
  }, [appShortcutsEnabled, isDesktopApp, overrides]);
  const isMac = getShortcutOs() === "mac";
  const chordStateRef = useRef<ChordState>({
    candidateIndices: [],
    step: 0,
    timeoutId: null,
  });
  const openProjectPickerAction = useOpenAddProject();
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const keyboardWorkspaceSelectionRef = useRef<ActiveWorkspaceSelection | null>(null);
  const badgeModifierKeyRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (activeWorkspaceSelection) {
      keyboardWorkspaceSelectionRef.current = activeWorkspaceSelection;
    }
  }, [activeWorkspaceSelection]);

  useEffect(() => {
    if (!appShortcutsEnabled && !isDesktopApp) return;

    // Only the modifier that actually performs the workspace-index jump on this
    // runtime should reveal the sidebar number badges (Alt on web, Cmd on
    // desktop Mac, Ctrl on desktop non-Mac). The store ORs altDown/cmdOrCtrlDown
    // to drive badge visibility, so we set the flag matching this runtime.
    // Derived from the effective bindings: `null` when the user unassigned or
    // rebound the jump shortcut, and no `event.key` ever equals null, so the
    // badges simply never appear.
    const badgeModifierKey = getWorkspaceIndexJumpModifierKey(
      { isMac, isDesktop: isDesktopApp },
      bindings,
    );
    const setBadgeModifierDown = (down: boolean) => {
      const state = useKeyboardShortcutsStore.getState();
      if (isDesktopApp) {
        state.setCmdOrCtrlDown(down);
      } else {
        state.setAltDown(down);
      }
    };

    // The keyup listener matches the released key against the modifier derived
    // when the effect last ran, so a modifier held while the jump binding
    // changes can never be released -- the badges would stay up until a blur.
    // Clear on change only: this effect also re-runs on every navigation, and
    // clearing unconditionally would drop the badges mid Cmd+1, Cmd+2.
    if (badgeModifierKeyRef.current !== badgeModifierKey) {
      badgeModifierKeyRef.current = badgeModifierKey;
      resetModifiers();
    }

    const shouldHandle = () => {
      if (typeof document === "undefined") return false;
      if (document.visibilityState !== "visible") return false;
      return true;
    };

    const captureCommandCenterFocusRestore = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const targetEl =
        target?.closest?.("textarea, input, [contenteditable='true']") ??
        (target instanceof HTMLElement ? target : null);
      const active = document.activeElement;
      const activeEl = active instanceof HTMLElement ? active : null;
      setCommandCenterFocusRestoreElement((targetEl as HTMLElement | null) ?? activeEl ?? null);
    };

    const callbacksByName: Record<ShortcutCallbackName, (() => void) | undefined> = {
      "toggle-agent-list": toggleAgentList,
      "toggle-both-sidebars": toggleBothSidebars,
      "cycle-theme": cycleTheme,
    };

    const performShortcutAction = (action: ShortcutAction, event: KeyboardEvent): boolean => {
      switch (action.kind) {
        case "none":
          return false;
        case "dispatch":
          return keyboardActionDispatcher.dispatch(action.action);
        case "navigate-workspace":
          keyboardWorkspaceSelectionRef.current = {
            serverId: action.serverId,
            workspaceId: action.workspaceId,
          };
          navigateToWorkspace({ serverId: action.serverId, workspaceId: action.workspaceId });
          return true;
        case "return-from-settings":
          returnFromSettings({ kind: "root" });
          return true;
        case "router-replace":
          router.replace(action.route as Parameters<typeof router.replace>[0]);
          return true;
        case "router-back":
          router.back();
          return true;
        case "router-push":
          router.push(action.route as Parameters<typeof router.push>[0]);
          return true;
        case "open-project-picker":
          void openProjectPickerAction();
          return true;
        case "open-new-window": {
          const windowBridge = getDesktopHost()?.window;
          if (!shortcutsLoaded || !windowBridge?.openNew) return false;
          void windowBridge.openNew().catch((error) => {
            console.error("[window] failed to create window from shortcut", error);
          });
          return true;
        }
        case "callback":
          callbacksByName[action.name]?.();
          return true;
        case "command-center-toggle": {
          if (action.nextOpen) {
            captureCommandCenterFocusRestore(event);
          }
          useKeyboardShortcutsStore
            .getState()
            .setCommandCenterOpen(action.nextOpen, action.scope ?? null);
          return true;
        }
        case "shortcuts-dialog-toggle":
          useKeyboardShortcutsStore.getState().setShortcutsDialogOpen(action.nextOpen);
          return true;
      }
    };

    const routeAndPerformShortcut = (input: {
      action: string;
      payload: KeyboardShortcutPayload;
      domEvent: KeyboardEvent;
    }): boolean => {
      const store = useKeyboardShortcutsStore.getState();
      const shortcutAction = routeKeyboardShortcut(
        { action: input.action, payload: input.payload },
        {
          pathname,
          isMobile,
          sidebarShortcutTargets: store.sidebarShortcutWorkspaceTargets,
          navigationActiveWorkspace:
            keyboardWorkspaceSelectionRef.current ?? activeWorkspaceSelection,
          commandCenterOpen: store.commandCenterOpen,
          shortcutsDialogOpen: store.shortcutsDialogOpen,
        },
      );
      const handled = performShortcutAction(shortcutAction, input.domEvent);
      if (handled && isWorkspaceFocusModeEnabled && input.action.startsWith("sidebar.")) {
        exitFocusMode();
      }
      return handled;
    };

    const resolveAndPerformShortcut = (input: {
      event: KeyboardShortcutInput;
      focusScope: KeyboardFocusScope;
      domEvent: KeyboardEvent;
    }) => {
      const store = useKeyboardShortcutsStore.getState();
      const result = resolveKeyboardShortcut({
        event: input.event,
        context: {
          isMac,
          isDesktop: isDesktopApp,
          focusScope: input.focusScope,
          commandCenterOpen: store.commandCenterOpen,
        },
        chordState: chordStateRef.current,
        onChordReset: () => {
          chordStateRef.current = {
            candidateIndices: [],
            step: 0,
            timeoutId: null,
          };
        },
        bindings,
      });
      chordStateRef.current = result.nextChordState;

      if (result.preventDefault) {
        input.domEvent.preventDefault();
        input.domEvent.stopPropagation();
      }

      if (!result.match) {
        return;
      }

      const handled = routeAndPerformShortcut({
        action: result.match.action,
        payload: result.match.payload,
        domEvent: input.domEvent,
      });
      if (!handled) {
        return;
      }

      if (result.match.preventDefault) {
        input.domEvent.preventDefault();
      }
      if (result.match.stopPropagation) {
        input.domEvent.stopPropagation();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandle()) {
        return;
      }

      if (dispatchTopWebOverlayKeyDown(event)) {
        return;
      }

      // During IME composition, Enter confirms the candidate selection and must
      // not route through global shortcuts like message send.
      if (isImeComposingKeyboardEvent(event)) {
        return;
      }

      const store = useKeyboardShortcutsStore.getState();
      if (store.capturingShortcut) {
        return;
      }

      const key = event.key ?? "";
      if (key === badgeModifierKey && !event.shiftKey) {
        setBadgeModifierDown(true);
      }
      if (key === "Shift") {
        const state = useKeyboardShortcutsStore.getState();
        if (state.altDown || state.cmdOrCtrlDown) {
          state.resetModifiers();
        }
      }

      const focusScope = resolveKeyboardFocusScope({
        target: event.target,
        commandCenterOpen: store.commandCenterOpen,
      });
      resolveAndPerformShortcut({
        event,
        focusScope,
        domEvent: event,
      });
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const key = event.key ?? "";
      if (key === badgeModifierKey) {
        setBadgeModifierDown(false);
      }
    };

    const handleBlurOrHide = () => {
      resetModifiers();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlurOrHide);
    document.addEventListener("visibilitychange", handleBlurOrHide);

    return () => {
      if (chordStateRef.current.timeoutId !== null) {
        clearTimeout(chordStateRef.current.timeoutId);
        chordStateRef.current = {
          candidateIndices: [],
          step: 0,
          timeoutId: null,
        };
      }
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleBlurOrHide);
      document.removeEventListener("visibilitychange", handleBlurOrHide);
    };
  }, [
    appShortcutsEnabled,
    bindings,
    cycleTheme,
    exitFocusMode,
    activeWorkspaceSelection,
    isDesktopApp,
    isMac,
    isMobile,
    isWorkspaceFocusModeEnabled,
    keyboardActionDispatcher,
    openProjectPickerAction,
    pathname,
    resetModifiers,
    router,
    shortcutsLoaded,
    toggleAgentList,
    toggleBothSidebars,
  ]);
}
