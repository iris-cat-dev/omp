import React, { act } from "react";
import type * as Reanimated from "react-native-reanimated";
import type * as ReactI18next from "react-i18next";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { expect, it, vi } from "vitest";
import { FloatingPanelPortalHost } from "@/components/ui/floating-panel-portal";
import { resetRuntimePointerModalityForTests } from "@/hooks/use-fine-pointer";
import { KeyboardActionDispatcherProvider } from "@/keyboard/keyboard-action-dispatcher-context";
import {
  WorkspaceDesktopTabsRow,
  type WorkspaceDesktopTabRowItem,
} from "./workspace-desktop-tabs-row";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, text: string) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  },
}));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/components/toast-host", () => ({
  ToastViewport: () => null,
  useToastHost: () => {
    throw new Error("This fixture does not mount the app shell");
  },
}));
vi.mock("@/panels/register-panels", () => ({ ensurePanelsRegistered: () => {} }));
vi.mock("@/plugins/menus", () => {
  const entries: [] = [];
  return { PluginMenuIcon: () => null, usePluginTabMenuEntries: () => entries };
});
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  // Load RN Web inside the hoisted factory, before static imports have initialized.
  const { ScrollView, View } = await import("react-native");
  return {
    ...actual,
    default: { ...actual.default, ScrollView, View },
    useAnimatedScrollHandler: () => undefined,
  };
});

const tabId = "touch-tab";
const tab: WorkspaceDesktopTabRowItem = {
  tab: { key: tabId, tabId, kind: "new_tab", target: { kind: "new_tab" } },
  isActive: false,
  isCloseHovered: false,
  isClosingTab: false,
  presentation: {
    key: tabId,
    kind: "new_tab",
    label: "New tab",
    subtitle: "",
    tooltip: "New tab",
    modified: false,
    titleState: "ready",
    icon: () => null,
    statusBucket: null,
  },
};
const noop = () => {};

async function waitForGesture(ms: number) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
}

it("holds or cancels on the first touch without navigating, and navigates on a tap", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRuntimePointerModalityForTests();
  const container = document.createElement("div");
  container.style.width = "700px";
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();
  const onNavigateTab = vi.fn();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <PortalProvider>
            <KeyboardActionDispatcherProvider>
              <WorkspaceDesktopTabsRow
                tabs={[tab]}
                normalizedServerId="server-1"
                normalizedWorkspaceId="workspace-1"
                setHoveredCloseTabKey={noop}
                onNavigateTab={onNavigateTab}
                onCloseTab={noop}
                onCopyResumeCommand={noop}
                onCopyAgentId={noop}
                onCopyTerminalId={noop}
                onCopyFilePath={noop}
                onReloadAgent={noop}
                onRenameTab={noop}
                onCloseTabsToLeft={noop}
                onCloseTabsToRight={noop}
                onCloseOtherTabs={noop}
                onCreateNewTab={noop}
                onReorderTabs={noop}
                focusModeEnabled={false}
                onExitFocusMode={noop}
              />
              <FloatingPanelPortalHost />
            </KeyboardActionDispatcherProvider>
          </PortalProvider>
        </QueryClientProvider>,
      ),
    );
    const findTrigger = () =>
      container.querySelector<HTMLElement>(`[data-testid="workspace-tab-${tabId}"]`);
    await expect.poll(findTrigger).not.toBeNull();
    const trigger = findTrigger()!;
    const close = `[data-testid="workspace-tab-context-${tabId}-close"]`;
    const { left, top, height } = trigger.getBoundingClientRect();
    const point = { clientX: left + 12, clientY: top + height / 2 };
    const pointer = {
      ...point,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      bubbles: true,
    };
    const touch = new Touch({ ...point, identifier: 1, target: trigger });
    const touchEventTypes = { down: "touchstart", up: "touchend", cancel: "touchcancel" };
    const contact = (phase: "down" | "up" | "cancel") => {
      trigger.dispatchEvent(new PointerEvent(`pointer${phase}`, pointer));
      trigger.dispatchEvent(
        new TouchEvent(touchEventTypes[phase], {
          bubbles: true,
          cancelable: true,
          touches: phase === "down" ? [touch] : [],
          changedTouches: [touch],
        }),
      );
    };

    act(() => contact("down"));
    await waitForGesture(425);
    await expect.poll(() => document.querySelector(close)).not.toBeNull();
    act(() => {
      contact("up");
      trigger.dispatchEvent(new PointerEvent("click", { ...pointer, detail: 1 }));
    });
    expect(onNavigateTab).not.toHaveBeenCalled();
    act(() => document.querySelector<HTMLElement>(close)!.click());
    await expect.poll(() => document.querySelector(close)).toBeNull();

    act(() => contact("down"));
    await waitForGesture(80);
    act(() => contact("cancel"));
    await waitForGesture(400);
    expect(document.querySelector(close)).toBeNull();
    expect(onNavigateTab).not.toHaveBeenCalled();

    act(() => {
      contact("down");
      contact("up");
      expect(onNavigateTab).not.toHaveBeenCalled();
      trigger.dispatchEvent(new PointerEvent("click", { ...pointer, detail: 1 }));
    });
    expect(onNavigateTab).toHaveBeenCalledExactlyOnceWith(tabId);
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    resetRuntimePointerModalityForTests();
    vi.unstubAllGlobals();
  }
});
