/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OmpProviderManagement, ProviderUsageListResponseMessage } from "@omp-desktop/protocol/messages";
import type { AgentUsage } from "@omp-desktop/protocol/agent-types";
import { en } from "@/i18n/resources/en";
import { formatOmpQuotaResetTime } from "@/components/omp-provider-quota";
import { ContextWindowMeter } from "./context-window-meter";
import { ContextUsageDetails } from "./context-usage-details";

const runtime = vi.hoisted(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((media: string) => ({
      media,
      matches: false,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })),
  );
  return {
    getManagement: vi.fn<() => Promise<OmpProviderManagement>>(),
    listUsage: vi.fn<
      (options: { providerId?: string; forceRefresh?: boolean }) => Promise<ProviderUsageListResponseMessage["payload"]>
    >(),
  };
});
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        "quota-host": {
          client: { getOmpProviderManagement: runtime.getManagement },
          serverInfo: { features: { ompProviderManagement: true, providerUsageList: true } },
        },
      },
    }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ listProviderUsage: runtime.listUsage }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { ompProviderAccountNotes: {} }, isLoading: false }),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
// Use the actual web adaptive overlay: the shared native sheet stub does not render content.
// No quota hook, trigger, sheet, or usage renderer is replaced by a forwarding mock.
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  runtime.getManagement.mockReset();
  runtime.listUsage.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.getElementById("overlay-root")?.remove();
});

test.each([
  { label: "a selected credential", selectedId: "71", otherAccountVisible: false },
  {
    label: "separately labelled unselected accounts",
    selectedId: undefined,
    otherAccountVisible: true,
  },
])(
  "a press opens $label before context tokens and reopens with fresh usage",
  async ({ selectedId, otherAccountVisible }) => {
    const management: OmpProviderManagement = {
      configPath: "/test/models.yml",
      configYaml: "",
      providerModels: [],
      loginProviders: [
        {
          id: "anthropic",
          name: "Claude",
          available: true,
          authenticated: true,
          accounts: [
            {
              credentialId: 71,
              accountNumber: 1,
              quota: { status: "available", fiveHourUsedPct: 25 },
            },
            {
              credentialId: 72,
              accountNumber: 2,
              quota: { status: "available", fiveHourUsedPct: 90 },
            },
          ],
        },
      ],
    };
    runtime.getManagement.mockResolvedValue(management);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
    render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <ContextWindowMeter
            serverId="quota-host"
            provider="anthropic"
            accountCredentialId={selectedId}
            accountCredentialIds={["71", "72"]}
            usage={{}}
          />
        </I18nextProvider>
      </QueryClientProvider>,
    );
    expect(runtime.getManagement).not.toHaveBeenCalled();
    const entry = screen.getByRole("button", { name: "Claude usage" });
    fireEvent.click(entry); // The normal touch-generated click; no hover/long-press is dispatched.
    const remaining = () =>
      screen.queryAllByRole("progressbar").map((bar) => bar.getAttribute("aria-valuenow"));
    await waitFor(() => expect(remaining()).toEqual(otherAccountVisible ? ["75", "10"] : ["75"]));
    expect(Boolean(screen.queryByText("Account 2"))).toBe(otherAccountVisible);
    expect(screen.queryByText("Context window")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const refreshed = structuredClone(management);
    for (const provider of refreshed.loginProviders) {
      for (const account of provider.accounts ?? []) {
        account.quota = { status: "available", fiveHourUsedPct: 40 };
      }
    }
    runtime.getManagement.mockResolvedValue(refreshed);
    fireEvent.click(entry);
    await waitFor(() => expect(remaining()).toEqual(otherAccountVisible ? ["60", "60"] : ["60"]));
  },
);

test("opens the retained reading or an explicit empty state and switches to live usage", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const client = new QueryClient();
  clients.push(client);
  const meter = (usage: AgentUsage, retained: boolean) => (
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <ContextWindowMeter usage={usage} retained={retained} showPercentage />
      </I18nextProvider>
    </QueryClientProvider>
  );
  const view = render(meter({}, true));
  const noData = screen.getByRole("button", { name: "No data" });
  expect(noData.textContent).not.toContain("0%");
  fireEvent.click(noData);
  expect(await screen.findByText("No data")).toBeTruthy();

  view.rerender(meter({ contextWindowUsedTokens: 21_000, contextWindowMaxTokens: 100_000 }, true));
  expect(await screen.findByText("Last context usage")).toBeTruthy();
  expect(screen.getByText("21K / 100K tokens")).toBeTruthy();
  view.rerender(meter({ contextWindowUsedTokens: 0, contextWindowMaxTokens: 100_000 }, false));
  expect(screen.getByRole("button", { name: "Context window 0% used" })).toBeTruthy();
  expect(screen.queryByText("Last context usage")).toBeNull();
});

test("opens a Team quota overview without context stats and refreshes only the selected provider", async () => {
  const now = "2026-12-15T00:00:00Z";
  const weeklyReset = "2026-12-16T22:00:00Z";
  const fiveHourReset = "2026-12-15T02:55:00Z";
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  runtime.listUsage.mockImplementation(async ({ providerId, forceRefresh }) => ({
    requestId: "quota",
    fetchedAt: new Date().toISOString(),
    providers: providerId === "antigravity"
      ? [{
          providerId,
          displayName: "Antigravity CLI",
          status: "available",
          planLabel: null,
          windows: [
            { id: "neon-week", group: "Gemini Models", label: "weekly", period: "weekly", remainingPct: 95, resetsAt: weeklyReset },
            { id: "neon-5h", group: "Gemini Models", label: "5h", period: "five-hour", remainingPct: forceRefresh ? 70 : 82, resetsAt: forceRefresh ? now : fiveHourReset },
            { id: "other-5h", group: "Claude and GPT models", label: "5h", period: "five-hour", remainingPct: 100, resetsAt: null },
          ],
        }]
      : [{
          providerId: "openai",
          displayName: "OpenAI",
          status: "unavailable",
          unsupportedReason: "openai_balance_credentials",
          planLabel: null,
          windows: [],
        }],
  }));
  const { baseElement } = render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <ContextWindowMeter
          usage={{}}
          serverId="quota-host"
          provider="antigravity"
          teamQuotaTargets={[{ providerId: "antigravity" }, { providerId: "openai" }]}
        />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  expect(runtime.listUsage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Plan usage" }));
  expect(await screen.findByText("82% left")).toBeTruthy();
  expect(screen.getByText("Gemini Models")).toBeTruthy();
  expect(screen.getByText("Claude and GPT models")).toBeTruthy();
  expect(screen.getByText("95% left")).toBeTruthy();
  expect(screen.getByText("Resets in 1d22h")).toBeTruthy();
  expect(screen.getByText("Resets in 2h55min")).toBeTruthy();
  expect(baseElement.textContent).not.toContain(formatOmpQuotaResetTime(weeklyReset, "en"));
  expect(baseElement.textContent).not.toContain(formatOmpQuotaResetTime(fiveHourReset, "en"));
  expect(screen.queryByText(/Reset time reached/)).toBeNull();
  expect(await screen.findByRole("link", { name: "OpenAI billing" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh: Antigravity CLI" }));
  expect(await screen.findByText("70% left")).toBeTruthy();
  expect(screen.getByText("Reset time reached · awaiting server refresh")).toBeTruthy();
  expect(baseElement.textContent).not.toContain(formatOmpQuotaResetTime(now, "en"));
  expect(runtime.listUsage.mock.calls.map(([options]) => options)).toEqual([
    { providerId: "antigravity" },
    { providerId: "openai" },
    { providerId: "antigravity", forceRefresh: true },
  ]);
});

test("replaces session cache figures without treating missing writes or turn counters as session totals", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const details = (usage: AgentUsage) => (
    <I18nextProvider i18n={i18n}>
      <ContextUsageDetails usage={usage} reading={null} />
    </I18nextProvider>
  );
  const session: AgentUsage = {
    scope: "session",
    inputTokens: 100,
    cachedInputTokens: 250,
    cacheWriteTokens: 50,
    outputTokens: 5_000,
  };
  const view = render(details(session));
  const header = screen.getByRole("button", { name: /Session cache.*62\.5%/ });
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Cache read")).toBeNull();
  fireEvent.click(header);
  expect(screen.getByText("250 tokens")).toBeTruthy();
  expect(screen.getByText("50 tokens")).toBeTruthy();
  view.rerender(details({ scope: "session", inputTokens: 100, cachedInputTokens: 0 }));
  expect(screen.getByText("0 tokens")).toBeTruthy();
  expect(screen.getByText("—")).toBeTruthy(); // Unknown writes.
  expect(screen.getByRole("button", { name: /Session cache.*—/ })).toBeTruthy();
  view.rerender(details({ ...session, cacheWriteTokens: 0, cachedInputTokens: 0 }));
  const zeroRate = screen.getByRole("button", { name: /Session cache.*0%/ });
  fireEvent.click(zeroRate);
  expect(zeroRate.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Cache write")).toBeNull();
  for (const scope of ["turn", undefined] as const) {
    view.rerender(details({ ...session, scope }));
    expect(screen.queryByRole("button", { name: /Session cache/ })).toBeNull();
  }
});
