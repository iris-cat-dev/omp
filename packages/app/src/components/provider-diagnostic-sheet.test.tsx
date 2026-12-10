/**
 * @vitest-environment jsdom
 */
import React, { type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { OmpProviderLoginCompletedMessage } from "@omp-desktop/protocol/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OmpProviderConfigurationPanel } from "@/components/provider-diagnostic-sheet";
import { useMenuContext } from "@/components/ui/menu/menu-context";
import { MenuItem, MenuSeparator } from "@/components/ui/menu/menu-item";
import { MenuRoot, MenuTrigger } from "@/components/ui/menu/menu-root";
import {
  ompProviderManagementQueryKey,
  useOmpProviderAccountQuota,
} from "@/hooks/use-omp-account-quota";
import { OmpCodexQuotaDetails, OmpQuotaServerContext } from "./omp-codex-quota-details";

type ManagementClient = Pick<
  DaemonClient,
  "getOmpProviderManagement" | "reorderOmpProviderAccounts"
> &
  Partial<
    Pick<
      DaemonClient,
      | "listProviderUsage"
      | "startOmpProviderLogin"
      | "finishOmpProviderLogin"
      | "cancelOmpProviderLogin"
    >
  >;
type ManagementResponse = Awaited<ReturnType<ManagementClient["getOmpProviderManagement"]>>;

const runtime = vi.hoisted(() => ({
  client: null as ManagementClient | null,
  refresh: vi.fn(async () => undefined),
  translate: (key: string) => key,
  isConnected: false,
  providerUsageList: false,
  loginListeners: new Set<(message: OmpProviderLoginCompletedMessage) => void>(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () =>
    runtime.client &&
    Object.assign(runtime.client, {
      on: (type: string, handler: (message: OmpProviderLoginCompletedMessage) => void) => {
        if (type === "omp.provider.login.completed") runtime.loginListeners.add(handler);
        return () => runtime.loginListeners.delete(handler);
      },
    }),
  useHostRuntimeIsConnected: () => runtime.isConnected,
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        "server-1": {
          client: runtime.client,
          serverInfo: {
            features: {
              ompProviderManagement: true,
              providerUsageList: runtime.providerUsageList,
            },
          },
        },
      },
    }),
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: runtime.refresh }),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ t: runtime.translate, i18n: { language: "en" } }),
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => undefined) }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => false) }));

// These editors and platform overlays are not part of account reordering.
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? <section>{children}</section> : null,
  AdaptiveTextInput: ({
    testID,
    initialValue,
    onChangeText,
    placeholder,
  }: {
    testID?: string;
    initialValue?: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
  }) => (
    <input
      data-testid={testID}
      defaultValue={initialValue}
      onChange={(event) => onChangeText?.(event.currentTarget.value)}
      placeholder={placeholder}
    />
  ),
}));
// Exercise real menu selection without mounting the platform positioning surface in jsdom.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: (props: ComponentProps<typeof MenuRoot>) => <MenuRoot {...props} />,
  DropdownMenuTrigger: (props: ComponentProps<typeof MenuTrigger>) => <MenuTrigger {...props} />,
  DropdownMenuItem: (props: ComponentProps<typeof MenuItem>) => <MenuItem {...props} />,
  DropdownMenuSeparator: (props: ComponentProps<typeof MenuSeparator>) => <MenuSeparator {...props} />,
  DropdownMenuContent: ({ children }: { children: ReactNode }) =>
    useMenuContext("DropdownMenuContent").open ? children : null,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: () => null,
  TooltipContent: () => null,
  TooltipTrigger: () => null,
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/settings-textarea", () => ({ SettingsTextArea: () => null }));

const queryClients: QueryClient[] = [];
const settlePendingRequests: Array<() => void> = [];

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("open", vi.fn());
});

afterEach(async () => {
  cleanup();
  await Promise.all(queryClients.map((client) => client.cancelQueries()));
  await act(async () => {
    for (const settle of settlePendingRequests.splice(0)) settle();
  });
  for (const client of queryClients.splice(0)) client.clear();
  runtime.client = null;
  runtime.isConnected = false;
  runtime.providerUsageList = false;
  runtime.loginListeners.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function management(credentialIds: number[]): ManagementResponse {
  return {
    requestId: "test-management",
    configPath: "/tmp/models.yml",
    configYaml: "providers: {}\n",
    providerModels: [],
    loginProviders: [
      {
        id: "openai-codex",
        name: "OpenAI Codex",
        available: true,
        authenticated: true,
        accounts: credentialIds.map((credentialId) => ({
          credentialId,
          quota: { status: "available", weeklyUsedPct: 20 },
        })),
      },
    ],
  };
}

function deferredManagement(fallback: ManagementResponse) {
  let resolve!: (result: ManagementResponse) => void;
  const promise = new Promise<ManagementResponse>((done) => {
    resolve = done;
  });
  // Also settle the request when an assertion fails before the normal resolution.
  settlePendingRequests.push(() => resolve(fallback));
  return { promise, resolve };
}

function QuotaConsumer({ providerId = "openai-codex" }: { providerId?: string }) {
  const { accounts, loading } = useOmpProviderAccountQuota("server-1", providerId);
  return (
    <aside>
      <output
        data-testid={providerId === "anthropic" ? "claude-account-order" : "quota-account-order"}
      >
        {accounts.map((account) => account.credentialId).join(",")}
      </output>
      <output data-testid="quota-status">{loading ? "refreshing" : "idle"}</output>
    </aside>
  );
}

async function renderPanel(client: ManagementClient) {
  runtime.client = client;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  queryClients.push(queryClient);
  render(
    <QueryClientProvider client={queryClient}>
      <OmpProviderConfigurationPanel serverId="server-1" />
      <QuotaConsumer />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("omp-manage-provider-openai-codex"));
  await screen.findByTestId("omp-provider-account-menu-2");
  await waitFor(() => {
    expect(screen.getByTestId("quota-account-order").textContent).toBe("1,2");
    expect(screen.getByTestId("quota-status").textContent).toBe("idle");
  });
  return queryClient;
}

describe("OMP provider management loading", () => {
  it("reuses the cached result when settings is reopened", async () => {
    const getOmpProviderManagement = vi.fn(async () => management([1]));
    runtime.client = {
      getOmpProviderManagement,
      reorderOmpProviderAccounts: vi.fn(),
    };
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClients.push(queryClient);

    const first = render(
      <QueryClientProvider client={queryClient}>
        <OmpProviderConfigurationPanel serverId="server-1" />
      </QueryClientProvider>,
    );
    await screen.findByTestId("omp-connected-provider-openai-codex");
    first.unmount();

    render(
      <QueryClientProvider client={queryClient}>
        <OmpProviderConfigurationPanel serverId="server-1" />
      </QueryClientProvider>,
    );
    await screen.findByTestId("omp-connected-provider-openai-codex");

    expect(getOmpProviderManagement).toHaveBeenCalledOnce();
    expect(runtime.refresh).not.toHaveBeenCalled();
  });

  it("shares one management fetch across mounted Codex and Claude account consumers", async () => {
    const result = management([1]);
    result.loginProviders.push({
      id: "anthropic",
      name: "Claude",
      authenticated: true,
      available: true,
      accounts: [{ credentialId: 7, quota: { status: "available", weeklyUsedPct: 80 } }],
    });
    const getOmpProviderManagement = vi.fn(async () => result);
    runtime.client = { getOmpProviderManagement, reorderOmpProviderAccounts: vi.fn() };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(queryClient);
    const mounted = render(
      <QueryClientProvider client={queryClient}>
        <QuotaConsumer />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("quota-account-order").textContent).toBe("1");
    });
    mounted.rerender(
      <QueryClientProvider client={queryClient}>
        <QuotaConsumer />
        <QuotaConsumer providerId="anthropic" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("quota-account-order").textContent).toBe("1");
      expect(screen.getByTestId("claude-account-order").textContent).toBe("7");
    });
    expect(getOmpProviderManagement).toHaveBeenCalledOnce();
  });

  it("keeps provider identity and sign-in state without showing quota or reset controls", async () => {
    const result = management([1]);
    result.loginProviders[0]!.accounts![0]!.quota = {
      status: "available",
      weeklyUsedPct: 80,
      resetCredits: { status: "available", availableCount: 1, credits: [] },
    };
    const getOmpProviderManagement = vi.fn(async () => result);
    runtime.client = { getOmpProviderManagement, reorderOmpProviderAccounts: vi.fn() };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(queryClient);
    render(
      <QueryClientProvider client={queryClient}>
        <OmpProviderConfigurationPanel serverId="server-1" />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByTestId("omp-manage-provider-openai-codex"));
    expect(screen.getByTestId("omp-provider-account-1")).toBeTruthy();
    expect(screen.queryByTestId("omp-provider-account-quota-1")).toBeNull();
    expect(screen.queryByText("settings.providers.omp.codexQuota.cards")).toBeNull();
  });
});

describe("Codex sign-in methods", () => {
  function codexManagement(authenticated: boolean): ManagementResponse {
    const result = management(authenticated ? [1, 2] : []);
    result.loginProviders[0]!.authenticated = authenticated;
    result.loginProviders.push({
      id: "openai-codex-device",
      name: "OpenAI Codex (Device Code)",
      available: true,
      authenticated,
    });
    result.loginProviders.push({
      id: "anthropic",
      name: "Anthropic",
      available: true,
      authenticated: false,
    });
    result.providerModels = authenticated ? [{ id: "openai-codex", modelCount: 8 }] : [];
    return result;
  }

  async function renderDirectory(
    result: ManagementResponse,
    proxyOptions: { strictProxy?: boolean; proxyUrl?: string } = {},
  ) {
    runtime.client = {
      getOmpProviderManagement: async () => result,
      reorderOmpProviderAccounts: vi.fn(),
      startOmpProviderLogin: async (providerId) => ({
        requestId: "start",
        flowId: "codex-login",
        providerId,
        url: "https://example.test/authorize",
        ...proxyOptions,
        instructions:
          providerId === "openai-codex-device"
            ? "Enter the device code"
            : "Authorize in your browser",
      }),
      cancelOmpProviderLogin: async () => ({
        requestId: "cancel",
        flowId: "codex-login",
        cancelled: true,
      }),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(queryClient);
    render(
      <QueryClientProvider client={queryClient}>
        <OmpProviderConfigurationPanel serverId="server-1" />
      </QueryClientProvider>,
    );
    await screen.findByTestId(result.loginProviders.some((provider) => provider.authenticated)
      ? "omp-connected-provider-openai-codex" : "omp-provider-search");
  }

  it.each([
    ["openai-codex", "Authorize in your browser"],
    ["openai-codex-device", "Enter the device code"],
  ])("shows one signed-out Codex provider and starts the %s flow", async (providerId, expected) => {
    await renderDirectory(codexManagement(false));
    fireEvent.click(screen.getByTestId("omp-directory-brand-openai"));

    expect(screen.getAllByText("OpenAI Codex")).toHaveLength(1);
    expect(screen.queryByText("OpenAI Codex (Device Code)")).toBeNull();
    expect(screen.getByText("Anthropic")).toBeTruthy();
    expect(screen.queryByTestId("omp-login-provider-openai-codex-device")).toBeNull();
    if (providerId === "openai-codex-device") {
      fireEvent.click(screen.getByTestId("omp-provider-device-fallback-openai-codex"));
    }
    fireEvent.click(screen.getByTestId(`omp-login-provider-${providerId}`));
    expect(await screen.findByText(expected)).toBeTruthy();
  });

  it("reports an unavailable isolated browser without opening a normal browser in strict mode", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      await renderDirectory(codexManagement(false), {
        strictProxy: true,
        proxyUrl: "http://127.0.0.1:7890/",
      });
      fireEvent.click(screen.getByTestId("omp-directory-brand-openai"));
      fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex"));
      await screen.findByText("settings.providers.omp.login.openFailed");
      expect(open).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  it("keeps one shared account list and both add-account methods after sign-in", async () => {
    await renderDirectory(codexManagement(true));
    fireEvent.click(screen.getByTestId("omp-manage-provider-openai-codex"));

    expect(screen.getAllByTestId("omp-connected-provider-openai-codex")).toHaveLength(1);
    expect(screen.queryByText("OpenAI Codex (Device Code)")).toBeNull();
    expect(screen.getByTestId("omp-provider-account-1")).toBeTruthy();
    expect(screen.getByTestId("omp-provider-account-2")).toBeTruthy();
    expect(screen.queryByTestId("omp-login-provider-openai-codex")).toBeNull();
    fireEvent.click(screen.getByTestId("omp-add-account-openai-codex"));
    expect(screen.getByTestId("omp-login-provider-openai-codex")).toBeTruthy();
    fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex-device"));
    expect(await screen.findByText("Enter the device code")).toBeTruthy();
  });

  it("finds the grouped provider when searching for its device-code alias", async () => {
    await renderDirectory(codexManagement(false));
    fireEvent.change(screen.getByTestId("omp-provider-search"), {
      target: { value: "openai-codex-device" },
    });
    fireEvent.click(screen.getByTestId("omp-directory-brand-openai"));
    fireEvent.click(screen.getByTestId("omp-provider-device-fallback-openai-codex"));

    expect(screen.getByText("OpenAI Codex")).toBeTruthy();
    expect(screen.queryByText("Anthropic")).toBeNull();
    expect(screen.getByTestId("omp-login-provider-openai-codex-device")).toBeTruthy();
  });

  it("keeps device-code sign-in available when browser sign-in is unavailable", async () => {
    const result = codexManagement(false);
    result.loginProviders[0]!.available = false;
    await renderDirectory(result);
    fireEvent.click(screen.getByTestId("omp-directory-brand-openai"));

    expect(screen.getByText("OpenAI Codex")).toBeTruthy();
    expect(screen.queryByTestId("omp-login-provider-openai-codex")).toBeNull();
    fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex-device"));
    expect(await screen.findByText("Enter the device code")).toBeTruthy();
  });

  it("does not offer device-code sign-in when that method is unavailable", async () => {
    const result = codexManagement(false);
    result.loginProviders[1]!.available = false;
    await renderDirectory(result);
    fireEvent.click(screen.getByTestId("omp-directory-brand-openai"));

    expect(screen.getByText("OpenAI Codex")).toBeTruthy();
    expect(screen.queryByTestId("omp-login-provider-openai-codex-device")).toBeNull();
    fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex"));
    expect(await screen.findByText("Authorize in your browser")).toBeTruthy();
  });

  it("keeps the shared account signed in if the two method states differ", async () => {
    const result = codexManagement(true);
    result.loginProviders[0]!.authenticated = false;
    await renderDirectory(result);
    fireEvent.click(screen.getByTestId("omp-manage-provider-openai-codex"));

    expect(screen.getAllByTestId("omp-connected-provider-openai-codex")).toHaveLength(1);
    expect(screen.getByTestId("omp-provider-account-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("omp-add-account-openai-codex"));
    expect(screen.getByTestId("omp-login-provider-openai-codex-device")).toBeTruthy();
  });

  it("retains a standalone device-code provider on runtimes without the browser provider", async () => {
    const result = codexManagement(false);
    result.loginProviders.shift();
    await renderDirectory(result);
    fireEvent.click(screen.getByTestId("omp-directory-brand-openai"));

    expect(screen.getByText("OpenAI Codex (Device Code)")).toBeTruthy();
    fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex-device"));
    expect(await screen.findByText("Enter the device code")).toBeTruthy();
  });
});

describe("OMP automatic login completion", () => {
  const flow = {
    requestId: "start",
    flowId: "flow-codex",
    providerId: "openai-codex",
    url: "https://example.test/oauth",
  };

  function completeLogin(flowId = flow.flowId) {
    for (const listener of runtime.loginListeners) {
      listener({
        type: "omp.provider.login.completed",
        payload: { flowId, providerId: flow.providerId },
      });
    }
  }

  it("closes only the completed login without requiring finish or cancelling saved credentials", async () => {
    const finish = vi.fn();
    const cancel = vi.fn(async () => ({
      requestId: "cancel",
      flowId: flow.flowId,
      cancelled: false,
    }));
    await renderPanel({
      getOmpProviderManagement: async () => management([1, 2]),
      reorderOmpProviderAccounts: vi.fn(),
      startOmpProviderLogin: async () => flow,
      finishOmpProviderLogin: finish,
      cancelOmpProviderLogin: cancel,
    });
    fireEvent.click(screen.getByTestId("omp-add-account-openai-codex"));
    fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex"));
    await screen.findByText("settings.providers.omp.login.complete");

    act(() => completeLogin("another-flow"));
    expect(screen.queryByText("settings.providers.omp.login.complete")).not.toBeNull();
    act(() => completeLogin());

    await waitFor(() =>
      expect(screen.queryByText("settings.providers.omp.login.complete")).toBeNull(),
    );
    cleanup();
    expect(finish).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("does not reopen a login that completed before its start response arrived", async () => {
    await renderPanel({
      getOmpProviderManagement: async () => management([1, 2]),
      reorderOmpProviderAccounts: vi.fn(),
      startOmpProviderLogin: async () => {
        completeLogin();
        return flow;
      },
    });
    fireEvent.click(screen.getByTestId("omp-add-account-openai-codex"));

    await act(async () => fireEvent.click(screen.getByTestId("omp-login-provider-openai-codex")));

    expect(screen.queryByText("settings.providers.omp.login.complete")).toBeNull();
    expect(
      screen.getByTestId("omp-add-account-openai-codex").getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
});

describe("OMP provider account reordering quota synchronization", () => {
  it("updates the mounted quota consumer and ignores a late pre-reorder refetch", async () => {
    const initial = management([1, 2]);
    const reordered = management([2, 1]);
    const oldRefetch = deferredManagement(initial);
    const getOmpProviderManagement = vi.fn(async () => initial);
    const queryClient = await renderPanel({
      getOmpProviderManagement,
      reorderOmpProviderAccounts: vi.fn(async () => reordered),
    });
    const quotaKey = ompProviderManagementQueryKey("server-1");
    const otherHostKey = ompProviderManagementQueryKey("server-2");
    const otherHost = management([3, 4]);
    queryClient.setQueryData(otherHostKey, otherHost);

    getOmpProviderManagement.mockImplementation(() => oldRefetch.promise);
    let refetch!: Promise<void>;
    act(() => {
      refetch = queryClient.refetchQueries({ queryKey: quotaKey, exact: true });
    });
    await waitFor(() => {
      expect(screen.getByTestId("quota-status").textContent).toBe("refreshing");
    });

    fireEvent.click(screen.getByTestId("omp-provider-account-menu-2"));
    fireEvent.click(screen.getByTestId("omp-provider-account-move-up-2"));
    await waitFor(() => {
      expect(screen.getByTestId("quota-account-order").textContent).toBe("2,1");
      expect(screen.getByTestId("quota-status").textContent).toBe("idle");
    });
    expect(queryClient.getQueryData(quotaKey)).toEqual(reordered);
    expect(queryClient.getQueryData(otherHostKey)).toEqual(otherHost);

    await act(async () => {
      oldRefetch.resolve(initial);
      await oldRefetch.promise;
      await refetch;
    });
    expect(screen.getByTestId("quota-account-order").textContent).toBe("2,1");
    expect(queryClient.getQueryData(quotaKey)).toEqual(reordered);
    expect(queryClient.getQueryData(otherHostKey)).toEqual(otherHost);
  });

  it("preserves quota order and cache when reordering fails and displays the error", async () => {
    const initial = management([1, 2]);
    const queryClient = await renderPanel({
      getOmpProviderManagement: vi.fn(async () => initial),
      reorderOmpProviderAccounts: vi.fn().mockRejectedValue(new Error("Account reorder failed")),
    });

    fireEvent.click(screen.getByTestId("omp-provider-account-menu-2"));
    fireEvent.click(screen.getByTestId("omp-provider-account-move-up-2"));

    expect(await screen.findByText("Account reorder failed")).toBeTruthy();
    expect(screen.getByTestId("quota-account-order").textContent).toBe("1,2");
    expect(screen.getByTestId("quota-status").textContent).toBe("idle");
    expect(queryClient.getQueryData(ompProviderManagementQueryKey("server-1"))).toEqual(initial);
  });
});

describe("Codex stale reset deadlines", () => {
  it("keeps expired historical reset times out of the bounded recovery scheduler", async () => {
    vi.useFakeTimers();
    const now = Date.parse("2026-11-07T00:00:00Z");
    vi.setSystemTime(now);
    const failed = management([1]);
    const account = failed.loginProviders[0]!.accounts![0]!;
    account.quota = {
      status: "error",
      weeklyUsedPct: 46,
      weeklyResetsAt: new Date(now - 1_000).toISOString(),
      fetchedAt: new Date(now).toISOString(),
      lastSuccessfulAt: new Date(now - 120_000).toISOString(),
      queryError: { kind: "network" },
    };
    const getOmpProviderManagement = vi.fn(async () => failed);
    runtime.client = { getOmpProviderManagement, reorderOmpProviderAccounts: vi.fn() };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(queryClient);
    queryClient.setQueryData(ompProviderManagementQueryKey("server-1"), failed);
    try {
      await act(async () => {
        render(
          <QueryClientProvider client={queryClient}>
            <QuotaConsumer />
            <OmpQuotaServerContext.Provider value="server-1">
              <OmpCodexQuotaDetails account={account} accountLabel="Account 1" />
            </OmpQuotaServerContext.Provider>
          </QueryClientProvider>,
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(getOmpProviderManagement).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(getOmpProviderManagement).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(getOmpProviderManagement).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(180_000);
      });
      expect(getOmpProviderManagement).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(getOmpProviderManagement).toHaveBeenCalledTimes(3);
      expect(queryClient.getQueryData(ompProviderManagementQueryKey("server-1"))).toEqual(failed);
    } finally {
      cleanup();
      queryClient.clear();
      vi.useRealTimers();
    }
  });
});
