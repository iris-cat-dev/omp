/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import { TEAM_WORKER_LABEL } from "@omp-desktop/protocol/agent-team";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useSessionStore } from "@/stores/session-store";

const {
  theme,
  historyState,
  archiveAgent,
  unarchiveAgent,
  deleteAgent,
  confirmDialog,
  toastError,
} = vi.hoisted(() => ({
  theme: {
    spacing: { 0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
    iconSize: { sm: 14, lg: 24 },
    fontSize: { sm: 13, base: 15, lg: 17, "3xl": 28 },
    fontWeight: { semibold: "600" as const, bold: "700" as const },
    colors: {
      surface0: "#000",
      foreground: "#fff",
      foregroundMuted: "#aaa",
    },
  },
  historyState: {
    current: {
      agents: [] as AggregatedAgent[],
      hasMore: false,
      isInitialLoad: false,
      isLoadingMore: false,
      isError: false,
      hasReachableHosts: true,
      isSearchSupported: false,
      isSearchTruncated: false,
      searchMatchesByAgentKey: {},
      hostErrors: [],
      loadMore: vi.fn(),
      refreshAll: vi.fn(async () => {}),
    },
  },
  archiveAgent: vi.fn(async () => {}),
  unarchiveAgent: vi.fn(async () => {}),
  deleteAgent: vi.fn(async () => {}),
  confirmDialog: vi.fn(async () => true),
  toastError: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  Text: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("span", null, children),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function" ? (factory as (t: typeof theme) => unknown)(theme) : factory,
  },
  useUnistyles: () => ({ theme }),
}));

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

vi.mock("expo-router", () => ({
  router: { setParams: vi.fn(), dismissTo: vi.fn() },
  useLocalSearchParams: () => ({}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

vi.mock("lucide-react-native", () => {
  const icon = (name: string) => {
    const Icon = () => React.createElement("span", { "data-icon": name });
    Icon.displayName = name;
    return Icon;
  };
  return {
    Archive: icon("Archive"),
    ArchiveRestore: icon("ArchiveRestore"),
    CheckSquare: icon("CheckSquare"),
    ChevronLeft: icon("ChevronLeft"),
    History: icon("History"),
    Info: icon("Info"),
    Search: icon("Search"),
    Trash2: icon("Trash2"),
  };
});

vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: ({ title }: { title: string }) => React.createElement("header", null, title),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    loading,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        disabled: Boolean(disabled),
        "data-loading": loading ? "true" : "false",
        "data-testid": testID,
        onClick: onPress,
      },
      children,
    ),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("div", { "data-testid": "spinner" }),
}));

vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: () => React.createElement("div", { "data-testid": "segmented-control" }),
}));

vi.mock("@/components/ui/search-field", () => ({
  SearchField: () => React.createElement("input", { "data-testid": "search-field" }),
}));

vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: () => React.createElement("div", { "data-testid": "host-filter" }),
}));

vi.mock("@/components/hosts/host-picker", () => ({
  ALL_HOSTS_OPTION_ID: "__all__",
}));

vi.mock("@/components/agent-list", () => ({
  AgentList: ({
    agents,
    selectionMode,
    selectedAgentKeys,
    onToggleAgentSelection,
  }: {
    agents: AggregatedAgent[];
    selectionMode?: boolean;
    selectedAgentKeys?: ReadonlySet<string>;
    onToggleAgentSelection?: (agent: AggregatedAgent) => void;
  }) =>
    React.createElement(
      "div",
      { "data-testid": "agent-list", "data-selection-mode": String(Boolean(selectionMode)) },
      agents.map((agent) => {
        const key = `${agent.serverId}:${agent.id}`;
        return React.createElement(
          "button",
          {
            key,
            type: "button",
            "data-testid": `agent-row-${agent.id}`,
            "data-selected": String(Boolean(selectedAgentKeys?.has(key))),
            onClick: () => onToggleAgentSelection?.(agent),
          },
          agent.title ?? agent.id,
        );
      }),
    ),
}));

vi.mock("@/hooks/use-agent-history", () => ({
  useAgentHistory: () => historyState.current,
}));

vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "srv-1", label: "Local" }],
}));

vi.mock("@/utils/host-routes", () => ({
  buildOpenProjectRoute: () => "/open-project",
}));

vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent }),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

vi.mock("@/hooks/use-delete-agent", () => ({
  useDeleteAgent: () => ({ deleteAgent }),
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: toastError }),
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog,
}));

import { SessionsScreen } from "./sessions-screen";

function makeHistoryAgent(overrides: Partial<AggregatedAgent> & { id: string }): AggregatedAgent {
  return {
    serverId: "srv-1",
    serverLabel: "Local",
    title: overrides.id,
    status: "closed",
    lastActivityAt: new Date("2026-04-02T00:00:00.000Z"),
    cwd: "/repo",
    workspaceId: `ws-${overrides.id}`,
    provider: "codex",
    pendingPermissionCount: 0,
    requiresAttention: false,
    attentionReason: undefined,
    attentionTimestamp: null,
    archivedAt: null,
    createdAt: new Date("2026-04-01T00:00:00.000Z"),
    labels: {},
    ...overrides,
  };
}

describe("SessionsScreen bulk unarchive", () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  function renderScreen() {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SessionsScreen />
        </QueryClientProvider>,
      );
    });
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    archiveAgent.mockReset();
    unarchiveAgent.mockReset();
    queryClient = new QueryClient();
    const store = useSessionStore.getState();
    store.initializeSession("srv-1", { unarchiveAgent } as unknown as DaemonClient);
    store.updateSessionServerInfo("srv-1", {
      serverId: "srv-1",
      hostname: "Local",
      version: "test",
      features: { agentUnarchive: true },
    });
    deleteAgent.mockReset();
    confirmDialog.mockReset();
    confirmDialog.mockResolvedValue(true);
    toastError.mockReset();
    historyState.current = {
      ...historyState.current,
      agents: [
        makeHistoryAgent({ id: "active-1", archivedAt: null }),
        makeHistoryAgent({ id: "archived-1", archivedAt: new Date("2026-04-02T01:00:00.000Z") }),
        makeHistoryAgent({ id: "archived-2", archivedAt: new Date("2026-04-02T02:00:00.000Z") }),
        makeHistoryAgent({
          id: "worker",
          archivedAt: new Date("2026-04-02T02:00:00.000Z"),
          labels: { [TEAM_WORKER_LABEL]: "lead" },
        }),
      ],
    };
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    queryClient.clear();
    useSessionStore.setState({ sessions: {} });
    container.remove();
  });

  const getButton = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null;

  it("excludes Team Workers and active conversations from confirmation and restoration", async () => {
    renderScreen();

    act(() => {
      getButton("sessions-selection-toggle")?.click();
    });

    expect(getButton("sessions-bulk-archive")?.disabled).toBe(true);
    expect(getButton("sessions-bulk-unarchive")?.disabled).toBe(true);

    act(() => {
      getButton("agent-row-worker")?.click();
    });
    expect(getButton("sessions-bulk-unarchive")?.disabled).toBe(true);

    act(() => {
      getButton("agent-row-active-1")?.click();
    });
    expect(getButton("sessions-bulk-archive")?.disabled).toBe(false);
    expect(getButton("sessions-bulk-unarchive")?.disabled).toBe(true);

    // Selecting archived sessions enables unarchive alongside archive.
    act(() => {
      getButton("agent-row-archived-1")?.click();
      getButton("agent-row-archived-2")?.click();
    });
    expect(getButton("sessions-bulk-unarchive")?.disabled).toBe(false);

    await act(async () => {
      getButton("sessions-bulk-unarchive")?.click();
    });

    expect(confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('"count":2') }),
    );
    expect(unarchiveAgent.mock.calls.flat()).toEqual(["archived-1", "archived-2"]);
    // Exits selection mode after all candidates succeed.
    expect(getButton("sessions-bulk-toolbar")).toBeNull();
  });

  it("keeps failed sessions selected and shows an error toast on partial failure", async () => {
    unarchiveAgent
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("workspace directory missing"));

    renderScreen();

    act(() => {
      getButton("sessions-selection-toggle")?.click();
    });
    act(() => {
      getButton("agent-row-archived-1")?.click();
      getButton("agent-row-archived-2")?.click();
    });

    await act(async () => {
      getButton("sessions-bulk-unarchive")?.click();
    });

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(getButton("agent-row-archived-1")?.getAttribute("data-selected")).toBe("false");
    expect(getButton("agent-row-archived-2")?.getAttribute("data-selected")).toBe("true");
  });
});
