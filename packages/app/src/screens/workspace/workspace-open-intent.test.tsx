/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";

const route = vi.hoisted(() => ({
  local: { serverId: "intent-host", workspaceId: "new", open: undefined as string | undefined },
  global: { open: "agent:archived-agent" },
  hydrated: true,
  exists: true,
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => route.local,
  useGlobalSearchParams: () => route.global,
  useRootNavigationState: () => ({ key: "root" }),
  usePathname: () => "/h/intent-host/workspace/new",
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ setParams: vi.fn() }),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/screens/workspace/workspace-screen", () => ({ WorkspaceScreen: () => null }));
vi.mock("@/navigation/workspace-route-navigation", () => ({ navigateToHostWorkspaceRoute: vi.fn() }));
vi.mock("@/stores/session-store-hooks", () => ({
  useHasHydratedWorkspaces: () => route.hydrated,
  useWorkspaceExists: () => route.exists,
}));
vi.mock("@/stores/workspace-layout-store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaceLayoutStoreHydrated: () => true,
}));

import HostWorkspaceIndexRoute from "@/app/h/[serverId]/workspace/[workspaceId]";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import {
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";

const key = "intent-host:project:project";

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession("intent-host");
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  route.local.open = undefined;
  route.hydrated = true;
  route.exists = true;
});

beforeEach(() => {
  vi.stubGlobal("React", React);
  const session = useSessionStore.getState();
  session.initializeSession("intent-host", null as unknown as DaemonClient);
  session.setWorkspaces(
    "intent-host",
    new Map([
      [
        "new",
        {
          id: "new",
          projectId: "project",
          projectDisplayName: "Project",
          projectRootPath: "/repo",
          workspaceDirectory: "/repo",
          projectKind: "git",
          workspaceKind: "checkout",
          name: "New workspace",
          status: "done",
          statusEnteredAt: null,
          archivingAt: null,
          diffStat: null,
          scripts: [],
        } satisfies WorkspaceDescriptor,
      ],
    ]),
  );
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
});

it("preserves the requested agent in the URL until the saved layout has loaded", () => {
  vi.spyOn(useWorkspaceLayoutStore.persist, "hasHydrated").mockReturnValue(false);
  const url = navigateToWorkspace({
    serverId: "intent-host",
    workspaceId: "new",
    target: { kind: "agent", agentId: "archived-agent", workspaceId: "new" },
  });
  expect(url).toBe("/h/intent-host/workspace/new?open=agent%3Aarchived-agent");
  expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[key]).toBeUndefined();
});

it("opens a cached conversation before live directory hydration, but only in its own workspace", () => {
  route.hydrated = false;
  route.local.open = "agent:archived-agent";
  const agent = { id: "archived-agent", workspaceId: "another" } as Agent;
  const session = useSessionStore.getState();
  session.setAgentDetails("intent-host", new Map([[agent.id, agent]]));
  const mounted = render(<HostWorkspaceIndexRoute />);
  expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[key]).toBeUndefined();

  route.exists = false;
  act(() => {
    session.setAgentDetails("intent-host", new Map([[agent.id, { ...agent, workspaceId: "new" }]]));
  });
  expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[key]).toBeUndefined();

  route.exists = true;
  mounted.rerender(<HostWorkspaceIndexRoute />);
  expect(useWorkspaceLayoutStore.getState().getWorkspaceTabs(key)).toContainEqual(
    expect.objectContaining({ target: { kind: "agent", agentId: agent.id, workspaceId: "new" } }),
  );
});

it("ignores a parent's consumed agent intent while still handling the current page's intent", async () => {
  const draftTabId = useWorkspaceLayoutStore.getState().openTab({
    workspaceKey: key,
    target: { kind: "draft", draftId: "new-draft", workspaceId: "new" },
    intent: "new",
  });

  const mounted = render(<HostWorkspaceIndexRoute />);
  let layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[key]!;
  expect(
    collectAllTabs(layout.root)
      .filter((tab) => tab.target.kind !== "new_tab")
      .map((tab) => tab.target),
  ).toEqual([{ kind: "draft", draftId: "new-draft", workspaceId: "new" }]);
  expect(findPaneById(layout.root, layout.focusedPaneId)?.focusedTabId).toBe(draftTabId);

  await act(async () => {
    route.local.open = "agent:current-agent";
    mounted.rerender(<HostWorkspaceIndexRoute />);
  });
  layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[key]!;
  expect(
    collectAllTabs(layout.root)
      .filter((tab) => tab.target.kind === "agent")
      .map((tab) => tab.target),
  ).toEqual([{ kind: "agent", agentId: "current-agent", workspaceId: "new" }]);

  route.local.open = undefined;
  mounted.rerender(<HostWorkspaceIndexRoute />);
  act(() => useWorkspaceLayoutStore.getState().focusTab(key, draftTabId!));
  route.local.open = "agent:current-agent";
  mounted.rerender(<HostWorkspaceIndexRoute />);
  layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[key]!;
  const agentTab = collectAllTabs(layout.root).find((tab) => tab.target.kind === "agent");
  expect(findPaneById(layout.root, layout.focusedPaneId)?.focusedTabId).toBe(agentTab?.tabId);
});
